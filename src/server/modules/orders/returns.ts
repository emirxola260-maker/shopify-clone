import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { byInventoryItemId, lockStockRows, moveInventory, type MoveInventoryInput } from "@/server/modules/inventory";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { returnPayload } from "@/server/modules/webhooks/payloads";
import {
  nextReturnStatus,
  outstandingUnits,
  returnIsFullyReceived,
  returnReasonLabel,
  returnableQuantity,
  type ReturnState,
} from "@/lib/commerce/returns";
import { createReturnInputSchema, declineReturnInputSchema, receiveReturnInputSchema } from "@/lib/schemas/returns";
import { logOrderEvent, lockOrder, TX_OPTIONS } from "./core";
import { done } from "./operations";

/**
 * Returns (docs/PLAN.md Appendix P): the customer is sending units back.
 *
 * A return never computes money — the refund engine keeps doing that — and never guesses at stock:
 * units come back through `moveInventory` at *receipt*, tagged `return:<id>`, which is why a refund
 * that settles a return must not restock them again (createRefund enforces that).
 *
 * Every mutation runs in one transaction that holds the order's row lock, so a return, a refund and
 * a fulfillment on the same order serialize, and ends with `done()`: a receipt changes what the
 * storefront may sell.
 */

type Tx = Prisma.TransactionClient;

const RECEIVED_LOCATION_NEEDED = "Choose one of your store's locations to receive the items at";

/** The order rows the returnable-quantity rules read (a subset of getOrderDetail's shape). */
const ORDER_FOR_RETURNS = {
  lineItems: { orderBy: { createdAt: "asc" } },
  fulfillmentOrders: { select: { status: true, lineItems: { select: { lineItemId: true, remainingQuantity: true } } } },
  returns: { include: { lineItems: true } },
} satisfies Prisma.OrderInclude;

/** What `returnableUnits` needs of an order — the admin order detail satisfies it as it stands. */
export type OrderReturnQuantities = {
  lineItems: readonly { id: string; quantity: number; fulfilledQuantity: number; refundedQuantity: number }[];
  fulfillmentOrders: readonly { status: string; lineItems: readonly { lineItemId: string; remainingQuantity: number }[] }[];
  returns: readonly {
    status: string;
    lineItems: readonly { lineItemId: string; quantity: number; receivedQuantity: number; restockedQuantity: number; damagedQuantity: number; refundedQuantity: number }[];
  }[];
};

/** Every return on the order, in the shape the pure engine takes. */
export function returnStatesOf(returns: OrderReturnQuantities["returns"]): ReturnState[] {
  return returns.map((r) => ({
    status: r.status as ReturnState["status"],
    lines: r.lineItems.map((l) => ({
      lineItemId: l.lineItemId,
      quantity: l.quantity,
      receivedQuantity: l.receivedQuantity,
      restockedQuantity: l.restockedQuantity,
      damagedQuantity: l.damagedQuantity,
      refundedQuantity: l.refundedQuantity,
    })),
  }));
}

/**
 * Units of each line the customer can still be recorded as returning, keyed by line item id.
 * Units still waiting on an open fulfillment order are what tells a refund that removed an
 * unshipped unit apart from one that sent a shipped unit back (see the engine).
 */
export function returnableUnits(order: OrderReturnQuantities): Map<string, number> {
  const states = returnStatesOf(order.returns);
  const openRemaining = new Map<string, number>();
  for (const fo of order.fulfillmentOrders) {
    if (fo.status === "CLOSED" || fo.status === "CANCELLED") continue;
    for (const l of fo.lineItems) openRemaining.set(l.lineItemId, (openRemaining.get(l.lineItemId) ?? 0) + l.remainingQuantity);
  }
  return new Map(
    order.lineItems.map((li) => [
      li.id,
      returnableQuantity(
        { lineItemId: li.id, quantity: li.quantity, fulfilledQuantity: li.fulfilledQuantity, refundedQuantity: li.refundedQuantity, openRemaining: openRemaining.get(li.id) ?? 0 },
        states,
      ),
    ]),
  );
}

/**
 * An order row that a return changed. The refund screen keys its draft on `Order.updatedAt`, and a
 * receipt that restocks must drop that draft — nothing else on the order row moves.
 */
function touchOrder(tx: Tx, orderId: string) {
  return tx.order.update({ where: { id: orderId }, data: { updatedAt: new Date() }, select: { id: true } });
}

async function loadOrderForReturns(tx: Tx, storeId: string, orderId: string) {
  const order = await tx.order.findFirst({ where: { id: orderId, storeId }, include: ORDER_FOR_RETURNS });
  if (!order) throw new UserError("Order not found");
  return order;
}

/** The return with everything a mutation needs, and its order locked for the rest of the transaction. */
async function lockReturn(tx: Tx, storeId: string, returnId: string) {
  const found = await tx.return.findFirst({ where: { id: returnId, storeId }, select: { orderId: true } });
  if (!found) throw new UserError("Return not found");
  await lockOrder(tx, storeId, found.orderId);
  // read again under the lock: another request may have moved it on while we waited
  return tx.return.findFirstOrThrow({
    where: { id: returnId, storeId },
    include: {
      order: { select: { id: true, name: true } },
      lineItems: { include: { lineItem: { select: { id: true, name: true, title: true, variantId: true } } } },
    },
  });
}

type LockedReturn = Awaited<ReturnType<typeof lockReturn>>;

function returnEvent(tx: Tx, storeId: string, r: { orderId: string }, action: string, message: string, userId: string | null) {
  return logOrderEvent(tx, storeId, r.orderId, action, message, { userId });
}

// ───────────────────────── create ─────────────────────────

/**
 * Record a return for units the customer is sending back. `requested: true` records what the
 * customer asked for (REQUESTED, then Approve or Decline); otherwise the return is OPEN at once.
 */
export async function createReturn(storeId: string, orderId: string, raw: unknown, userId: string | null) {
  const input = createReturnInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await loadOrderForReturns(tx, storeId, orderId);
    if (order.cancelledAt) throw new UserError("Cancelled orders can't take a return");

    const seen = new Set<string>();
    const returnable = returnableUnits(order);
    const lines = input.lines.filter((l) => l.quantity > 0);
    if (!lines.length) throw new UserError("Choose at least one item to return");
    for (const line of lines) {
      if (seen.has(line.lineItemId)) throw new UserError("Choose each item once");
      seen.add(line.lineItemId);
      const li = order.lineItems.find((l) => l.id === line.lineItemId);
      if (!li) throw new UserError("Those items can't be returned");
      const left = returnable.get(li.id) ?? 0;
      if (line.quantity > left) throw new UserError(left > 0 ? `Only ${left} of ${li.name} can be returned` : `${li.name} can't be returned`);
    }

    // numbers are per order and allocated under the order lock, so they are gapless like order numbers
    const number = (await tx.return.count({ where: { orderId } })) + 1;
    const status = input.requested ? "REQUESTED" : "OPEN";
    const now = new Date();
    const created = await tx.return.create({
      data: {
        storeId,
        orderId,
        number,
        name: `${order.name}-R${number}`,
        status,
        note: input.note,
        requestedAt: input.requested ? now : null,
        approvedAt: input.requested ? null : now,
        createdByUserId: userId,
        lineItems: {
          create: lines.map((l) => ({ storeId, lineItemId: l.lineItemId, quantity: l.quantity, reason: l.reason, reasonNote: l.reasonNote })),
        },
      },
      select: { id: true, name: true, status: true },
    });

    const units = lines.reduce((s, l) => s + l.quantity, 0);
    const reasons = [...new Set(lines.map((l) => l.reason).filter((r) => r !== "UNKNOWN"))].map(returnReasonLabel);
    await returnEvent(
      tx,
      storeId,
      { orderId },
      input.requested ? "return_requested" : "return_created",
      `${input.requested ? "Return requested" : "Return created"}: ${created.name} for ${units} item${units === 1 ? "" : "s"}${reasons.length ? ` (${reasons.join(", ")})` : ""}`,
      userId,
    );
    await touchOrder(tx, orderId);
    await emitWebhook(tx, storeId, "RETURNS_CREATE", () => returnPayload(tx, storeId, created.id));
    return created;
  }, TX_OPTIONS);
  done(storeId, orderId);
  return result;
}

// ───────────────────────── approve, decline, close ─────────────────────────

/** A recorded request the merchant agrees to: the items are now expected back. */
export async function approveReturn(storeId: string, returnId: string, userId: string | null) {
  return transition(storeId, returnId, userId, {
    event: "APPROVE",
    action: "return_approved",
    data: () => ({ approvedAt: new Date() }),
    message: (r) => `Return ${r.name} was approved`,
  });
}

export async function declineReturn(storeId: string, returnId: string, raw: unknown, userId: string | null) {
  const input = declineReturnInputSchema.parse(raw);
  return transition(storeId, returnId, userId, {
    event: "DECLINE",
    action: "return_declined",
    data: () => ({ declinedAt: new Date(), declineReason: input.reason, declineNote: input.note }),
    // declining frees the units it held, so the merchant can record a different return later
    message: (r) => `Return ${r.name} was declined${input.note ? `: ${input.note}` : ""}`,
  });
}

/**
 * Close a return: everything that was coming back has arrived, or nothing ever will. A closed
 * return only holds the units that actually arrived or were refunded, so closing an empty one
 * hands its units back to the returnable pool instead of stranding them.
 */
export async function closeReturn(storeId: string, returnId: string, userId: string | null) {
  return transition(storeId, returnId, userId, {
    event: "CLOSE",
    action: "return_closed",
    data: () => ({ closedAt: new Date() }),
    message: (r) => {
      const received = r.lineItems.reduce((s, l) => s + l.receivedQuantity, 0);
      const expected = r.lineItems.reduce((s, l) => s + l.quantity, 0);
      return `Return ${r.name} was closed${received < expected ? ` with ${expected - received} item${expected - received === 1 ? "" : "s"} never received` : ""}`;
    },
  });
}

async function transition(
  storeId: string,
  returnId: string,
  userId: string | null,
  step: {
    event: "APPROVE" | "DECLINE" | "CLOSE";
    action: string;
    data: () => Prisma.ReturnUpdateInput;
    message: (r: LockedReturn) => string;
  },
) {
  const { orderId, status } = await db.$transaction(async (tx) => {
    const found = await lockReturn(tx, storeId, returnId);
    const next = nextReturnStatus(found.status, step.event);
    await tx.return.update({ where: { id: found.id }, data: { status: next, ...step.data() } });
    await returnEvent(tx, storeId, found, step.action, step.message(found), userId);
    await touchOrder(tx, found.orderId);
    await emitWebhook(tx, storeId, "RETURNS_UPDATE", () => returnPayload(tx, storeId, found.id));
    return { orderId: found.orderId, status: next };
  }, TX_OPTIONS);
  done(storeId, orderId);
  return { status };
}

// ───────────────────────── receive ─────────────────────────

/**
 * The items arrived. Each line says how many units came back and where they go: onto the shelf
 * (`available`, reason RESTOCK), into damaged stock (reason DAMAGED) or nowhere at all. This is the
 * only place a return moves stock, which is what makes the "never restock twice" rule enforceable.
 */
export async function receiveReturnItems(storeId: string, returnId: string, raw: unknown, userId: string | null) {
  const input = receiveReturnInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const found = await lockReturn(tx, storeId, returnId);
    if (found.status !== "OPEN") {
      throw new UserError(
        found.status === "REQUESTED" ? "Approve this return before receiving items" : found.status === "CLOSED" ? "This return is already closed" : "This return was declined",
      );
    }
    nextReturnStatus(found.status, "RECEIVE");

    const lines = input.lines.filter((l) => l.quantity > 0);
    if (!lines.length) throw new UserError("Enter how many items arrived");

    // the receipt puts stock somewhere, so the location is checked once, against this store
    const resolveLocation = async () => {
      if (!input.locationId) throw new UserError(RECEIVED_LOCATION_NEEDED);
      const location = await tx.location.findFirst({ where: { id: input.locationId, storeId }, select: { id: true } });
      if (!location) throw new UserError(RECEIVED_LOCATION_NEEDED);
      return location.id;
    };
    const locationId = lines.some((l) => l.disposition !== "NONE") ? await resolveLocation() : null;

    // one groupId for the whole receipt, as every other multi-line stock movement does
    const groupId = randomUUID();
    const variantIds = [...new Set(found.lineItems.map((l) => l.lineItem.variantId).filter((v): v is string => Boolean(v)))];
    const variants = variantIds.length
      ? await tx.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, inventoryItemId: true, inventoryItem: { select: { tracked: true } } } })
      : [];
    const trackedItem = new Map(variants.filter((v) => v.inventoryItem.tracked).map((v) => [v.id, v.inventoryItemId]));

    let restocked = 0;
    let damaged = 0;
    let received = 0;
    /** The tracked inventory item behind a return line, or null for an untracked or custom one. */
    const itemForLine = (returnLineItemId: string) => {
      const variantId = found.lineItems.find((l) => l.id === returnLineItemId)?.lineItem.variantId;
      return variantId ? (trackedItem.get(variantId) ?? null) : null;
    };
    // Every level row this receipt could move, taken through lockStockRows before any of them moves,
    // and the movements themselves collected and applied afterwards in that same order: the receive
    // panel names its lines in whatever order the browser built them, while transfers, fulfillments
    // and refunds walk the same rows sorted. See src/server/modules/inventory.
    await lockStockRows(tx, storeId, locationId ? lines.filter((l) => l.disposition !== "NONE").map((l) => itemForLine(l.returnLineItemId)) : []);
    const moves: MoveInventoryInput[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      if (seen.has(line.returnLineItemId)) throw new UserError("Enter one quantity per item");
      seen.add(line.returnLineItemId);
      const rl = found.lineItems.find((l) => l.id === line.returnLineItemId);
      if (!rl) throw new UserError("Those items aren't on this return");
      const outstanding = outstandingUnits(rl);
      if (line.quantity > outstanding) {
        throw new UserError(outstanding > 0 ? `You can receive up to ${outstanding} of ${rl.lineItem.name}` : `Every ${rl.lineItem.name} on this return has already been received`);
      }
      // an untracked variant has no stock to move, so no ledger row and no disposition counter
      const inventoryItemId = itemForLine(rl.id);
      const movesStock = inventoryItemId && locationId && line.disposition !== "NONE";
      if (movesStock) {
        moves.push({
          storeId,
          inventoryItemId,
          locationId,
          changes: line.disposition === "RESTOCK" ? { available: line.quantity } : { damaged: line.quantity },
          reason: line.disposition === "RESTOCK" ? "RESTOCK" : "DAMAGED",
          referenceDocumentUri: `return:${found.id}`,
          userId,
          groupId,
        });
      }
      await tx.returnLineItem.update({
        where: { id: rl.id },
        data: {
          receivedQuantity: { increment: line.quantity },
          ...(movesStock && line.disposition === "RESTOCK" ? { restockedQuantity: { increment: line.quantity } } : {}),
          ...(movesStock && line.disposition === "DAMAGED" ? { damagedQuantity: { increment: line.quantity } } : {}),
        },
      });
      received += line.quantity;
      if (movesStock && line.disposition === "RESTOCK") restocked += line.quantity;
      if (movesStock && line.disposition === "DAMAGED") damaged += line.quantity;
    }
    // the stock, in the order the lock took the rows in
    for (const m of [...moves].sort(byInventoryItemId)) await moveInventory(tx, m);

    // everything the customer said they would send back has arrived: nothing is left to receive
    const after = await tx.returnLineItem.findMany({ where: { returnId: found.id }, select: { quantity: true, receivedQuantity: true } });
    const closed = returnIsFullyReceived(after);
    if (closed) await tx.return.update({ where: { id: found.id }, data: { status: "CLOSED", closedAt: new Date() } });

    const where = restocked > 0 || damaged > 0 ? ` (${[restocked > 0 ? `${restocked} restocked` : null, damaged > 0 ? `${damaged} damaged` : null].filter(Boolean).join(", ")})` : "";
    await returnEvent(tx, storeId, found, "return_received", `Received ${received} item${received === 1 ? "" : "s"} on return ${found.name}${where}`, userId);
    await touchOrder(tx, found.orderId);
    await emitWebhook(tx, storeId, "RETURNS_UPDATE", () => returnPayload(tx, storeId, found.id));
    return { orderId: found.orderId, status: closed ? ("CLOSED" as const) : ("OPEN" as const), closed, received, restocked };
  }, TX_OPTIONS);
  done(storeId, result.orderId);
  return { status: result.status, closed: result.closed, received: result.received, restocked: result.restocked };
}

// ───────────────────────── reads ─────────────────────────

export type ReturnListQuery = { status?: string; q?: string; page?: number; pageSize?: number };

/** Admin Returns list: every return of the store, newest first, with its order and counts. */
export async function listReturns(storeId: string, query: ReturnListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? 50, 250);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const status = query.status && query.status !== "all" ? (query.status.toUpperCase() as Prisma.EnumReturnStatusFilter["equals"]) : undefined;
  // the search narrows the tabs too: a count above a filtered table has to be the count of that table
  const search: Prisma.ReturnWhereInput = q
    ? {
        OR: [
          { name: { contains: q, mode: "insensitive" as const } },
          { order: { name: { contains: q, mode: "insensitive" as const } } },
          { order: { email: { contains: q, mode: "insensitive" as const } } },
        ],
      }
    : {};
  const where: Prisma.ReturnWhereInput = { storeId, ...(status ? { status } : {}), ...search };
  const [total, rows, counts] = await Promise.all([
    db.return.count({ where }),
    db.return.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        order: { select: { id: true, name: true, email: true, customer: { select: { firstName: true, lastName: true, email: true } } } },
        lineItems: { select: { quantity: true, receivedQuantity: true } },
      },
    }),
    db.return.groupBy({ by: ["status"], where: { storeId, ...search }, _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
  return {
    total,
    page,
    pageSize,
    counts: { all: counts.reduce((s, c) => s + c._count._all, 0), ...byStatus } as Record<string, number>,
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      createdAt: r.createdAt,
      orderId: r.order.id,
      orderName: r.order.name,
      // falls through to the order's own address, the same as the orders list: a redacted customer
      // has no name and no address left on the row, and the order keeps the one it was placed with
      customerName: r.order.customer ? [r.order.customer.firstName, r.order.customer.lastName].filter(Boolean).join(" ") || r.order.customer.email || r.order.email : r.order.email,
      itemCount: r.lineItems.reduce((s, l) => s + l.quantity, 0),
      receivedCount: r.lineItems.reduce((s, l) => s + l.receivedQuantity, 0),
    })),
  };
}

/** One return with its lines, for the "Receive items" screen. */
export async function getReturnDetail(storeId: string, returnId: string) {
  return db.return.findFirst({
    where: { id: returnId, storeId },
    include: {
      order: { select: { id: true, name: true, cancelledAt: true } },
      lineItems: {
        orderBy: { lineItem: { createdAt: "asc" } },
        include: { lineItem: { select: { id: true, name: true, title: true, variantTitle: true, sku: true, imageUrl: true, variantId: true, productId: true } } },
      },
      refunds: { select: { id: true, totalRefunded: true } },
    },
  });
}

export type ReturnDetail = NonNullable<Awaited<ReturnType<typeof getReturnDetail>>>;
