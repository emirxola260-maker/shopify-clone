import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action";
import { moveInventory } from "./index";

type Tx = Prisma.TransactionClient;

export const CHECKOUT_RESERVATION_MINUTES = 30;

export type Allocation = { inventoryItemId: string; locationId: string; quantity: number };

type ClaimedRow = { id: string; storeId: string; cartId: string | null; inventoryItemId: string; locationId: string; quantity: number };

/**
 * Every reservation row moves stock exactly once. Rows are claimed with a single guarded UPDATE
 * (consumedAt/releasedAt still NULL) and stock is moved only for the rows this statement claimed,
 * so a release racing a consume (maintenance vs. order placement, or two browser tabs) can never
 * give the same units back twice.
 */
const byStockRow = (a: ClaimedRow, b: ClaimedRow) => (a.inventoryItemId + a.locationId < b.inventoryItemId + b.locationId ? -1 : 1);

async function claimOpenForCart(tx: Tx, storeId: string, cartId: string, column: "consumedAt" | "releasedAt") {
  const rows = await (column === "consumedAt"
    ? tx.$queryRaw<ClaimedRow[]>`
        UPDATE "InventoryReservation" SET "consumedAt" = (now() at time zone 'UTC')
        WHERE "storeId" = ${storeId} AND "cartId" = ${cartId} AND "consumedAt" IS NULL AND "releasedAt" IS NULL
        RETURNING "id", "storeId", "cartId", "inventoryItemId", "locationId", "quantity"`
    : tx.$queryRaw<ClaimedRow[]>`
        UPDATE "InventoryReservation" SET "releasedAt" = (now() at time zone 'UTC')
        WHERE "storeId" = ${storeId} AND "cartId" = ${cartId} AND "consumedAt" IS NULL AND "releasedAt" IS NULL
        RETURNING "id", "storeId", "cartId", "inventoryItemId", "locationId", "quantity"`);
  // stock rows are always touched in the same order, so concurrent transactions can't deadlock
  return rows.sort(byStockRow);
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
  const wanted = allocations.filter((a) => a.quantity > 0);
  // lock rows in a stable order so two checkouts for the same items can't deadlock
  const sorted = [...wanted].sort((a, b) => (a.inventoryItemId + a.locationId < b.inventoryItemId + b.locationId ? -1 : 1));
  for (const a of sorted) {
    if (!opts.strict?.has(a.inventoryItemId)) continue;
    const rows = await tx.$queryRaw<{ available: number }[]>`
      SELECT "available" FROM "InventoryLevel" WHERE "inventoryItemId" = ${a.inventoryItemId} AND "locationId" = ${a.locationId} FOR UPDATE`;
    const available = rows[0]?.available ?? 0;
    if (available < a.quantity) {
      const title = opts.titles?.get(a.inventoryItemId) ?? "An item in your cart";
      throw new UserError(`${title} doesn't have enough stock for the quantity in your cart.`);
    }
  }
  const groupId = randomUUID();
  for (const a of sorted) {
    await moveInventory(tx, {
      storeId,
      inventoryItemId: a.inventoryItemId,
      locationId: a.locationId,
      changes: { available: -a.quantity, reserved: a.quantity },
      reason: "RESERVATION_CREATED",
      referenceDocumentUri: `cart:${cartId}`,
      groupId,
    });
    await tx.inventoryReservation.create({ data: { storeId, cartId, inventoryItemId: a.inventoryItemId, locationId: a.locationId, quantity: a.quantity, expiresAt } });
  }
  return expiresAt;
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
  const claimed = await claimOpenForCart(tx, storeId, cartId, "releasedAt");
  await giveBack(tx, claimed, () => `cart:${cartId}`);
  return claimed.length;
}

/**
 * Turn a cart's reservations into committed stock for the order (reserved → committed).
 * Returns the reserved quantity per (inventoryItemId, locationId) so the caller only
 * commits the remainder from available.
 */
export async function consumeCartReservations(tx: Tx, storeId: string, cartId: string, orderId: string) {
  const claimed = await claimOpenForCart(tx, storeId, cartId, "consumedAt");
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

/** Release every reservation that has expired (run from a job). Returns how many carts were affected. */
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
