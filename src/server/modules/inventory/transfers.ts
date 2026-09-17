import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { kickJobs } from "@/server/jobs/kick";
import { moveInventory } from "@/server/modules/inventory";
import type { DraftPickerProduct } from "@/server/modules/draft-orders/types";
import {
  nextTransferStatus,
  outstandingUnits,
  plural,
  transferIsFullyAccounted,
  transferIsInFlight,
  transferStatusLabel,
  transferTotals,
  type TransferEvent,
  type TransferStatus,
} from "@/lib/commerce/transfers";
import {
  cancelTransferInputSchema,
  completeTransferInputSchema,
  createTransferInputSchema,
  receiveTransferInputSchema,
  updateTransferInputSchema,
} from "@/lib/schemas/transfers";

/**
 * Inventory transfers (docs/PLAN.md Appendix R): stock moving between two of the store's own
 * locations, with a document recording what was sent and what arrived.
 *
 * Stock only ever moves through `moveInventory()`, tagged `referenceDocumentUri: "transfer:<id>"`,
 * at three moments — ship, receive, and the two unwinds (complete with a shortfall, cancel in
 * transit). Units are conserved: whatever leaves the origin either arrives (accepted into
 * `available` or rejected into `damaged`), goes home, or is written off as shrinkage. Every
 * terminal path zeroes the destination's outstanding `incoming`, because `incoming` is invisible to
 * on-hand and to what the storefront may sell, so a leak there would never be noticed.
 *
 * Nothing is reserved while a transfer is DRAFT or PENDING: "5 available when I drafted it" is not
 * a promise. The gate is at ship time, under the same `InventoryLevel` row lock `placeOrder` takes.
 */

type Tx = Prisma.TransactionClient;

/** Transaction limits, mirroring orders/core.ts rather than importing it: inventory owes orders nothing. */
const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

const reference = (transferId: string) => `transfer:${transferId}`;

/** What a refusal calls the event, so "This transfer is completed, so it can't be cancelled" reads. */
const EVENT_PAST: Record<TransferEvent, string> = {
  SUBMIT: "marked as pending",
  REOPEN: "reopened",
  SHIP: "marked as shipped",
  RECEIVE: "received",
  COMPLETE: "completed",
  CANCEL: "cancelled",
};

function illegal(status: TransferStatus, event: TransferEvent) {
  return new UserError(`This transfer is ${transferStatusLabel(status).toLowerCase()}, so it can't be ${EVENT_PAST[event]}`);
}

const TRANSFER_INCLUDE = {
  originLocation: { select: { id: true, name: true, isActive: true } },
  destinationLocation: { select: { id: true, name: true, isActive: true } },
  lineItems: {
    orderBy: [{ title: "asc" }, { variantTitle: "asc" }],
    include: { inventoryItem: { select: { id: true, tracked: true, variant: { select: { id: true, productId: true } } } } },
  },
} satisfies Prisma.InventoryTransferInclude;

type LoadedTransfer = Prisma.InventoryTransferGetPayload<{ include: typeof TRANSFER_INCLUDE }>;
type LoadedLine = LoadedTransfer["lineItems"][number];

/** How a line reads in a refusal or a timeline entry, from the snapshot taken when it was added. */
const lineName = (line: Pick<LoadedLine, "title" | "variantTitle">) => (line.variantTitle ? `${line.title} - ${line.variantTitle}` : line.title);

/**
 * Allocate the next transfer number. The UPDATE takes the store's row lock, so concurrent transfers
 * serialize here and numbers stay gapless — the same mechanism `allocateOrderNumber` uses.
 */
async function allocateTransferNumber(tx: Tx, storeId: string) {
  const rows = await tx.$queryRaw<{ number: number }[]>`
    UPDATE "Store" SET "nextTransferNumber" = "nextTransferNumber" + 1, "updatedAt" = (now() at time zone 'UTC')
    WHERE "id" = ${storeId} RETURNING "nextTransferNumber" - 1 AS "number"`;
  if (!rows[0]) throw new Error(`Store ${storeId} not found`);
  return { number: rows[0].number, name: `T${rows[0].number}` };
}

/** The transfer with everything a mutation needs, its row locked for the rest of the transaction. */
async function lockTransfer(tx: Tx, storeId: string, transferId: string): Promise<LoadedTransfer> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "InventoryTransfer" WHERE "id" = ${transferId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) throw new UserError("Transfer not found");
  // read again under the lock: another request may have moved it on while we waited
  return tx.inventoryTransfer.findFirstOrThrow({ where: { id: transferId, storeId }, include: TRANSFER_INCLUDE });
}

/**
 * Take this store's `InventoryLevel` rows for these items in a stable order, before any of them is
 * moved. The predicate and the ORDER BY are the ones `placeOrder` uses
 * (src/server/modules/orders/place.ts, copied by orders/edit.ts): every holder of these rows has to
 * take them in the same order or two of them can wait on each other and deadlock, so all four
 * stock-moving transfer paths go through here rather than only the first one written. Any drift
 * between this statement and placeOrder's is a bug.
 *
 * The predicate names no location, so a shipment's origin *and* destination rows are both covered.
 * Returns the sorted ids, which is also the order the callers then move in — `moveInventory` upserts,
 * and a row this lock could not see because it does not exist yet is inserted by whoever gets there
 * first, so the walk is kept in the same order as the lock.
 */
async function lockStockRows(tx: Tx, storeId: string, inventoryItemIds: readonly string[]) {
  const ids = [...new Set(inventoryItemIds)].sort();
  if (!ids.length) return ids;
  await tx.$queryRaw`SELECT 1 FROM "InventoryLevel" WHERE "storeId" = ${storeId} AND "inventoryItemId" = ANY(${ids}::text[]) ORDER BY "inventoryItemId", "locationId" FOR UPDATE`;
  return ids;
}

/** The order `lockStockRows` takes the rows in, for callers walking their own lines afterwards. */
const byInventoryItemId = <T extends { inventoryItemId: string }>(a: T, b: T) => (a.inventoryItemId < b.inventoryItemId ? -1 : a.inventoryItemId > b.inventoryItemId ? 1 : 0);

function logTransferEvent(tx: Tx, storeId: string, transferId: string, action: string, message: string, userId: string | null) {
  return tx.event.create({
    data: { storeId, subjectType: "TRANSFER", subjectId: transferId, action, message, userId, attributeToUser: Boolean(userId) },
  });
}

/**
 * The one exit every transfer mutation takes. Movements change what the storefront may sell, and
 * `moveInventory` queues an `inventory_levels/update` delivery inside the transaction, so whoever
 * commits it kicks the queue. A write that moved nothing (saving a draft) expires the same tags for
 * nothing, which is the price of having one exit rather than four that drift.
 */
function afterTransferWrite(storeId: string, productIds: readonly (string | null | undefined)[]) {
  const ids = [...new Set(productIds.filter((id): id is string => Boolean(id)))];
  invalidate(tags.products(storeId), ...ids.map(tags.product));
  kickJobs();
}

const productIdsOf = (transfer: LoadedTransfer) => transfer.lineItems.map((l) => l.inventoryItem.variant?.productId);

// ───────────────────────── create and edit ─────────────────────────

/** Both locations, checked against this store and required to be active while a transfer is drafted. */
async function resolveLocations(tx: Tx, storeId: string, originLocationId: string, destinationLocationId: string) {
  const found = await tx.location.findMany({ where: { storeId, id: { in: [originLocationId, destinationLocationId] } }, select: { id: true, name: true, isActive: true } });
  const origin = found.find((l) => l.id === originLocationId);
  const destination = found.find((l) => l.id === destinationLocationId);
  if (!origin) throw new UserError("Choose a location this store stocks inventory at to send from");
  if (!destination) throw new UserError("Choose a location this store stocks inventory at to send to");
  if (!origin.isActive) throw new UserError(`${origin.name} isn't active, so stock can't leave it`);
  if (!destination.isActive) throw new UserError(`${destination.name} isn't active, so stock can't arrive there`);
  return { origin, destination };
}

/**
 * Variants → the inventory items the lines key on, with the display snapshot each line keeps.
 * A variant of another store is simply not found, which is what makes a cross-store transfer
 * impossible rather than merely discouraged; an untracked one has no stock to move at all.
 */
async function resolveLines(tx: Tx, storeId: string, lines: readonly { variantId: string; quantity: number }[]) {
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.variantId)) throw new UserError("Add each product once and set the quantity on that line");
    seen.add(line.variantId);
  }
  const variants = await tx.productVariant.findMany({
    where: { storeId, id: { in: [...seen] } },
    select: { id: true, title: true, sku: true, inventoryItemId: true, inventoryItem: { select: { tracked: true } }, product: { select: { id: true, title: true } } },
  });
  const productIds: string[] = [];
  const rows = lines.map((line) => {
    const variant = variants.find((v) => v.id === line.variantId);
    if (!variant) throw new UserError("One of those products is no longer in this store");
    if (!variant.inventoryItem.tracked) throw new UserError(`${variant.product.title} isn't tracked, so it has no stock to move`);
    productIds.push(variant.product.id);
    return {
      storeId,
      inventoryItemId: variant.inventoryItemId,
      title: variant.product.title,
      variantTitle: variant.title === "Default Title" ? null : variant.title,
      sku: variant.sku,
      quantity: line.quantity,
    };
  });
  return { rows, productIds, units: rows.reduce((s, l) => s + l.quantity, 0) };
}

export async function createTransfer(storeId: string, raw: unknown, userId: string | null) {
  const input = createTransferInputSchema.parse(raw);
  const created = await db.$transaction(async (tx) => {
    const { origin, destination } = await resolveLocations(tx, storeId, input.originLocationId, input.destinationLocationId);
    const lines = await resolveLines(tx, storeId, input.lines);
    const { number, name } = await allocateTransferNumber(tx, storeId);
    const transfer = await tx.inventoryTransfer.create({
      data: {
        storeId,
        number,
        name,
        originLocationId: origin.id,
        destinationLocationId: destination.id,
        referenceName: input.referenceName,
        note: input.note,
        expectedArrivalOn: input.expectedArrivalOn,
        createdByUserId: userId,
        lineItems: { create: lines.rows },
      },
      select: { id: true, name: true, status: true },
    });
    await logTransferEvent(tx, storeId, transfer.id, "transfer_created", `Transfer ${name} created: ${plural(lines.units, "item")} from ${origin.name} to ${destination.name}`, userId);
    return { transfer, productIds: lines.productIds };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, created.productIds);
  return created.transfer;
}

/** Editing is DRAFT-only: PENDING freezes the lines and shipping has already written them to stock. */
export async function updateTransfer(storeId: string, transferId: string, raw: unknown, userId: string | null) {
  const input = updateTransferInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    if (transfer.status !== "DRAFT") throw new UserError(`This transfer is ${transferStatusLabel(transfer.status).toLowerCase()}, so its items can't be changed`);
    const { origin, destination } = await resolveLocations(tx, storeId, input.originLocationId, input.destinationLocationId);
    const lines = await resolveLines(tx, storeId, input.lines);
    await tx.inventoryTransferLineItem.deleteMany({ where: { transferId: transfer.id } });
    await tx.inventoryTransfer.update({
      where: { id: transfer.id },
      data: {
        originLocationId: origin.id,
        destinationLocationId: destination.id,
        referenceName: input.referenceName,
        note: input.note,
        expectedArrivalOn: input.expectedArrivalOn,
        lineItems: { create: lines.rows },
      },
    });
    await logTransferEvent(
      tx,
      storeId,
      transfer.id,
      "transfer_updated",
      `Transfer ${transfer.name} updated: ${plural(lines.units, "item")} from ${origin.name} to ${destination.name}`,
      userId,
    );
    return { productIds: [...productIdsOf(transfer), ...lines.productIds] };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: "DRAFT" as const };
}

// ───────────────────────── freeze and reopen ─────────────────────────

/** PENDING freezes the lines and nothing else — no stock is reserved and none moves. */
export async function submitTransfer(storeId: string, transferId: string, userId: string | null) {
  return simpleTransition(storeId, transferId, userId, {
    event: "SUBMIT",
    action: "transfer_submitted",
    message: (t) => `Transfer ${t.name} was marked as pending`,
  });
}

export async function reopenTransfer(storeId: string, transferId: string, userId: string | null) {
  return simpleTransition(storeId, transferId, userId, {
    event: "REOPEN",
    action: "transfer_reopened",
    message: (t) => `Transfer ${t.name} was reopened for editing`,
  });
}

async function simpleTransition(
  storeId: string,
  transferId: string,
  userId: string | null,
  step: { event: TransferEvent; action: string; message: (t: LoadedTransfer) => string },
) {
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    const next = nextTransferStatus(transfer.status, step.event);
    if (!next) throw illegal(transfer.status, step.event);
    await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status: next } });
    await logTransferEvent(tx, storeId, transfer.id, step.action, step.message(transfer), userId);
    return { status: next, productIds: productIdsOf(transfer) };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: result.status };
}

// ───────────────────────── ship ─────────────────────────

/**
 * The units leave the origin. Per line: origin `available −q` (which is why origin on-hand falls)
 * and destination `incoming +q` (which is why destination on-hand does *not* rise).
 *
 * Everything the draft was checked against is checked again here, under the stock lock, because a
 * merchant can untrack a variant or deactivate a location between drafting and shipping and
 * `moveInventory` checks neither — it would happily upsert a level row at −q for an untracked item,
 * which `listInventoryRows` then never shows because it filters on `tracked: true`.
 */
export async function shipTransfer(storeId: string, transferId: string, userId: string | null) {
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    const next = nextTransferStatus(transfer.status, "SHIP");
    if (!next) throw illegal(transfer.status, "SHIP");
    if (!transfer.lineItems.length) throw new UserError("Add at least one product before marking this transfer as shipped");

    // A checkout and a shipment for the last unit serialize here instead of both spending it.
    const lockItemIds = await lockStockRows(tx, storeId, transfer.lineItems.map((l) => l.inventoryItemId));

    const [locations, items, levels] = await Promise.all([
      tx.location.findMany({ where: { storeId, id: { in: [transfer.originLocationId, transfer.destinationLocationId] } }, select: { id: true, name: true, isActive: true } }),
      tx.inventoryItem.findMany({ where: { storeId, id: { in: lockItemIds } }, select: { id: true, tracked: true } }),
      tx.inventoryLevel.findMany({ where: { storeId, locationId: transfer.originLocationId, inventoryItemId: { in: lockItemIds } }, select: { inventoryItemId: true, available: true } }),
    ]);
    const origin = locations.find((l) => l.id === transfer.originLocationId);
    const destination = locations.find((l) => l.id === transfer.destinationLocationId);
    if (!origin || !destination) throw new UserError("One of this transfer's locations no longer exists");
    if (!origin.isActive) throw new UserError(`${origin.name} isn't active any more, so stock can't leave it`);
    if (!destination.isActive) throw new UserError(`${destination.name} isn't active any more, so stock can't arrive there`);

    for (const line of transfer.lineItems) {
      const item = items.find((i) => i.id === line.inventoryItemId);
      if (!item) throw new UserError(`${lineName(line)} is no longer in this store`);
      if (!item.tracked) throw new UserError(`${lineName(line)} isn't tracked any more, so it has no stock to move`);
      // moveInventory upserts the level row, so an item never stocked at the origin would get one at
      // −q: the level has to be read first and its absence refused, not left to the CHECK constraints
      // (which only guard the transfer's own columns).
      const level = levels.find((l) => l.inventoryItemId === line.inventoryItemId);
      if (!level) throw new UserError(`${lineName(line)} isn't stocked at ${origin.name}`);
      // The gate is `available >= q` whatever the variant's inventoryPolicy says: CONTINUE governs
      // overselling to a buyer, not shipping stock the store does not hold.
      if (level.available < line.quantity) {
        throw new UserError(level.available > 0 ? `Only ${level.available} of ${lineName(line)} left at ${origin.name}` : `${lineName(line)} is out of stock at ${origin.name}`);
      }
    }

    // one groupId for the whole shipment, as every other multi-line stock movement does. The lines
    // arrive here in title order (TRANSFER_INCLUDE sorts them for the screens), so the walk is
    // re-sorted into the order the lock took them in.
    const groupId = randomUUID();
    const uri = reference(transfer.id);
    for (const line of [...transfer.lineItems].sort(byInventoryItemId)) {
      await moveInventory(tx, { storeId, inventoryItemId: line.inventoryItemId, locationId: origin.id, changes: { available: -line.quantity }, reason: "MOVEMENT_CREATED", referenceDocumentUri: uri, userId, groupId });
      await moveInventory(tx, { storeId, inventoryItemId: line.inventoryItemId, locationId: destination.id, changes: { incoming: line.quantity }, reason: "MOVEMENT_CREATED", referenceDocumentUri: uri, userId, groupId });
      await tx.inventoryTransferLineItem.update({ where: { id: line.id }, data: { shippedQuantity: line.quantity } });
    }
    const units = transfer.lineItems.reduce((s, l) => s + l.quantity, 0);
    await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status: next, shippedAt: new Date() } });
    await logTransferEvent(tx, storeId, transfer.id, "transfer_shipped", `Marked as shipped: ${plural(units, "item")} left ${origin.name}`, userId);
    return { status: next, units, productIds: productIdsOf(transfer) };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: result.status, units: result.units };
}

// ───────────────────────── receive ─────────────────────────

/**
 * The items arrived. Per line, one `moveInventory` call at the destination does all three columns
 * at once — `incoming −(a+r)`, `available +a`, `damaged +r` — so it is three ledger rows, one level
 * row and one `inventory_levels/update` for the line.
 *
 * Rejected units land in `damaged` rather than vanishing, so on-hand is conserved across the move
 * and the write-off is visible. This is a deliberate deviation from Shopify, which drops rejects.
 *
 * The destination is *not* required to be active: unwinding a transfer must never be blocked by a
 * setting changed while the stock was on a truck.
 */
export async function receiveTransferItems(storeId: string, transferId: string, raw: unknown, userId: string | null) {
  const input = receiveTransferInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    if (!nextTransferStatus(transfer.status, "RECEIVE")) throw illegal(transfer.status, "RECEIVE");

    const lines = input.lines.filter((l) => l.receivedQuantity > 0 || l.rejectedQuantity > 0);
    if (!lines.length) throw new UserError("Enter how many units arrived");
    const destination = await tx.location.findFirst({ where: { id: transfer.destinationLocationId, storeId }, select: { id: true, name: true } });
    if (!destination) throw new UserError("This transfer's destination no longer exists");

    // Resolve every line to this transfer's own before anything moves: the ids come from the
    // browser, so one of them may name another document's line, or the same line twice.
    const seen = new Set<string>();
    const arrivals = lines.map((line) => {
      if (seen.has(line.transferLineItemId)) throw new UserError("Enter one quantity per item");
      seen.add(line.transferLineItemId);
      const tl = transfer.lineItems.find((l) => l.id === line.transferLineItemId);
      if (!tl) throw new UserError("Those items aren't on this transfer");
      return { line, tl, inventoryItemId: tl.inventoryItemId };
    });
    // The receive panel chooses the order of `input.lines`, so two receipts into the same
    // destination could otherwise take the same level rows in opposite orders. Lock and then walk
    // them in the one order every stock mover in the app uses.
    await lockStockRows(tx, storeId, arrivals.map((a) => a.inventoryItemId));
    arrivals.sort(byInventoryItemId);

    const groupId = randomUUID();
    const uri = reference(transfer.id);
    let received = 0;
    let rejected = 0;
    for (const { line, tl } of arrivals) {
      const outstanding = outstandingUnits(tl);
      const arriving = line.receivedQuantity + line.rejectedQuantity;
      if (arriving > outstanding) {
        throw new UserError(outstanding > 0 ? `You can receive up to ${outstanding} of ${lineName(tl)}` : `Every ${lineName(tl)} on this transfer has already been received`);
      }
      await moveInventory(tx, {
        storeId,
        inventoryItemId: tl.inventoryItemId,
        locationId: destination.id,
        changes: { incoming: -arriving, available: line.receivedQuantity, damaged: line.rejectedQuantity },
        reason: "MOVEMENT_RECEIVED",
        referenceDocumentUri: uri,
        userId,
        groupId,
      });
      await tx.inventoryTransferLineItem.update({
        where: { id: tl.id },
        data: { receivedQuantity: { increment: line.receivedQuantity }, rejectedQuantity: { increment: line.rejectedQuantity } },
      });
      received += line.receivedQuantity;
      rejected += line.rejectedQuantity;
    }

    // every shipped unit is accounted for: the transfer closes itself in this same transaction
    const after = await tx.inventoryTransferLineItem.findMany({ where: { transferId: transfer.id }, select: { shippedQuantity: true, receivedQuantity: true, rejectedQuantity: true } });
    const fullyAccounted = transferIsFullyAccounted(after);
    const status = nextTransferStatus(transfer.status, "RECEIVE", { fullyAccounted })!;
    await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status, ...(fullyAccounted ? { completedAt: new Date() } : {}) } });
    await logTransferEvent(
      tx,
      storeId,
      transfer.id,
      "transfer_received",
      `Received ${plural(received + rejected, "item")} at ${destination.name}${rejected > 0 ? ` (${rejected} rejected)` : ""}`,
      userId,
    );
    return { status, received, rejected, completed: fullyAccounted, productIds: productIdsOf(transfer) };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: result.status, received: result.received, rejected: result.rejected, completed: result.completed };
}

// ───────────────────────── the two unwinds ─────────────────────────

/**
 * Close a transfer that is still owed units: whatever never arrived is written off where it was
 * lost — destination `incoming −outstanding`, reason SHRINKAGE — so the store's on-hand genuinely
 * falls by the missing units and no `incoming` is left stranded.
 */
export async function completeTransfer(storeId: string, transferId: string, raw: unknown, userId: string | null) {
  const input = completeTransferInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    const next = nextTransferStatus(transfer.status, "COMPLETE");
    if (!next) throw illegal(transfer.status, "COMPLETE");
    const destination = await tx.location.findFirst({ where: { id: transfer.destinationLocationId, storeId }, select: { id: true, name: true } });
    if (!destination) throw new UserError("This transfer's destination no longer exists");

    const lost = await unwind(tx, storeId, transfer, userId, (line) => [
      { locationId: destination.id, changes: { incoming: -outstandingUnits(line) }, reason: "SHRINKAGE" as const },
    ]);
    await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status: next, completedAt: new Date() } });
    await logTransferEvent(
      tx,
      storeId,
      transfer.id,
      "transfer_completed",
      `Transfer ${transfer.name} completed with ${plural(lost, "item")} never received${lost > 0 ? ` (written off as shrinkage at ${destination.name})` : ""}${input.note ? `: ${input.note}` : ""}`,
      userId,
    );
    return { status: next, lost, productIds: productIdsOf(transfer) };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: result.status, lost: result.lost };
}

/**
 * Cancel a transfer. A DRAFT or PENDING one moves nothing, because nothing moved. An in-flight one
 * sends the outstanding units home: destination `incoming −out`, origin `available +out`, reason
 * MOVEMENT_CANCELED. Units already received stay received — they are at the destination.
 *
 * Neither location has to be active: sending stock home is never blocked by a setting.
 */
export async function cancelTransfer(storeId: string, transferId: string, raw: unknown, userId: string | null) {
  const input = cancelTransferInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, storeId, transferId);
    const next = nextTransferStatus(transfer.status, "CANCEL");
    if (!next) throw illegal(transfer.status, "CANCEL");

    let returned = 0;
    if (transferIsInFlight(transfer.status)) {
      const locations = await tx.location.findMany({ where: { storeId, id: { in: [transfer.originLocationId, transfer.destinationLocationId] } }, select: { id: true, name: true } });
      const origin = locations.find((l) => l.id === transfer.originLocationId);
      const destination = locations.find((l) => l.id === transfer.destinationLocationId);
      if (!origin || !destination) throw new UserError("One of this transfer's locations no longer exists");
      returned = await unwind(tx, storeId, transfer, userId, (line) => [
        { locationId: destination.id, changes: { incoming: -outstandingUnits(line) }, reason: "MOVEMENT_CANCELED" as const },
        { locationId: origin.id, changes: { available: outstandingUnits(line) }, reason: "MOVEMENT_CANCELED" as const },
      ]);
      await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status: next, cancelledAt: new Date() } });
      await logTransferEvent(
        tx,
        storeId,
        transfer.id,
        "transfer_cancelled",
        `Transfer ${transfer.name} was cancelled: ${plural(returned, "item")} went back to ${origin.name}${input.note ? ` (${input.note})` : ""}`,
        userId,
      );
    } else {
      await tx.inventoryTransfer.update({ where: { id: transfer.id }, data: { status: next, cancelledAt: new Date() } });
      await logTransferEvent(tx, storeId, transfer.id, "transfer_cancelled", `Transfer ${transfer.name} was cancelled before it shipped${input.note ? `: ${input.note}` : ""}`, userId);
    }
    return { status: next, returned, productIds: productIdsOf(transfer) };
  }, TX_OPTIONS);
  afterTransferWrite(storeId, result.productIds);
  return { status: result.status, returned: result.returned };
}

/**
 * Move every line's outstanding units out of the destination's `incoming` and wherever the caller
 * says they went. Shared by the two terminal paths so the "no `incoming` is ever left stranded"
 * rule is written once, and so both share one `groupId` per action.
 */
async function unwind(
  tx: Tx,
  storeId: string,
  transfer: LoadedTransfer,
  userId: string | null,
  moves: (line: LoadedLine) => { locationId: string; changes: Parameters<typeof moveInventory>[1]["changes"]; reason: "SHRINKAGE" | "MOVEMENT_CANCELED" }[],
) {
  // Only the lines still owing units move, and they move in the order the lock takes their rows —
  // TRANSFER_INCLUDE hands them over in title order, which is for the screens, not for Postgres.
  const pending = transfer.lineItems.filter((line) => outstandingUnits(line) > 0).sort(byInventoryItemId);
  await lockStockRows(tx, storeId, pending.map((l) => l.inventoryItemId));

  const groupId = randomUUID();
  const uri = reference(transfer.id);
  let total = 0;
  for (const line of pending) {
    const outstanding = outstandingUnits(line);
    total += outstanding;
    for (const move of moves(line)) {
      await moveInventory(tx, { storeId, inventoryItemId: line.inventoryItemId, locationId: move.locationId, changes: move.changes, reason: move.reason, referenceDocumentUri: uri, userId, groupId });
    }
  }
  return total;
}

// ───────────────────────── reads ─────────────────────────

export type TransferListQuery = { status?: string; q?: string; page?: number; pageSize?: number };

/** Admin Transfers list: every transfer of the store, newest first, with its locations and counts. */
export async function listTransfers(storeId: string, query: TransferListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? 50, 250);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const status = query.status && query.status !== "all" ? (query.status.toUpperCase() as TransferStatus) : undefined;
  // the search narrows the tabs too: a count above a filtered table has to be the count of that table
  const search: Prisma.InventoryTransferWhereInput = q
    ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { referenceName: { contains: q, mode: "insensitive" as const } }] }
    : {};
  const where: Prisma.InventoryTransferWhereInput = { storeId, ...(status ? { status } : {}), ...search };
  const [total, rows, counts] = await Promise.all([
    db.inventoryTransfer.count({ where }),
    db.inventoryTransfer.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        originLocation: { select: { name: true } },
        destinationLocation: { select: { name: true } },
        lineItems: { select: { quantity: true, shippedQuantity: true, receivedQuantity: true, rejectedQuantity: true } },
      },
    }),
    db.inventoryTransfer.groupBy({ by: ["status"], where: { storeId, ...search }, _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
  return {
    total,
    page,
    pageSize,
    counts: { all: counts.reduce((s, c) => s + c._count._all, 0), ...byStatus } as Record<string, number>,
    rows: rows.map((t) => {
      const totals = transferTotals(t.lineItems);
      return {
        id: t.id,
        name: t.name,
        status: t.status,
        referenceName: t.referenceName,
        originName: t.originLocation.name,
        destinationName: t.destinationLocation.name,
        expectedArrivalOn: t.expectedArrivalOn,
        createdAt: t.createdAt,
        totals,
      };
    }),
  };
}

/** One transfer with its lines, its locations and its timeline, for the transfer page. */
export async function getTransferDetail(storeId: string, transferId: string) {
  const transfer = await db.inventoryTransfer.findFirst({ where: { id: transferId, storeId }, include: TRANSFER_INCLUDE });
  if (!transfer) return null;
  const events = await db.event.findMany({ where: { storeId, subjectType: "TRANSFER", subjectId: transferId, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 });
  const userIds = [...new Set([transfer.createdByUserId, ...events.map((e) => e.userId)].filter((x): x is string => Boolean(x)))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return {
    transfer,
    totals: transferTotals(transfer.lineItems),
    createdByName: transfer.createdByUserId ? (userName.get(transfer.createdByUserId) ?? null) : null,
    events: events.map((e) => ({ id: e.id, message: e.message, createdAt: e.createdAt, userName: e.userId ? (userName.get(e.userId) ?? null) : null })),
  };
}

export type TransferDetail = NonNullable<Awaited<ReturnType<typeof getTransferDetail>>>;

/**
 * What the origin holds of variants already on a draft, keyed by variant id. The new-transfer form
 * calls this when the merchant changes the origin: the availability the picker showed belonged to
 * the old one, and a line the new origin cannot cover is worth a warning at draft time even though
 * the real gate is at ship time.
 */
export async function transferAvailability(storeId: string, locationId: string, variantIds: readonly string[]): Promise<Record<string, number>> {
  const ids = [...new Set(variantIds)].slice(0, 100);
  if (!ids.length) return {};
  const variants = await db.productVariant.findMany({
    where: { storeId, id: { in: ids }, inventoryItem: { tracked: true } },
    select: { id: true, inventoryItem: { select: { inventoryLevels: { where: { locationId, storeId }, select: { available: true } } } } },
  });
  return Object.fromEntries(variants.map((v) => [v.id, v.inventoryItem.inventoryLevels[0]?.available ?? 0]));
}

/**
 * The transfer picker's rows: tracked variants only, with `available` read from the *origin's*
 * level rather than summed across the store, because that is the only number a shipment can spend.
 * Shaped as DraftPickerProduct so the existing ProductPicker can be reused as it stands.
 */
export async function searchTransferItems(storeId: string, locationId: string, q: string, take = 25): Promise<DraftPickerProduct[]> {
  const location = await db.location.findFirst({ where: { id: locationId, storeId }, select: { id: true } });
  if (!location) return [];
  const term = q.trim().slice(0, 100);
  const products = await db.product.findMany({
    where: {
      storeId,
      status: { not: "ARCHIVED" },
      variants: { some: { inventoryItem: { tracked: true } } },
      ...(term ? { OR: [{ title: { contains: term, mode: "insensitive" } }, { variants: { some: { sku: { contains: term, mode: "insensitive" } } } }] } : {}),
    },
    orderBy: { title: "asc" },
    take,
    select: {
      id: true,
      title: true,
      status: true,
      isGiftCard: true,
      media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } },
      variants: {
        orderBy: { position: "asc" },
        where: { inventoryItem: { tracked: true } },
        select: {
          id: true,
          title: true,
          sku: true,
          price: true,
          taxable: true,
          inventoryPolicy: true,
          media: { select: { mediaFile: { select: { url: true } } } },
          inventoryItem: { select: { requiresShipping: true, weightGrams: true, inventoryLevels: { where: { locationId: location.id }, select: { available: true } } } },
        },
      },
    },
  });
  return products
    .filter((p) => p.variants.length > 0)
    .map((p) => {
      const imageUrl = p.media[0]?.mediaFile.url ?? null;
      return {
        id: p.id,
        title: p.title,
        status: p.status,
        imageUrl,
        variants: p.variants.map((v) => ({
          id: v.id,
          title: v.title === "Default Title" ? null : v.title,
          sku: v.sku,
          price: v.price,
          taxable: v.taxable,
          requiresShipping: v.inventoryItem.requiresShipping,
          weightGrams: v.inventoryItem.weightGrams,
          isGiftCard: p.isGiftCard,
          // a transfer has no collections to price against; the picker only reads this for discounts
          collectionIds: [],
          imageUrl: v.media?.mediaFile.url ?? imageUrl,
          available: v.inventoryItem.inventoryLevels[0]?.available ?? 0,
          inventoryPolicy: v.inventoryPolicy,
        })),
      };
    });
}
