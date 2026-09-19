import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action";
import { moveInventory } from "./index";

type Tx = Prisma.TransactionClient;

export const CHECKOUT_RESERVATION_MINUTES = 30;

export type Allocation = { inventoryItemId: string; locationId: string; quantity: number };

type ClaimedRow = { id: string; storeId: string; cartId: string | null; inventoryItemId: string; locationId: string; quantity: number };

/**
 * Who a reservation belongs to. Exactly one of the two columns is ever set on a row: a checkout's
 * hold names its cart, a draft order's hold names the draft, and each is claimed by its own indexed
 * equality (`InventoryReservation_cartId_idx`, `InventoryReservation_draftOrderId_idx`) — never by a
 * predicate that tries to serve both, which no btree index can answer.
 */
type ReservationOwner = { cartId: string; draftOrderId?: never } | { draftOrderId: string; cartId?: never };

/** `"cartId" = $1` or `"draftOrderId" = $1`: the column comes from the union above, never from input. */
const ownedBy = (owner: ReservationOwner) => (owner.cartId !== undefined ? Prisma.sql`"cartId" = ${owner.cartId}` : Prisma.sql`"draftOrderId" = ${owner.draftOrderId}`);

/**
 * Every reservation row moves stock exactly once. Rows are claimed with a single guarded UPDATE
 * (consumedAt/releasedAt still NULL) and stock is moved only for the rows this statement claimed,
 * so a release racing a consume (maintenance vs. order placement, or two browser tabs) can never
 * give the same units back twice.
 */
const byStockRow = (a: ClaimedRow, b: ClaimedRow) => (a.inventoryItemId + a.locationId < b.inventoryItemId + b.locationId ? -1 : 1);

async function claimOpen(tx: Tx, storeId: string, owner: ReservationOwner, column: "consumedAt" | "releasedAt") {
  const stamped = column === "consumedAt" ? Prisma.sql`"consumedAt"` : Prisma.sql`"releasedAt"`;
  const rows = await tx.$queryRaw<ClaimedRow[]>(Prisma.sql`
    UPDATE "InventoryReservation" SET ${stamped} = (now() at time zone 'UTC')
    WHERE "storeId" = ${storeId} AND ${ownedBy(owner)} AND "consumedAt" IS NULL AND "releasedAt" IS NULL
    RETURNING "id", "storeId", "cartId", "inventoryItemId", "locationId", "quantity"`);
  // stock rows are always touched in the same order, so concurrent transactions can't deadlock
  return rows.sort(byStockRow);
}

/**
 * Take the `available` rows a reservation is about to draw from under a row lock and refuse the
 * whole hold when one of them is short. Only `strict` items (tracked, DENY) are checked: under
 * CONTINUE the merchant has already said `available` may go negative.
 *
 * Shared by both claim paths because it is one rule with no owner in it — the caller supplies the
 * sentence its own reader should see, which is the only thing that differs between a buyer being
 * told their cart cannot be paid for and a merchant being told a draft cannot be held.
 */
async function assertEnoughAvailable(tx: Tx, allocations: readonly Allocation[], strict: ReadonlySet<string> | undefined, shortMessage: (inventoryItemId: string) => string) {
  for (const a of allocations) {
    if (!strict?.has(a.inventoryItemId)) continue;
    const rows = await tx.$queryRaw<{ available: number }[]>`
      SELECT "available" FROM "InventoryLevel" WHERE "inventoryItemId" = ${a.inventoryItemId} AND "locationId" = ${a.locationId} FOR UPDATE`;
    const available = rows[0]?.available ?? 0;
    if (available < a.quantity) throw new UserError(shortMessage(a.inventoryItemId));
  }
}

/** Allocations in the order every multi-row stock mover takes its rows, so two holds can't deadlock. */
const inLockOrder = (allocations: readonly Allocation[]) =>
  [...allocations].filter((a) => a.quantity > 0).sort((a, b) => (a.inventoryItemId + a.locationId < b.inventoryItemId + b.locationId ? -1 : 1));

/** Write the rows and move `available → reserved` for one owner's hold. */
async function holdStock(tx: Tx, storeId: string, owner: ReservationOwner, sorted: readonly Allocation[], expiresAt: Date, reference: string) {
  const groupId = randomUUID();
  for (const a of sorted) {
    await moveInventory(tx, {
      storeId,
      inventoryItemId: a.inventoryItemId,
      locationId: a.locationId,
      changes: { available: -a.quantity, reserved: a.quantity },
      reason: "RESERVATION_CREATED",
      referenceDocumentUri: reference,
      groupId,
    });
    await tx.inventoryReservation.create({ data: { storeId, ...owner, inventoryItemId: a.inventoryItemId, locationId: a.locationId, quantity: a.quantity, expiresAt } });
  }
}

/**
 * Hold stock for a checkout (available → reserved) so it cannot be sold to someone else while the
 * buyer pays. Replaces any earlier reservation of the same cart. Items in `strict` (tracked, DENY
 * policy) are checked under a row lock first: when another buyer took the units in the meantime
 * the whole reservation fails with a UserError instead of driving `available` below zero.
 */
export async function reserveForCart(
  tx: Tx,
  storeId: string,
  cartId: string,
  allocations: Allocation[],
  opts: { minutes?: number; strict?: ReadonlySet<string>; titles?: ReadonlyMap<string, string> } = {},
) {
  await releaseCartReservations(tx, storeId, cartId);
  const expiresAt = new Date(Date.now() + (opts.minutes ?? CHECKOUT_RESERVATION_MINUTES) * 60_000);
  // lock rows in a stable order so two checkouts for the same items can't deadlock
  const sorted = inLockOrder(allocations);
  await assertEnoughAvailable(tx, sorted, opts.strict, (itemId) => `${opts.titles?.get(itemId) ?? "An item in your cart"} doesn't have enough stock for the quantity in your cart.`);
  await holdStock(tx, storeId, { cartId }, sorted, expiresAt, `cart:${cartId}`);
  return expiresAt;
}

/**
 * Hold stock for a draft order (available → reserved) until a date the merchant picked, so the
 * units are still there when the customer pays the invoice. The draft twin of `reserveForCart`,
 * deliberately a sibling rather than a branch inside it: the two paths share the rules that must
 * not drift (lock order, the strict check, the row write) and nothing else. The differences are
 * real — the cart's clock is 30 minutes from now and the draft's is a calendar date, and a
 * shortfall is worded for the merchant looking at the draft rather than for a buyer.
 *
 * Unlike the cart path this does not replace an existing hold: a draft's hold is placed once, when
 * the merchant sets the date, and the draft keeps it until it is cleared, completed, deleted or
 * lapses (`releaseDraftOrderReservations`, `consumeDraftOrderReservations`, the expiry sweep).
 */
export async function reserveForDraftOrder(
  tx: Tx,
  storeId: string,
  draftOrderId: string,
  allocations: Allocation[],
  opts: { expiresAt: Date; strict?: ReadonlySet<string>; titles?: ReadonlyMap<string, string> },
) {
  const sorted = inLockOrder(allocations);
  await assertEnoughAvailable(tx, sorted, opts.strict, (itemId) => `${opts.titles?.get(itemId) ?? "An item on this draft order"} doesn't have enough stock to reserve.`);
  await holdStock(tx, storeId, { draftOrderId }, sorted, opts.expiresAt, `draft_order:${draftOrderId}`);
  return opts.expiresAt;
}

async function giveBack(tx: Tx, rows: ClaimedRow[], reference: (r: ClaimedRow) => string) {
  const groupId = randomUUID();
  for (const r of rows) {
    await moveInventory(tx, {
      storeId: r.storeId,
      inventoryItemId: r.inventoryItemId,
      locationId: r.locationId,
      changes: { available: r.quantity, reserved: -r.quantity },
      reason: "RESERVATION_DELETED",
      referenceDocumentUri: reference(r),
      groupId,
    });
  }
}

/** Give reserved stock back (reserved → available): checkout abandoned, payment failed or cart changed. */
export async function releaseCartReservations(tx: Tx, storeId: string, cartId: string) {
  const claimed = await claimOpen(tx, storeId, { cartId }, "releasedAt");
  await giveBack(tx, claimed, () => `cart:${cartId}`);
  return claimed.length;
}

/**
 * Give a draft order's reserved stock back (reserved → available): the merchant cleared the date,
 * or the draft is about to be deleted. **Call it before the draft row goes** — the reservation's
 * foreign key cascades, so deleting the draft first would take the rows away with the units still
 * missing from `available` and nothing left to say where they went.
 */
export async function releaseDraftOrderReservations(tx: Tx, storeId: string, draftOrderId: string) {
  const claimed = await claimOpen(tx, storeId, { draftOrderId }, "releasedAt");
  await giveBack(tx, claimed, () => `draft_order:${draftOrderId}`);
  return claimed.length;
}

/** Move an open draft hold's expiry when the merchant changes the date. Moves no stock. */
export async function retimeDraftOrderReservations(tx: Tx, storeId: string, draftOrderId: string, expiresAt: Date) {
  const { count } = await tx.inventoryReservation.updateMany({ where: { storeId, draftOrderId, consumedAt: null, releasedAt: null }, data: { expiresAt } });
  return count;
}

/** Reserved quantity per (inventoryItemId, locationId), the shape `placeOrder` commits from. */
async function consumeClaimed(tx: Tx, storeId: string, claimed: ClaimedRow[], orderId: string) {
  const consumed = new Map<string, number>();
  const groupId = randomUUID();
  for (const r of claimed) {
    await moveInventory(tx, {
      storeId,
      inventoryItemId: r.inventoryItemId,
      locationId: r.locationId,
      changes: { reserved: -r.quantity, committed: r.quantity },
      reason: "ORDER_PLACED",
      referenceDocumentUri: `order:${orderId}`,
      groupId,
    });
    const key = `${r.inventoryItemId}:${r.locationId}`;
    consumed.set(key, (consumed.get(key) ?? 0) + r.quantity);
  }
  return consumed;
}

/**
 * Turn a cart's reservations into committed stock for the order (reserved → committed).
 * Returns the reserved quantity per (inventoryItemId, locationId) so the caller only
 * commits the remainder from available.
 */
export async function consumeCartReservations(tx: Tx, storeId: string, cartId: string, orderId: string) {
  return consumeClaimed(tx, storeId, await claimOpen(tx, storeId, { cartId }, "consumedAt"), orderId);
}

/**
 * The same for a draft order's hold, when the draft becomes an order. A draft with no hold claims
 * no rows and answers an empty map, which is what makes every draft written before this existed
 * complete exactly as it did before.
 */
export async function consumeDraftOrderReservations(tx: Tx, storeId: string, draftOrderId: string, orderId: string) {
  return consumeClaimed(tx, storeId, await claimOpen(tx, storeId, { draftOrderId }, "consumedAt"), orderId);
}

/**
 * Release every reservation that has expired (run from a job). Returns how many carts were affected.
 *
 * A lapsed draft-order hold comes back through exactly this statement and needs nothing added to it:
 * its `cartId` is null, so the ledger entry is referenced `reservation:<id>` — the row itself, which
 * is the only name the sweep reads. A draft's rows therefore count one each in the number below,
 * where a cart's count once; the number is a maintenance figure, not a total of anything.
 */
export async function releaseExpiredReservations(tx: Tx, now = new Date()) {
  const claimed = await tx.$queryRaw<ClaimedRow[]>`
    UPDATE "InventoryReservation" SET "releasedAt" = (now() at time zone 'UTC')
    WHERE "id" IN (
      SELECT "id" FROM "InventoryReservation"
      WHERE "consumedAt" IS NULL AND "releasedAt" IS NULL AND "expiresAt" <= ${now}
      ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "storeId", "cartId", "inventoryItemId", "locationId", "quantity"`;
  await giveBack(tx, claimed.sort(byStockRow), (r) => (r.cartId ? `cart:${r.cartId}` : `reservation:${r.id}`));
  return new Set(claimed.map((r) => r.cartId ?? r.id)).size;
}
