import "server-only";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { formatMoney } from "@/lib/money";
import { byInventoryItemId, lockStockRows, moveInventory, type MoveInventoryInput } from "@/server/modules/inventory";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { getStripe } from "@/server/payments/stripe";
import { logOrderEvent, lockOrder, TX_OPTIONS } from "./core";
import { carrierTrackingUrl } from "@/lib/carriers";
import { creditGiftCard } from "@/server/modules/gift-cards";
import {
  IllegalFulfillmentOrderTransitionError,
  OrderStatusInputError,
  financialAggregates,
  fulfillEventFor,
  fulfillmentHoldReasonLabel,
  fulfillmentStatus as deriveFulfillmentStatus,
  isManualHoldReason,
  nextFulfillmentOrderStatus,
  orderShouldClose,
  type ManualFulfillmentHoldReason,
} from "@/lib/commerce/order-status";
import { distributeRefundAcrossTransactions, suggestRefund, type RefundRequest } from "@/lib/commerce/refunds";
import { byShipmentAge, refundedFulfilledUnits, restockableFulfilledUnits, shipmentLocations, takeFromShipments, type LineShipment, type ReturnState } from "@/lib/commerce/returns";
import { DELIVERY_EVENT_NOTIFICATION, type DeliveryEventStatus } from "@/server/modules/notifications/catalog";
import { enqueueEmailOnce } from "@/server/modules/notifications/enqueue";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { orderPayload, refundPayload, fulfillmentPayload, fulfillmentEventPayload, returnPayload } from "@/server/modules/webhooks/payloads";
import { actorUserId, type ActorInput } from "@/server/modules/staff/actor";

type Tx = Prisma.TransactionClient;

/** How far along an order's fulfillment is, so undoing a shipment isn't reported as progress. */
const FULFILLMENT_PROGRESS: Record<string, number> = { UNFULFILLED: 0, ON_HOLD: 0, SCHEDULED: 0, PARTIALLY_FULFILLED: 1, FULFILLED: 2 };

/** The columns a webhook receiver would notice; everything else on an order is derived from them. */
const WATCHED = ["financialStatus", "fulfillmentStatus", "totalReceived", "totalRefunded", "totalCapturable", "netPayment", "totalOutstanding", "closedAt"] as const;

/** The subset of WATCHED that is money. A shipment moves none of it, which is what makes it a tell. */
const MONEY_WATCHED = ["financialStatus", "totalReceived", "totalRefunded", "totalCapturable", "netPayment", "totalOutstanding"] as const;

type OrderStateRow = Record<string, unknown>;

/**
 * recomputeOrder is where every order path already re-derives status, so it is also where order
 * webhooks are decided: it has the row as it was and the row as it now is. One transition per
 * recompute, and at most one orders/updated per merchant action (the `once` key collapses a second
 * recompute in the same transaction) — order editing relies on that.
 */
async function emitOrderTransition(tx: Tx, storeId: string, before: OrderStateRow, after: OrderStateRow, opts: { suppressUpdated?: boolean; unitsFulfilled?: number } = {}) {
  const orderId = after.id as string;
  const payload = () => orderPayload(tx, storeId, orderId);
  let queued = 0;
  let specific = false;
  if (before.financialStatus !== "PAID" && after.financialStatus === "PAID") {
    queued += await emitWebhook(tx, storeId, "ORDERS_PAID", payload);
    specific = true;
  }
  const beforeProgress = FULFILLMENT_PROGRESS[String(before.fulfillmentStatus)] ?? 0;
  const afterProgress = FULFILLMENT_PROGRESS[String(after.fulfillmentStatus)] ?? 0;
  /*
   * The derived status is not on its own a measure of progress. `fulfillmentStatus()` reads
   * FULFILLED from "nothing remains and something shipped", so a refund or an order edit that takes
   * the last *unshipped* units off the order closes its fulfillment order and raises the status
   * without anything having been sent. Only units this write actually shipped count, which is why
   * the number comes from the caller: `createFulfillment` is the one path that ships any.
   */
  const movedForward = (opts.unitsFulfilled ?? 0) > 0 && afterProgress > beforeProgress;
  // a shipment moves no money, so if money moved too this write is more than the shipment topic says
  const moneyMoved = MONEY_WATCHED.some((key) => String(before[key] ?? "") !== String(after[key] ?? ""));
  if (movedForward && after.fulfillmentStatus === "FULFILLED") {
    queued += await emitWebhook(tx, storeId, "ORDERS_FULFILLED", payload);
    specific ||= !moneyMoved;
  } else if (movedForward && after.fulfillmentStatus === "PARTIALLY_FULFILLED") {
    queued += await emitWebhook(tx, storeId, "ORDERS_PARTIALLY_FULFILLED", payload);
    specific ||= !moneyMoved;
  }
  // a shipment that was undone, items taken off, money that moved, an order that closed: no topic of
  // its own, but the receiver still has to hear about it
  const moved = WATCHED.some((key) => String(before[key] ?? "") !== String(after[key] ?? ""));
  if (!specific && moved && !opts.suppressUpdated) queued += await emitWebhook(tx, storeId, "ORDERS_UPDATED", payload, { once: `orders/updated:${orderId}` });
  return queued;
}

/** Anything that changes an order without touching money or fulfillment (a note, tags, tracking). */
export async function emitOrderUpdated(tx: Tx, storeId: string, orderId: string) {
  return emitWebhook(tx, storeId, "ORDERS_UPDATED", () => orderPayload(tx, storeId, orderId), { once: `orders/updated:${orderId}` });
}

/**
 * Re-derive payment/fulfillment status, money aggregates and closing from source rows, and keep
 * Customer.amountSpent in step (Appendix E).
 *
 * `suppressWebhooks`: the caller is going to describe this write with a better topic of its own
 * (a brand-new order is created, not updated; a cancelled one is cancelled).
 *
 * `suppressOrderUpdated`: this is one step of a larger merchant action whose *last* transaction
 * emits the single orders/updated (order editing writes in three transactions, so the `once` key,
 * which only lives as long as one transaction, cannot collapse them).
 *
 * `unitsFulfilled`: how many units this write actually shipped. Without it the derived status alone
 * would report a removal as progress, so it defaults to "none" and only `createFulfillment` passes
 * a number; a path that ships units and forgets it loses the specific topic but still emits
 * orders/updated, which is the safe way round.
 */
export async function recomputeOrder(tx: Tx, orderId: string, opts: { suppressWebhooks?: boolean; suppressOrderUpdated?: boolean; unitsFulfilled?: number } = {}) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { transactions: true, fulfillmentOrders: { include: { lineItems: true } }, lineItems: { include: { _count: { select: { giftCards: true } } } } },
  });
  // A refund for more or less than the items it covers (goodwill money, a restocking fee) records the
  // difference as a REFUND_DISCREPANCY; it changes what the buyer owes without touching the items.
  const discrepancy = await tx.orderAdjustment.aggregate({ where: { refund: { orderId }, kind: "REFUND_DISCREPANCY" }, _sum: { amount: true } });
  const owed = Math.max(0, order.currentTotalPrice - (discrepancy._sum.amount ?? 0));
  const cancelled = Boolean(order.cancelledAt);
  // nothing is owed any more on an unpaid order (every item taken off): its pending manual payment is moot
  const received = order.transactions.some((t) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS");
  if (!cancelled && owed === 0 && !received) {
    const moot = order.transactions.filter((t) => t.kind === "SALE" && t.status === "PENDING");
    if (moot.length) {
      await tx.orderTransaction.updateMany({ where: { id: { in: moot.map((t) => t.id) } }, data: { status: "FAILURE", message: "No payment is due any more" } });
      for (const t of moot) t.status = "FAILURE";
    }
  }
  const fin = financialAggregates(
    order.transactions.map((t) => ({ id: t.id, kind: t.kind, status: t.status, amount: t.amount, parentTransactionId: t.parentTransactionId, authorizationExpiresAt: t.authorizationExpiresAt })),
    // totalPrice is the order's original total (0 marks a free order); the engine compares an open
    // order's payments with what is still owed and a cancelled one with the original total
    { totalPrice: order.totalPrice, currentTotalPrice: owed, cancelled },
    new Date(),
  );
  // what the buyer spent on this order = money kept + money still owed; follow its change
  const spentDelta = fin.netPayment + fin.totalOutstanding - (order.netPayment + order.totalOutstanding);
  if (order.customerId && spentDelta !== 0) await tx.customer.update({ where: { id: order.customerId }, data: { amountSpent: { increment: spentDelta } } });
  const ful = deriveFulfillmentStatus(
    order.fulfillmentOrders.map((fo) => ({ status: fo.status, lineItems: fo.lineItems.map((l) => ({ remainingQuantity: l.remainingQuantity })) })),
    order.lineItems.map((l) => ({ fulfilledQuantity: l.fulfilledQuantity })),
  );
  const close = orderShouldClose({ fulfillmentStatus: ful, totalOutstanding: fin.totalOutstanding, lineItems: order.lineItems.map((l) => ({ currentQuantity: l.currentQuantity })), cancelled });
  // gift cards bought on this order are issued once it is fully paid (job GIFT_CARD_ISSUE)
  if (!cancelled && fin.financialStatus === "PAID" && order.lineItems.some((l) => l.isGiftCard && l.currentQuantity > l._count.giftCards)) {
    await enqueue(tx, "GIFT_CARD_ISSUE", { orderId }, { storeId: order.storeId, uniqueKey: `gift-card-issue:${orderId}` });
  }
  const updated = await tx.order.update({
    where: { id: orderId },
    data: {
      financialStatus: fin.financialStatus,
      fulfillmentStatus: ful,
      totalReceived: fin.totalReceived,
      totalRefunded: fin.totalRefunded,
      totalCapturable: fin.totalCapturable,
      netPayment: fin.netPayment,
      totalOutstanding: fin.totalOutstanding,
      closedAt: close ? (order.closedAt ?? new Date()) : null,
    },
  });
  if (!opts.suppressWebhooks) {
    await emitOrderTransition(tx, order.storeId, order as unknown as OrderStateRow, updated as unknown as OrderStateRow, { suppressUpdated: opts.suppressOrderUpdated, unitsFulfilled: opts.unitsFulfilled });
  }
  return updated;
}

/** Σ of captures (succeeded or still pending) recorded against one authorization. */
function sumCaptures(transactions: { kind: string; status: string; amount: number; parentTransactionId: string | null }[], authId: string) {
  return transactions.filter((t) => t.kind === "CAPTURE" && t.parentTransactionId === authId && (t.status === "SUCCESS" || t.status === "PENDING")).reduce((s, t) => s + t.amount, 0);
}

/**
 * After an order write commits: expire the storefront's product cache (stock may have moved) and
 * drain the queue. Exported for the returns service, which ends its writes the same way; it stays
 * here because core.ts must not import @/server/cache or the job kick (notifications import core).
 */
export function done(storeId: string, orderId: string) {
  invalidate(tags.products(storeId));
  kickJobs();
  return orderId;
}

// ───────────────────────── payments ─────────────────────────

/**
 * Record payment for an order with a pending manual payment (or any outstanding balance).
 *
 * `amount` is the money that actually arrived, in minor units; `null` (the default, and what every
 * caller but the order page passes) means the whole outstanding balance. Anything less is a part
 * payment — a deposit, or a bank transfer that came up short — and it is recorded as its own SUCCESS
 * manual SALE while the pending manual row stays open holding exactly what is still owed. Two
 * consequences are deliberate: the ledger's SUCCESS rows always sum to `totalReceived`, and the
 * order keeps offering "Mark as paid" until the balance reaches zero.
 *
 * Only a payment that clears the balance releases an AWAITING_PAYMENT hold. Releasing it on a
 * deposit would hand over a shipment nobody has paid for, and `releaseFulfillmentHold` refuses a
 * hand release while a balance remains, so the two paths agree on who may unlock it.
 */
export async function markAsPaid(storeId: string, orderId: string, userId: string | null, amount: number | null = null) {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { transactions: true, fulfillmentOrders: { include: { holds: { where: { releasedAt: null } } } } } });
    if (order.cancelledAt) throw new UserError("Cancelled orders can't be marked as paid");
    // recording cash on top of an open card authorization would let the buyer pay twice
    if (order.totalCapturable > 0) throw new UserError("This order has an authorized card payment. Capture it instead of marking the order as paid");
    if (order.totalOutstanding <= 0) throw new UserError("This order has no outstanding balance");
    const paid = amount ?? order.totalOutstanding;
    // money is integer minor units, and no part payment may take the balance below zero
    if (!Number.isInteger(paid) || paid <= 0 || paid > order.totalOutstanding) throw new UserError(`You can record up to ${formatMoney(order.totalOutstanding, order.currencyCode)}`);
    const owedAfter = order.totalOutstanding - paid;
    const pending = order.transactions.find((t) => t.kind === "SALE" && t.status === "PENDING" && t.manualPaymentGateway);
    if (pending && owedAfter === 0) {
      await tx.orderTransaction.update({ where: { id: pending.id }, data: { status: "SUCCESS", processedAt: new Date(), amount: order.totalOutstanding } });
    } else {
      // a part payment keeps the order's own manual gateway; without a pending row there is none to keep
      await tx.orderTransaction.create({
        data: { storeId, orderId, kind: "SALE", status: "SUCCESS", amount: paid, currencyCode: order.currencyCode, gateway: pending?.gateway ?? "manual", formattedGateway: pending?.formattedGateway ?? "Manual", manualPaymentGateway: true, createdByUserId: userId },
      });
      // the pending row is what the order still owes, so it comes down by what was just received
      if (pending) await tx.orderTransaction.update({ where: { id: pending.id }, data: { amount: owedAfter } });
    }
    // payment holds release automatically once the balance is settled — never on a part payment
    if (owedAfter === 0) {
      for (const fo of order.fulfillmentOrders) {
        const paymentHolds = fo.holds.filter((h) => h.reason === "AWAITING_PAYMENT");
        if (!paymentHolds.length) continue;
        await tx.fulfillmentHold.updateMany({ where: { id: { in: paymentHolds.map((h) => h.id) } }, data: { releasedAt: new Date() } });
        const remaining = fo.holds.length - paymentHolds.length;
        if (fo.status === "ON_HOLD") await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: remaining, fulfillAt: fo.fulfillAt, now: new Date() }) } });
      }
    }
    const owedNote = owedAfter > 0 ? ` — ${formatMoney(owedAfter, order.currencyCode)} still owed` : "";
    await logOrderEvent(tx, storeId, orderId, "paid", `Order marked as paid: ${formatMoney(paid, order.currencyCode)}${owedNote}`, { userId });
    await recomputeOrder(tx, orderId);
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

/** Capture an authorized card payment (full or partial). */
export async function capturePayment(storeId: string, orderId: string, amount: number | null, userId: string | null) {
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, include: { transactions: true } });
  if (!order) throw new UserError("Order not found");
  const children = new Map<string, number>();
  for (const t of order.transactions) if (t.parentTransactionId && t.status === "SUCCESS" && (t.kind === "CAPTURE" || t.kind === "VOID")) children.set(t.parentTransactionId, (children.get(t.parentTransactionId) ?? 0) + t.amount);
  const auth = order.transactions.find((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS" && t.amount - (children.get(t.id) ?? 0) > 0);
  if (!auth?.stripePaymentIntentId) throw new UserError("There's no authorized payment to capture");
  if (auth.authorizationExpiresAt && auth.authorizationExpiresAt <= new Date()) throw new UserError("This card authorization has expired. Ask the customer to pay again.");
  if (order.cancelledAt) throw new UserError("Cancelled orders can't be captured");
  // items taken off an authorized order lower what is owed: never capture more than that
  if (order.totalOutstanding <= 0) throw new UserError("Nothing is owed on this order any more. Cancel it to release the card authorization.");
  const capturable = auth.amount - (children.get(auth.id) ?? 0);
  const max = Math.min(capturable, order.totalOutstanding);
  const toCapture = amount ?? max;
  if (toCapture <= 0 || toCapture > max) throw new UserError(`You can capture up to ${formatMoney(max, order.currencyCode)}`);
  const capturedBefore = sumCaptures(order.transactions, auth.id);
  const pi = await getStripe().paymentIntents.capture(auth.stripePaymentIntentId, { amount_to_capture: toCapture, final_capture: true }, { idempotencyKey: `capture:${auth.id}:${toCapture}` });
  const succeeded = pi.status === "succeeded";
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const siblings = await tx.orderTransaction.findMany({ where: { orderId, parentTransactionId: auth.id } });
    // the payment_intent.succeeded webhook may have recorded this capture while Stripe was answering
    if (sumCaptures(siblings, auth.id) <= capturedBefore) {
      await tx.orderTransaction.create({
        data: {
          storeId, orderId, kind: "CAPTURE", status: succeeded ? "SUCCESS" : "PENDING", amount: toCapture, currencyCode: order.currencyCode,
          gateway: "stripe", formattedGateway: auth.formattedGateway, parentTransactionId: auth.id, stripePaymentIntentId: pi.id,
          stripeChargeId: typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null), test: auth.test, createdByUserId: userId,
        },
      });
      await logOrderEvent(tx, storeId, orderId, "capture", `Captured ${formatMoney(toCapture, order.currencyCode)}`, { userId });
    }
    // final_capture releases the rest of the authorization in Stripe: record it as a VOID so it
    // no longer counts as capturable (and a later cancel does not try to void a captured intent)
    const released = auth.amount - capturedBefore - toCapture;
    if (succeeded && released > 0 && !siblings.some((t) => t.kind === "VOID" && t.status === "SUCCESS")) {
      await tx.orderTransaction.create({
        data: {
          storeId, orderId, kind: "VOID", status: "SUCCESS", amount: released, currencyCode: order.currencyCode, gateway: "stripe", formattedGateway: auth.formattedGateway,
          parentTransactionId: auth.id, stripePaymentIntentId: pi.id, test: auth.test, createdByUserId: userId, message: "Released by a partial capture",
        },
      });
    }
    await recomputeOrder(tx, orderId);
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

// ───────────────────────── fulfillment ─────────────────────────

/** Tracking links end up as hrefs for buyers and staff, so only web addresses are allowed. */
const trackingUrlSchema = z.url({ protocol: /^https?$/, error: "Tracking links must start with http:// or https://" });

export const fulfillmentInputSchema = z.object({
  fulfillmentOrderId: z.string().min(1),
  lines: z.array(z.object({ fulfillmentOrderLineItemId: z.string().min(1), quantity: z.number().int().min(0) })).min(1),
  tracking: z
    .object({ company: z.string().trim().max(100).nullish(), number: z.string().trim().max(100).nullish(), url: trackingUrlSchema.or(z.literal("")).nullish() })
    .nullish(),
  notifyCustomer: z.boolean().default(true),
});

/** Fulfill some or all remaining units of one fulfillment order (Shopify "Fulfill items"). */
export async function createFulfillment(storeId: string, orderId: string, raw: unknown, userId: string | null) {
  const input = fulfillmentInputSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { name: true, cancelledAt: true, _count: { select: { fulfillments: true } } } });
    if (order.cancelledAt) throw new UserError("Cancelled orders can't be fulfilled");
    const fo = await tx.fulfillmentOrder.findFirst({ where: { id: input.fulfillmentOrderId, orderId, storeId }, include: { lineItems: { include: { lineItem: { include: { variant: { include: { inventoryItem: true } } } } } } } });
    if (!fo) throw new UserError("Fulfillment order not found");
    const requested = input.lines.filter((l) => l.quantity > 0);
    if (!requested.length) throw new UserError("Choose at least one item to fulfill");
    if (new Set(requested.map((r) => r.fulfillmentOrderLineItemId)).size !== requested.length) throw new UserError("An item is listed more than once");
    let total = 0;
    const remainingTotal = fo.lineItems.reduce((s, l) => s + l.remainingQuantity, 0);
    for (const r of requested) {
      const foLine = fo.lineItems.find((l) => l.id === r.fulfillmentOrderLineItemId);
      if (!foLine) throw new UserError("That item isn't part of this fulfillment");
      if (r.quantity > foLine.remainingQuantity) throw new UserError(`Only ${foLine.remainingQuantity} of ${foLine.lineItem.name} left to fulfill`);
      total += r.quantity;
    }
    let status;
    try {
      status = nextFulfillmentOrderStatus(fo.status, fulfillEventFor(remainingTotal, total), { orderCancelled: Boolean(order.cancelledAt) });
    } catch (e) {
      if (e instanceof IllegalFulfillmentOrderTransitionError) throw new UserError(fo.status === "ON_HOLD" ? "Release the hold before fulfilling these items" : "These items can't be fulfilled right now");
      if (e instanceof OrderStatusInputError) throw new UserError("These quantities can't be fulfilled");
      throw e;
    }
    const pickup = fo.deliveryMethodType === "PICK_UP";
    const fulfillment = await tx.fulfillment.create({
      data: {
        storeId, orderId, fulfillmentOrderId: fo.id, locationId: fo.assignedLocationId, name: `${order.name}-F${order._count.fulfillments + 1}`,
        totalQuantity: total, notifyCustomer: input.notifyCustomer, createdByUserId: userId, displayStatus: pickup ? "READY_FOR_PICKUP" : "FULFILLED",
      },
    });
    const groupId = randomUUID();
    // The level rows this fulfillment will move, taken through lockStockRows before any of them
    // moves — the request names its lines in whatever order the browser posted them, and a transfer
    // shipping the same two SKUs out of the same location walks them sorted. Two walkers in
    // different orders is a 40P01 that reaches the staff member as "Something went wrong".
    const moves = requested.flatMap((r) => {
      const foLine = fo.lineItems.find((l) => l.id === r.fulfillmentOrderLineItemId)!;
      const inventoryItemId = foLine.lineItem.variant?.inventoryItem?.tracked ? foLine.inventoryItemId : null;
      return inventoryItemId ? [{ inventoryItemId, quantity: r.quantity }] : [];
    });
    await lockStockRows(tx, storeId, moves.map((m) => m.inventoryItemId));
    for (const r of requested) {
      const foLine = fo.lineItems.find((l) => l.id === r.fulfillmentOrderLineItemId)!;
      await tx.fulfillmentLineItem.create({ data: { storeId, fulfillmentId: fulfillment.id, lineItemId: foLine.lineItemId, quantity: r.quantity } });
      await tx.fulfillmentOrderLineItem.update({ where: { id: foLine.id }, data: { remainingQuantity: { decrement: r.quantity } } });
      await tx.lineItem.update({ where: { id: foLine.lineItemId }, data: { fulfilledQuantity: { increment: r.quantity } } });
    }
    // and the stock itself, in the order the lock took the rows in
    for (const m of [...moves].sort(byInventoryItemId)) {
      await moveInventory(tx, { storeId, inventoryItemId: m.inventoryItemId, locationId: fo.assignedLocationId, changes: { committed: -m.quantity }, reason: "ORDER_FULFILLED", referenceDocumentUri: `fulfillment:${fulfillment.id}`, userId, groupId });
    }
    if (input.tracking && (input.tracking.number || input.tracking.url)) {
      await tx.fulfillmentTrackingInfo.create({
        data: { storeId, fulfillmentId: fulfillment.id, company: input.tracking.company || null, number: input.tracking.number || null, url: input.tracking.url || carrierTrackingUrl(input.tracking.company, input.tracking.number) },
      });
    }
    await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status } });
    await logOrderEvent(tx, storeId, orderId, "fulfilled", `${total} item${total === 1 ? "" : "s"} ${pickup ? "marked ready for pickup" : "fulfilled"}${input.tracking?.number ? ` (tracking ${input.tracking.number})` : ""}`, { userId });
    await emitWebhook(tx, storeId, "FULFILLMENTS_CREATE", () => fulfillmentPayload(tx, storeId, fulfillment.id));
    await recomputeOrder(tx, orderId, { unitsFulfilled: total });
    if (input.notifyCustomer) {
      await enqueue(tx, "SEND_EMAIL", { kind: pickup ? "READY_FOR_PICKUP" : "SHIPPING_CONFIRMATION", orderId, fulfillmentId: fulfillment.id }, { storeId });
    }
    return fulfillment;
  }, TX_OPTIONS);
  done(storeId, orderId);
  return result;
}

/** Undo a fulfillment: quantities go back to the fulfillment order and stock back to committed. */
export async function cancelFulfillment(storeId: string, fulfillmentId: string, userId: string | null) {
  const found = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId }, select: { orderId: true } });
  if (!found) throw new UserError("Fulfillment not found");
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, found.orderId);
    // re-read under the lock: a concurrent request may have cancelled it a moment ago
    const f = await tx.fulfillment.findUniqueOrThrow({
      where: { id: fulfillmentId },
      include: { lineItems: true, fulfillmentOrder: { include: { lineItems: true, holds: { where: { releasedAt: null }, select: { id: true } } } }, order: { select: { cancelledAt: true } } },
    });
    if (f.status === "CANCELLED") throw new UserError("This fulfillment is already cancelled");
    if (f.order.cancelledAt) throw new UserError("Fulfillments of a cancelled order can't be cancelled");
    for (const fl of f.lineItems) {
      const li = await tx.lineItem.findUniqueOrThrow({ where: { id: fl.lineItemId }, select: { currentQuantity: true, fulfilledQuantity: true } });
      const open = await tx.fulfillmentOrderLineItem.aggregate({ where: { lineItemId: fl.lineItemId, fulfillmentOrder: { status: { notIn: ["CLOSED", "CANCELLED"] } } }, _sum: { remainingQuantity: true } });
      // units already refunded from this line would come back as unfulfilled items
      if (li.fulfilledQuantity + (open._sum.remainingQuantity ?? 0) > li.currentQuantity) throw new UserError("Some items in this fulfillment were refunded, so it can't be cancelled");
    }
    const groupId = randomUUID();
    // what will move, before anything moves, in lockStockRows' order (see createFulfillment above)
    const moves: { inventoryItemId: string; quantity: number }[] = [];
    for (const fl of f.lineItems) {
      const foLine = f.fulfillmentOrder.lineItems.find((l) => l.lineItemId === fl.lineItemId);
      if (foLine?.inventoryItemId) {
        const item = await tx.inventoryItem.findUnique({ where: { id: foLine.inventoryItemId }, select: { tracked: true } });
        if (item?.tracked) moves.push({ inventoryItemId: foLine.inventoryItemId, quantity: fl.quantity });
      }
    }
    await lockStockRows(tx, storeId, moves.map((m) => m.inventoryItemId));
    for (const fl of f.lineItems) {
      const foLine = f.fulfillmentOrder.lineItems.find((l) => l.lineItemId === fl.lineItemId);
      if (foLine) await tx.fulfillmentOrderLineItem.update({ where: { id: foLine.id }, data: { remainingQuantity: { increment: fl.quantity } } });
      await tx.lineItem.update({ where: { id: fl.lineItemId }, data: { fulfilledQuantity: { decrement: fl.quantity } } });
    }
    for (const m of [...moves].sort(byInventoryItemId)) {
      await moveInventory(tx, { storeId, inventoryItemId: m.inventoryItemId, locationId: f.locationId, changes: { committed: m.quantity }, reason: "FULFILLMENT_CANCELLED", referenceDocumentUri: `fulfillment:${f.id}`, userId, groupId });
    }
    await tx.fulfillment.update({ where: { id: f.id }, data: { status: "CANCELLED", displayStatus: "CANCELED" } });
    const otherActive = await tx.fulfillment.count({ where: { fulfillmentOrderId: f.fulfillmentOrderId, status: "SUCCESS" } });
    await tx.fulfillmentOrder.update({
      where: { id: f.fulfillmentOrderId },
      data: { status: nextFulfillmentOrderStatus(f.fulfillmentOrder.status, "CANCEL_FULFILLMENT", { hasFulfillments: otherActive > 0, activeHoldsAfter: f.fulfillmentOrder.holds.length, orderCancelled: false }) },
    });
    await logOrderEvent(tx, storeId, f.orderId, "fulfillment_cancelled", `Fulfillment ${f.name} was cancelled`, { userId });
    // after the status write above, or the receiver is told about a cancellation in a payload that
    // still reads SUCCESS — the builder runs inside this transaction and sees the row as it now is
    await emitWebhook(tx, storeId, "FULFILLMENTS_UPDATE", () => fulfillmentPayload(tx, storeId, f.id));
    await recomputeOrder(tx, f.orderId);
  }, TX_OPTIONS);
  return done(storeId, found.orderId);
}

export async function updateTracking(storeId: string, fulfillmentId: string, tracking: { company?: string | null; number?: string | null; url?: string | null }, notify: boolean, userId: string | null) {
  const f = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId } });
  if (!f) throw new UserError("Fulfillment not found");
  if (tracking.url && !trackingUrlSchema.safeParse(tracking.url).success) throw new UserError("Tracking links must start with http:// or https://");
  await db.$transaction(async (tx) => {
    await tx.fulfillmentTrackingInfo.deleteMany({ where: { fulfillmentId } });
    if (tracking.number || tracking.url) {
      await tx.fulfillmentTrackingInfo.create({ data: { storeId, fulfillmentId, company: tracking.company || null, number: tracking.number || null, url: tracking.url || carrierTrackingUrl(tracking.company, tracking.number) } });
    }
    await logOrderEvent(tx, storeId, f.orderId, "tracking_updated", `Tracking updated${tracking.number ? ` to ${tracking.number}` : ""}`, { userId });
    // the tracking rows are rewritten above, so the payload carries the numbers the merchant just
    // typed; orders/updated stays beside it, because a receiver listening only to orders must not go
    // quiet when a more specific topic exists (Appendix M)
    await emitWebhook(tx, storeId, "FULFILLMENTS_UPDATE", () => fulfillmentPayload(tx, storeId, fulfillmentId));
    await emitOrderUpdated(tx, storeId, f.orderId);
    if (notify) await enqueue(tx, "SEND_EMAIL", { kind: "SHIPPING_CONFIRMATION", orderId: f.orderId, fulfillmentId }, { storeId });
  });
  return done(storeId, f.orderId);
}

/**
 * Record delivery progress (in transit, delivered, picked up …).
 *
 * `notify` is the merchant's choice, made in the status dialog on the order page, and it is the
 * only thing it decides: the event, the display status and the timeline entry are written either
 * way, because they are the store's record of the shipment and not a message to anybody. The email
 * is armed inside the same transaction as the event that justifies it — `createFulfillment` above
 * does the same at :341 — so a queue that drains between the two can never mail about a status the
 * database does not hold.
 *
 * A double click sends one email; marking the *same* status again later sends another, because it
 * is a second piece of news (a parcel back at the depot is "in transit" twice). The two are told
 * apart by the status guard on the `Fulfillment` update, not by the email's key.
 *
 * Two of the six statuses have no notification at all (see DELIVERY_EVENT_NOTIFICATION), so
 * `notify: true` for an attempted or failed delivery records the status and sends nothing.
 */
export async function addFulfillmentEvent(storeId: string, fulfillmentId: string, status: DeliveryEventStatus, notify: boolean, userId: string | null) {
  const f = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId } });
  if (!f) throw new UserError("Fulfillment not found");
  const kind = DELIVERY_EVENT_NOTIFICATION[status];
  await db.$transaction(async (tx) => {
    const event = await tx.fulfillmentEvent.create({ data: { storeId, fulfillmentId, status }, select: { id: true } });
    // The guard is what decides whether an email is owed, so it is on the write rather than on the
    // key: a status the fulfillment is already in claims nothing, which is the double click, while a
    // genuine change claims the row and earns its mail. (A parcel that went out for delivery and
    // came back to the depot is marked "in transit" a second time, and the customer has to be told
    // a second time.) A concurrent double click races here, on the row, not on `Job.uniqueKey`:
    // Postgres re-checks the condition after the first commit, so the loser claims nothing.
    const claimed = await tx.fulfillment.updateMany({
      where: { id: fulfillmentId, storeId, displayStatus: { not: status } },
      data: { displayStatus: status, deliveredAt: status === "DELIVERED" || status === "PICKED_UP" ? new Date() : undefined },
    });
    await logOrderEvent(tx, storeId, f.orderId, "fulfillment_event", `${f.name} marked as ${status.toLowerCase().replace(/_/g, " ")}`, { userId });
    // On every recorded event, not only on a claimed one: the event row is written either way, and a
    // parcel marked "in transit" a second time is a second piece of news. After the claim above, so
    // the payload's `fulfillmentDisplayStatus` is what the fulfillment row now holds.
    await emitWebhook(tx, storeId, "FULFILLMENT_EVENTS_CREATE", () => fulfillmentEventPayload(tx, storeId, event.id));
    await emitOrderUpdated(tx, storeId, f.orderId);
    if (notify && kind && claimed.count > 0) {
      // keyed on the event row this transaction just wrote, so a redelivery of *this* send is
      // dropped while a later change of status arms a fresh one
      await enqueueEmailOnce(tx, { kind, orderId: f.orderId, fulfillmentId }, { storeId, uniqueKey: `delivery-update:${event.id}` });
    }
  });
  return done(storeId, f.orderId);
}

// ───────────────────────── fulfillment holds ─────────────────────────

/**
 * Put one shipment on hold (Shopify "Hold fulfillment").
 *
 * A hold belongs to a fulfillment order, not to the order and not to a line: a line that ships from
 * two locations has two of them, and holding the one with the wrong address on it must leave the
 * other free to go out. Nothing moves — the units stay committed exactly where they were — and the
 * only consequence is the status, which `createFulfillment` above already refuses to ship from.
 *
 * `reason` is one of the three staff reasons (MANUAL_FULFILLMENT_HOLD_REASONS); the other two
 * values of the enum are the order writer's and markAsPaid's, which releases AWAITING_PAYMENT by
 * itself. `actor` is the staff member or app (a bare user id is one, see staff/actor.ts).
 */
export async function holdFulfillmentOrder(storeId: string, fulfillmentOrderId: string, reason: ManualFulfillmentHoldReason, notes: string | null, actor: ActorInput) {
  // the action layer parses its input, so this is the guard for anything that does not
  if (!isManualHoldReason(reason)) throw new UserError("Choose a reason for the hold");
  const reasonNotes = notes?.trim().slice(0, 500) || null;
  const found = await db.fulfillmentOrder.findFirst({ where: { id: fulfillmentOrderId, storeId }, select: { orderId: true } });
  if (!found) throw new UserError("Fulfillment not found");
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, found.orderId);
    // re-read under the lock: a fulfillment or a cancellation may have closed it a moment ago
    const fo = await tx.fulfillmentOrder.findUniqueOrThrow({ where: { id: fulfillmentOrderId }, include: { order: { select: { cancelledAt: true } } } });
    if (fo.order.cancelledAt) throw new UserError("Cancelled orders can't be put on hold");
    let status;
    try {
      // several holds may stack on one shipment (the engine allows HOLD from ON_HOLD), and each is
      // released on its own: the shipment leaves ON_HOLD when the last of them goes
      status = nextFulfillmentOrderStatus(fo.status, "HOLD");
    } catch (e) {
      if (e instanceof IllegalFulfillmentOrderTransitionError) {
        throw new UserError(fo.status === "CLOSED" ? "These items have already been fulfilled, so they can't be put on hold" : "These items can't be put on hold right now");
      }
      throw e;
    }
    await tx.fulfillmentHold.create({ data: { storeId, fulfillmentOrderId: fo.id, reason, reasonNotes } });
    await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status } });
    await logOrderEvent(tx, storeId, found.orderId, "fulfillment_hold", `Fulfillment put on hold: ${fulfillmentHoldReasonLabel(reason)}${reasonNotes ? ` — ${reasonNotes}` : ""}`, { actor });
    // the order's own fulfillment status follows (ON_HOLD once every open shipment is held), and
    // with it the orders/updated a receiver hears: a fulfillment-order change has no topic of its own
    await recomputeOrder(tx, found.orderId);
  }, TX_OPTIONS);
  return done(storeId, found.orderId);
}

/**
 * Release one hold. The shipment goes back to the status it would have had without it (Appendix B.2
 * `statusAfterHoldReleased`): ON_HOLD while another hold remains, IN_PROGRESS when part of it has
 * already shipped, SCHEDULED while its fulfillAt is still ahead, OPEN otherwise.
 *
 * The payment hold is the payment's to release. `markAsPaid` clears it the moment the money is
 * recorded, so clearing it by hand would be the one way to push an unpaid order back into the fulfil
 * queue behind that path's back — and the merchant's own control for it is "Mark as paid".
 */
export async function releaseFulfillmentHold(storeId: string, holdId: string, actor: ActorInput) {
  const found = await db.fulfillmentHold.findFirst({ where: { id: holdId, storeId }, select: { fulfillmentOrder: { select: { orderId: true } } } });
  if (!found) throw new UserError("Hold not found");
  const orderId = found.fulfillmentOrder.orderId;
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    // re-read under the lock: marking the order as paid may have released this very hold meanwhile
    const hold = await tx.fulfillmentHold.findUniqueOrThrow({
      where: { id: holdId },
      include: { fulfillmentOrder: { include: { order: { select: { cancelledAt: true, totalOutstanding: true } }, holds: { where: { releasedAt: null }, select: { id: true } } } } },
    });
    const fo = hold.fulfillmentOrder;
    if (hold.releasedAt) throw new UserError("This hold has already been released");
    if (fo.order.cancelledAt) throw new UserError("This order was cancelled");
    if (hold.reason === "AWAITING_PAYMENT" && fo.order.totalOutstanding > 0) throw new UserError("This hold is released when the order is marked as paid");
    await tx.fulfillmentHold.update({ where: { id: holdId }, data: { releasedAt: new Date() } });
    // a shipment that was closed or cancelled while it was held keeps the status it has: there is
    // nothing to release it into, and RELEASE_HOLD is legal from ON_HOLD only (markAsPaid, above,
    // guards the same way)
    if (fo.status === "ON_HOLD") {
      const hasFulfillments = (await tx.fulfillment.count({ where: { fulfillmentOrderId: fo.id, status: "SUCCESS" } })) > 0;
      const activeHoldsAfter = fo.holds.filter((h) => h.id !== holdId).length;
      await tx.fulfillmentOrder.update({
        where: { id: fo.id },
        data: { status: nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter, hasFulfillments, fulfillAt: fo.fulfillAt, now: new Date() }) },
      });
    }
    await logOrderEvent(tx, storeId, orderId, "fulfillment_hold_released", `Hold released: ${fulfillmentHoldReasonLabel(hold.reason)}`, { actor });
    await recomputeOrder(tx, orderId);
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

// ───────────────────────── fulfillment routing ─────────────────────────

/**
 * Move one shipment to another of the store's locations (Shopify "Move fulfillment").
 *
 * `assignedLocationId` used to be written at order creation and never again, so a merchant who had
 * to ship from the other warehouse could only fulfil from the wrong one and correct the stock by
 * hand afterwards. This is the correction as one transaction: the units this shipment still holds
 * are un-committed where they were and committed where they are going, in the same write that moves
 * the shipment, so the two can never disagree.
 *
 * What it refuses, and why each one is a refusal rather than a warning: a **cancelled order** owns
 * no stock any more; an **unreleased hold** is the merchant's own "not from here, not yet", and the
 * hold's location is part of what they are still deciding; **CLOSED/CANCELLED/IN_PROGRESS** and
 * **any `Fulfillment` row** mean units have already been picked at the current location, so the
 * committed count here is no longer the whole story (the rule is deliberately the stricter one —
 * even a cancelled parcel counts, because those units were packed at the old shelf and the merchant
 * has restocking to think about before they re-route); **PICK_UP** is a promise to the buyer about
 * where they collect, so the delivery method has to change first, not the routing; and a target
 * that is the **same location**, **deactivated**, or **another store's** is not a destination at
 * all.
 *
 * Deliberately *not* refused: a target that does not hold enough stock. A re-route is what a
 * merchant does *because* the stock counts were wrong, so refusing on the counts would refuse
 * exactly the case the control exists for; the move can leave `available` negative at the target,
 * which is the same thing an oversold order does and reads the same way on the Inventory screen.
 *
 * Scheduling is not built: nothing writes `FulfillmentOrder.fulfillAt`, so a SCHEDULED shipment can
 * only arrive here from a future producer, and moving one is no different from moving an open one.
 */
export async function moveFulfillmentOrder(storeId: string, fulfillmentOrderId: string, locationId: string, actor: ActorInput) {
  const found = await db.fulfillmentOrder.findFirst({ where: { id: fulfillmentOrderId, storeId }, select: { orderId: true } });
  if (!found) throw new UserError("Fulfillment not found");
  const userId = actorUserId(actor);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, found.orderId);
    // re-read under the lock: a fulfillment, a hold or a cancellation may have landed a moment ago
    const fo = await tx.fulfillmentOrder.findUniqueOrThrow({
      where: { id: fulfillmentOrderId },
      include: {
        order: { select: { cancelledAt: true } },
        assignedLocation: { select: { name: true } },
        holds: { where: { releasedAt: null }, select: { id: true } },
        lineItems: { include: { inventoryItem: { select: { tracked: true } } } },
        _count: { select: { fulfillments: true } },
      },
    });
    if (fo.order.cancelledAt) throw new UserError("Cancelled orders can't be moved to another location");
    if (fo.holds.length) throw new UserError("Release the hold before moving these items to another location");
    if (fo.status === "CLOSED" || fo.status === "CANCELLED" || fo.status === "IN_PROGRESS" || fo._count.fulfillments > 0) {
      throw new UserError("Some of these items have already been fulfilled from this location, so they can't be moved");
    }
    if (fo.deliveryMethodType === "PICK_UP") throw new UserError("This is a pickup order, so it's collected at its own location. Change the delivery method instead");
    if (fo.assignedLocationId === locationId) throw new UserError("These items are already at that location");
    const target = await tx.location.findFirst({ where: { id: locationId, storeId }, select: { id: true, name: true, isActive: true } });
    if (!target) throw new UserError("Location not found");
    if (!target.isActive) throw new UserError("That location is deactivated. Activate it before moving items there");

    // what will move, before anything moves, in lockStockRows' order (see createFulfillment above).
    // An untracked item keeps no counts anywhere, so it travels with the shipment and moves nothing.
    const moves = fo.lineItems.flatMap((l) =>
      l.inventoryItemId && l.inventoryItem?.tracked && l.remainingQuantity > 0 ? [{ inventoryItemId: l.inventoryItemId, quantity: l.remainingQuantity }] : [],
    );
    await lockStockRows(tx, storeId, moves.map((m) => m.inventoryItemId));
    // one groupId for the whole move: both halves of every unit's journey are one ledger entry, so
    // the Inventory screen shows a transfer between shelves rather than a loss and an unrelated gain
    const groupId = randomUUID();
    for (const m of [...moves].sort(byInventoryItemId)) {
      await moveInventory(tx, {
        storeId, inventoryItemId: m.inventoryItemId, locationId: fo.assignedLocationId, changes: { committed: -m.quantity, available: m.quantity },
        reason: "ORDER_LINE_REMOVED", referenceDocumentUri: `order:${found.orderId}`, userId, groupId,
      });
      await moveInventory(tx, {
        storeId, inventoryItemId: m.inventoryItemId, locationId: target.id, changes: { available: -m.quantity, committed: m.quantity },
        reason: "ORDER_PLACED", referenceDocumentUri: `order:${found.orderId}`, userId, groupId,
      });
    }
    await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { assignedLocationId: target.id } });
    await logOrderEvent(tx, storeId, found.orderId, "fulfillment_relocated", `Fulfillment moved from ${fo.assignedLocation.name} to ${target.name}`, { actor });
    // A move touches no money and no fulfillment status, so `recomputeOrder` below would emit
    // nothing at all: the columns emitOrderTransition watches are all unchanged. This is the
    // note/tags case — an order a receiver holds is now shipping from somewhere else — and the
    // `once` key is what keeps this and the recompute to a single delivery. Said honestly: the
    // order payload carries parcels (`fulfillments`) and not fulfillment orders, so nothing in the
    // body names the new location; what the receiver is told is that this order changed, which is
    // its cue to re-read. Emitted after the update above so that stays true if the payload ever
    // grows the assigned location.
    await emitOrderUpdated(tx, storeId, found.orderId);
    // still recomputed, for the same reason a hold is: the derived status is this service's to
    // re-derive rather than to assume, and a future producer of SCHEDULED would prove it
    await recomputeOrder(tx, found.orderId);
  }, TX_OPTIONS);
  return done(storeId, found.orderId);
}

// ───────────────────────── refunds ─────────────────────────

export const refundInputSchema = z.object({
  lines: z
    .array(
      z.object({
        lineItemId: z.string().min(1),
        quantity: z.number().int().min(0),
        restockType: z.enum(["CANCEL", "RETURN", "NO_RESTOCK"]).default("NO_RESTOCK"),
        locationId: z.string().nullish(),
        /**
         * These units have already shipped: take them off the line's shipped stock and leave the
         * open fulfillment order alone. Without it a refund always attributes units to what has not
         * shipped yet, which on a partly shipped line would strip units the buyer is still waiting
         * for. A refund that settles a return sets it for the return's lines by itself.
         */
        fromFulfilled: z.boolean().default(false),
      }),
    )
    .default([]),
  shipping: z.union([z.object({ fullRefund: z.literal(true) }), z.object({ amount: z.number().int().min(0) })]).nullish(),
  amount: z.number().int().min(0).nullish(),
  reason: z.string().trim().max(500).nullish(),
  notifyCustomer: z.boolean().default(true),
  /** one per submission (the refund form generates it): a repeated submit returns the first refund */
  idempotencyKey: z.uuid().nullish(),
  /** the refund settles this return: its lines are shipped units, already restocked at receipt */
  returnId: z.string().nullish(),
});
export type RefundInput = z.infer<typeof refundInputSchema>;

async function loadRefundState(tx: Tx | typeof db, orderId: string) {
  return tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      lineItems: {
        include: {
          taxLines: true,
          discountAllocations: { include: { discountApplication: true } },
          fulfillmentOrderLineItems: { include: { fulfillmentOrder: true } },
          // the parcels a line already left in: where its shipped units go back when a refund
          // restocks them (a line split over two locations ships from both)
          fulfillmentLineItems: { include: { fulfillment: { select: { id: true, locationId: true, status: true, createdAt: true } } } },
          variant: { include: { inventoryItem: true } },
        },
      },
      shippingLines: { orderBy: { id: "asc" }, include: { taxLines: true, refundShippingLines: true } },
      transactions: true,
    },
  });
}

type RefundStateOrder = Awaited<ReturnType<typeof loadRefundState>>;

/**
 * The refund engine's view of an order. Exported so order editing prices removals identically.
 *
 * The parameter is the loaded order without the joins this function does not read: order editing
 * loads the same order with its own, smaller include (`orders/edit.ts`), and a join added here for
 * the restock split must not force a second query on a caller that only prices removals.
 */
export function toRefundState(order: Omit<RefundStateOrder, "lineItems"> & { lineItems: Omit<RefundStateOrder["lineItems"][number], "fulfillmentLineItems">[] }) {
  return {
    lineItems: order.lineItems.map((l) => ({
      id: l.id,
      quantity: l.quantity,
      currentQuantity: l.currentQuantity,
      refundedQuantity: l.refundedQuantity,
      discountedTotal: l.discountedTotal,
      taxLines: l.taxLines.map((t) => ({ price: t.price, ratePpm: t.ratePpm })),
      orderLevelAllocations: l.discountAllocations
        .filter((a) => a.discountApplication.discountClass === "ORDER")
        .map((a) => ({ applicationIndex: a.discountApplication.index, allocatedAmount: a.allocatedAmount, refundedAmount: a.refundedAmount })),
    })),
    shippingLines: order.shippingLines.map((s) => ({
      id: s.id,
      currentDiscountedPrice: s.currentDiscountedPrice,
      taxLines: s.taxLines.map((t) => ({ price: t.price, ratePpm: t.ratePpm })),
      alreadyRefunded: s.refundShippingLines.reduce((sum, r) => sum + r.subtotalAmount, 0),
    })),
    totalReceived: order.totalReceived,
    // refunds Stripe is still processing are already promised back: never offer that money twice
    totalRefunded: order.totalRefunded + order.transactions.filter((t) => t.kind === "REFUND" && t.status === "PENDING").reduce((sum, t) => sum + t.amount, 0),
    taxesIncluded: order.taxesIncluded,
  };
}

function toRefundRequest(input: RefundInput): RefundRequest {
  return {
    refundLineItems: input.lines.filter((l) => l.quantity > 0).map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })),
    shipping: input.shipping ? ("fullRefund" in input.shipping ? { fullRefund: true } : { amount: input.shipping.amount }) : null,
  };
}

/** Stripe errors that prove no refund was created (anything else — network, 5xx — has an unknown outcome). */
function isDefiniteStripeRejection(e: unknown) {
  const type = (e as { type?: unknown } | null)?.type;
  return type === "StripeCardError" || type === "StripeInvalidRequestError" || type === "StripePermissionError" || type === "StripeAuthenticationError";
}

/**
 * Ask Stripe for each card refund part (idempotent per refund + parent payment) and record the answer.
 * A definite rejection marks the row FAILURE; an unknown outcome leaves it PENDING for the refund.*
 * webhook (it carries refundId/parentTransactionId metadata) so money is never refunded twice.
 */
async function pushStripeRefunds(storeId: string, orderId: string, refundId: string, parts: { parentId: string; amount: number; paymentIntentId: string }[], currency: string) {
  for (const part of parts) {
    try {
      const r = await getStripe().refunds.create(
        { payment_intent: part.paymentIntentId, amount: part.amount, metadata: { refundId, orderId, parentTransactionId: part.parentId } },
        { idempotencyKey: `refund:${refundId}:${part.parentId}` },
      );
      const status = r.status === "succeeded" ? "SUCCESS" : r.status === "failed" || r.status === "canceled" ? "FAILURE" : "PENDING";
      await db.$transaction(async (tx) => {
        await lockOrder(tx, storeId, orderId);
        // the refund.* webhook may already have settled this row: only move it forward
        await tx.orderTransaction.updateMany({ where: { refundId, parentTransactionId: part.parentId, kind: "REFUND", status: "PENDING" }, data: { status, stripeRefundId: r.id, stripeChargeId: typeof r.charge === "string" ? r.charge : (r.charge?.id ?? null) } });
        await settleRefundTotal(tx, refundId);
        await recomputeOrder(tx, orderId);
      }, TX_OPTIONS);
    } catch (e) {
      const message = e instanceof Error ? e.message.slice(0, 500) : "Refund failed";
      const definite = isDefiniteStripeRejection(e);
      await db.$transaction(async (tx) => {
        await lockOrder(tx, storeId, orderId);
        if (definite) {
          await tx.orderTransaction.updateMany({ where: { refundId, parentTransactionId: part.parentId, kind: "REFUND", status: "PENDING" }, data: { status: "FAILURE", errorCode: "stripe_error", message } });
          await logOrderEvent(tx, storeId, orderId, "refund_failed", `Card refund of ${formatMoney(part.amount, currency)} failed: ${message}`, { critical: true });
        } else {
          await tx.orderTransaction.updateMany({ where: { refundId, parentTransactionId: part.parentId, kind: "REFUND", status: "PENDING" }, data: { message: "Waiting for Stripe to confirm this refund" } });
          await logOrderEvent(tx, storeId, orderId, "refund_pending", `Stripe didn't confirm a card refund of ${formatMoney(part.amount, currency)} (${message}). It will update when Stripe reports it; check the Stripe dashboard before refunding again.`, { critical: true });
        }
        await recomputeOrder(tx, orderId);
      }, TX_OPTIONS);
    }
  }
}

/** Refund.totalRefunded = what its successful REFUND transactions actually returned (idempotent). */
export async function settleRefundTotal(tx: Tx, refundId: string) {
  const ok = await tx.orderTransaction.aggregate({ where: { refundId, kind: "REFUND", status: "SUCCESS" }, _sum: { amount: true } });
  await tx.refund.update({ where: { id: refundId }, data: { totalRefunded: ok._sum.amount ?? 0 } });
}

/** Preview for the refund screen (amounts, tax and the maximum refundable). */
export async function previewRefund(storeId: string, orderId: string, raw: unknown) {
  const input = refundInputSchema.parse(raw);
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, select: { id: true } });
  if (!order) throw new UserError("Order not found");
  return suggestRefund(toRefundState(await loadRefundState(db, orderId)), toRefundRequest(input));
}

/**
 * Refund items and/or shipping (Shopify refundCreate): money goes back through the original
 * gateways (Stripe refund with an idempotency key, manual refunds recorded), stock is restocked
 * per line, order "current" totals and statuses are recomputed.
 */
export type CreateRefundOptions = {
  /**
   * Part of a larger merchant action (an order edit) whose last transaction emits the single
   * orders/updated. refunds/create is still emitted: a refund is its own event.
   */
  suppressOrderUpdated?: boolean;
  /**
   * `fulfilledQuantity` per line as the caller's plan saw it. An order edit validates its removals
   * under the order lock in an earlier transaction; if a fulfillment has shipped any of those units
   * since, they are no longer unshipped and this refund would take the money back without moving
   * any stock or touching the fulfillment order. The plan the merchant saw is the contract.
   */
  expectFulfilled?: Record<string, number>;
};

export async function createRefund(storeId: string, orderId: string, raw: unknown, userId: string | null, opts: CreateRefundOptions = {}) {
  const input = refundInputSchema.parse(raw);
  const refundId = input.idempotencyKey ?? randomUUID();

  // 1) compute and persist the refund skeleton inside a lock, deciding what each gateway owes
  const plan = await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const already = await tx.refund.findUnique({ where: { id: refundId }, select: { orderId: true } });
    if (already) {
      if (already.orderId !== orderId) throw new UserError("This refund belongs to another order");
      return { replay: true as const };
    }
    const order = await loadRefundState(tx, orderId);
    for (const [lineItemId, expected] of Object.entries(opts.expectFulfilled ?? {})) {
      const li = order.lineItems.find((l) => l.id === lineItemId);
      if (!li) throw new UserError("That item isn't on this order any more");
      // no "start again": the caller (an order edit) may have written part of itself already, and
      // it is the one that knows what saying so would cost
      if (li.fulfilledQuantity !== expected) throw new UserError(`${li.name} has been fulfilled since this was prepared.`);
    }
    const suggested = suggestRefund(toRefundState(order), toRefundRequest(input));
    if (suggested.errors.length) throw new UserError(suggested.errors[0].message);
    const restockAt = [...new Set(input.lines.filter((l) => l.quantity > 0 && l.locationId).map((l) => l.locationId!))];
    if (restockAt.length && (await tx.location.count({ where: { storeId, id: { in: restockAt } } })) !== restockAt.length) throw new UserError("Choose one of your store's locations to restock at");

    // ── returns: which units have shipped, and which of them are already back on the shelf ──
    const returns = await tx.return.findMany({ where: { storeId, orderId }, include: { lineItems: true } });
    const returnStates: ReturnState[] = returns.map((r) => ({
      status: r.status,
      lines: r.lineItems.map((l) => ({
        lineItemId: l.lineItemId,
        quantity: l.quantity,
        receivedQuantity: l.receivedQuantity,
        restockedQuantity: l.restockedQuantity,
        damagedQuantity: l.damagedQuantity,
        refundedQuantity: l.refundedQuantity,
      })),
    }));
    const settling = input.returnId ? (returns.find((r) => r.id === input.returnId) ?? null) : null;
    if (input.returnId && !settling) throw new UserError("That return isn't on this order");
    // only a return staff agreed to can take money back: a request is approved (or declined) first
    if (settling && settling.status !== "OPEN" && settling.status !== "CLOSED") {
      throw new UserError(settling.status === "DECLINED" ? "A declined return can't be refunded" : `Approve return ${settling.name} before refunding it`);
    }
    const returnLineOf = (lineItemId: string) => settling?.lineItems.find((l) => l.lineItemId === lineItemId) ?? null;
    /** units still on an open fulfillment order: neither shipped nor already taken off the order */
    const openRemainingOf = (li: (typeof order.lineItems)[number]) =>
      li.fulfillmentOrderLineItems
        .filter((f) => f.fulfillmentOrder.status !== "CLOSED" && f.fulfillmentOrder.status !== "CANCELLED")
        .reduce((sum, f) => sum + f.remainingQuantity, 0);
    const returnableLine = (li: (typeof order.lineItems)[number]) => ({
      lineItemId: li.id,
      quantity: li.quantity,
      fulfilledQuantity: li.fulfilledQuantity,
      refundedQuantity: li.refundedQuantity,
      openRemaining: openRemainingOf(li),
    });
    /** shipped units of a line that no refund has covered yet */
    const shippedLeft = (li: (typeof order.lineItems)[number]) => Math.max(0, li.fulfilledQuantity - refundedFulfilledUnits(returnableLine(li)));
    /** the parcels a line left in, oldest first — a line split over two locations ships from both */
    const shipmentsOf = (li: (typeof order.lineItems)[number]): LineShipment[] =>
      li.fulfillmentLineItems
        .filter((fl) => fl.fulfillment.status === "SUCCESS")
        .sort((a, b) => byShipmentAge(a.fulfillment, b.fulfillment))
        .map((fl) => ({ id: fl.fulfillment.id, locationId: fl.fulfillment.locationId, quantity: fl.quantity }));

    for (const line of suggested.lineItems) {
      const requested = input.lines.find((l) => l.lineItemId === line.lineItemId)!;
      const li = order.lineItems.find((l) => l.id === line.lineItemId)!;
      const onReturn = returnLineOf(li.id);
      if (onReturn && settling) {
        // the receipt already put these units back (or wrote them off); restocking again doubles the stock
        if (requested.restockType !== "NO_RESTOCK") throw new UserError(`${li.name} came back on return ${settling.name}, so this refund can't restock it again`);
        const left = Math.min(onReturn.quantity - onReturn.refundedQuantity, shippedLeft(li));
        if (line.quantity > left) throw new UserError(left > 0 ? `You can refund up to ${left} of ${li.name} on return ${settling.name}` : `${li.name} on return ${settling.name} has already been refunded`);
      }
      // a caller that claims shipped units must actually have them
      if ((onReturn || requested.fromFulfilled) && line.quantity > shippedLeft(li)) {
        throw new UserError(`Only ${shippedLeft(li)} of ${li.name} ${shippedLeft(li) === 1 ? "has" : "have"} shipped`);
      }
    }
    const amount = input.amount ?? suggested.total;
    if (amount <= 0 && suggested.lineItems.length === 0) throw new UserError("Select items or enter an amount to refund");
    if (amount > suggested.maxRefundable) throw new UserError(`You can refund up to ${formatMoney(suggested.maxRefundable, order.currencyCode)}`);

    const children = new Map<string, number>();
    for (const t of order.transactions) if (t.parentTransactionId && t.kind === "REFUND" && t.status !== "FAILURE" && t.status !== "ERROR") children.set(t.parentTransactionId, (children.get(t.parentTransactionId) ?? 0) + t.amount);
    const parents = order.transactions
      .filter((t) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS")
      .map((t) => ({ id: t.id, gateway: t.gateway, refundableAmount: t.amount - (children.get(t.id) ?? 0), processedAt: t.processedAt }));
    const distribution = distributeRefundAcrossTransactions(amount, parents);
    if (distribution.shortfall > 0 && amount > 0) throw new UserError(`Only ${formatMoney(distribution.allocated, order.currencyCode)} was paid through refundable payments`);

    await tx.refund.create({ data: { id: refundId, storeId, orderId, returnId: settling?.id ?? null, note: input.reason ?? null, notifyCustomer: input.notifyCustomer, createdByUserId: userId } });
    for (const line of suggested.lineItems) {
      const requested = input.lines.find((l) => l.lineItemId === line.lineItemId)!;
      await tx.refundLineItem.create({
        data: { storeId, refundId, lineItemId: line.lineItemId, quantity: line.quantity, restockType: requested.restockType, restocked: requested.restockType !== "NO_RESTOCK", locationId: requested.locationId ?? null, price: line.price, subtotal: line.subtotal, totalTax: line.totalTax },
      });
    }
    for (const s of suggested.shipping.lines) {
      if (s.subtotal <= 0 && s.tax <= 0) continue;
      await tx.refundShippingLine.create({ data: { storeId, refundId, shippingLineId: s.shippingLineId, subtotalAmount: s.subtotal, taxAmount: s.tax } });
      await tx.shippingLine.update({ where: { id: s.shippingLineId }, data: { currentDiscountedPrice: { decrement: s.subtotal } } });
    }
    if (amount !== suggested.total) {
      await tx.orderAdjustment.create({ data: { storeId, refundId, kind: "REFUND_DISCREPANCY", amount: amount - suggested.total, reason: input.reason ?? null } });
    }

    // line quantities, discount allocations, fulfillment orders, inventory
    const groupId = randomUUID();
    // Every level row this refund could move, taken through lockStockRows before any of them moves.
    // The movements themselves are collected and applied afterwards in that same order: the loop
    // below walks the refunded lines in the order the screen sent them, and a transfer or a
    // fulfillment touching the same SKUs walks them sorted. See src/server/modules/inventory.
    await lockStockRows(
      tx,
      storeId,
      suggested.lineItems.map((line) => {
        const li = order.lineItems.find((l) => l.id === line.lineItemId)!;
        return li.variant?.inventoryItem?.tracked ? li.variant.inventoryItemId : null;
      }),
    );
    const moves: MoveInventoryInput[] = [];
    for (const line of suggested.lineItems) {
      const requested = input.lines.find((l) => l.lineItemId === line.lineItemId)!;
      const li = order.lineItems.find((l) => l.id === line.lineItemId)!;
      await tx.lineItem.update({ where: { id: li.id }, data: { currentQuantity: { decrement: line.quantity }, refundedQuantity: { increment: line.quantity } } });
      for (const a of line.allocations) {
        const alloc = li.discountAllocations.find((x) => x.discountApplication.index === a.applicationIndex && x.discountApplication.discountClass === "ORDER");
        if (alloc) await tx.discountAllocation.update({ where: { id: alloc.id }, data: { refundedAmount: a.refundedAmount } });
      }
      const inventoryItemId = li.variant?.inventoryItem?.tracked ? li.variant.inventoryItemId : null;
      // Units the caller says have shipped (a return's, or an explicit fromFulfilled) never come off
      // the fulfillment order. Everything else is refunded out of what has not shipped yet — read
      // from the open fulfillment orders, because currentQuantity − fulfilledQuantity stops being
      // the unshipped count as soon as a refund has taken shipped units off the line.
      const unfulfilled = returnLineOf(li.id) || input.lines.find((l) => l.lineItemId === li.id)!.fromFulfilled ? 0 : Math.min(li.currentQuantity, openRemainingOf(li));
      const fromUnfulfilled = Math.min(line.quantity, unfulfilled);
      // units not yet shipped leave their fulfillment order
      let toRemove = fromUnfulfilled;
      for (const foLine of li.fulfillmentOrderLineItems) {
        if (toRemove <= 0) break;
        if (foLine.fulfillmentOrder.status === "CLOSED" || foLine.fulfillmentOrder.status === "CANCELLED") continue;
        const take = Math.min(toRemove, foLine.remainingQuantity);
        if (take <= 0) continue;
        toRemove -= take;
        await tx.fulfillmentOrderLineItem.update({ where: { id: foLine.id }, data: { remainingQuantity: { decrement: take }, totalQuantity: { decrement: take } } });
        if (inventoryItemId) {
          const restock = requested.restockType === "CANCEL" || requested.restockType === "RETURN";
          moves.push({
            storeId, inventoryItemId, locationId: foLine.fulfillmentOrder.assignedLocationId, changes: restock ? { committed: -take, available: take } : { committed: -take },
            reason: restock ? "REFUND_RESTOCK" : "ORDER_LINE_REMOVED", referenceDocumentUri: `refund:${refundId}`, userId, groupId,
          });
        }
        const left = await tx.fulfillmentOrderLineItem.aggregate({ where: { fulfillmentOrderId: foLine.fulfillmentOrderId }, _sum: { remainingQuantity: true } });
        if ((left._sum.remainingQuantity ?? 0) === 0) {
          const fos = await tx.fulfillmentOrder.findUniqueOrThrow({ where: { id: foLine.fulfillmentOrderId } });
          if (fos.status !== "CLOSED" && fos.status !== "CANCELLED") await tx.fulfillmentOrder.update({ where: { id: fos.id }, data: { status: nextFulfillmentOrderStatus(fos.status, "REMOVE_UNFULFILLED") } });
        }
      }
      // already-shipped units come back into stock only when returned
      const fromFulfilled = line.quantity - fromUnfulfilled;
      if (fromFulfilled > 0 && requested.restockType === "RETURN") {
        // a return that has already been received put its units back at receipt: this is the guard
        // that stops a stale refund tab (or a direct action call) restocking them a second time
        const restockable = restockableFulfilledUnits(returnableLine(li), returnStates);
        if (fromFulfilled > restockable) {
          throw new UserError(
            restockable > 0
              ? `Only ${restockable} of ${li.name} can be restocked; the rest has already come back on a return or been refunded`
              : `${li.name} came back on a return and is already in stock. Refund it without restocking.`,
          );
        }
      }
      if (fromFulfilled > 0 && inventoryItemId && requested.restockType === "RETURN") {
        // Where shipped units go back. A location the merchant picked wins — they are holding the
        // box, and the `restockAt` check at the top of this transaction already proved it is one of
        // this store's. Otherwise each parcel's units go back to the shelf that parcel shipped
        // from, oldest parcel first, passing over the shipped units earlier refunds already took:
        // the same walk the order page's Fulfillments card strikes units off with, so the screen
        // and the ledger name the same parcel. Before this, every unit of a split line landed at
        // its first fulfillment order's location — stock on a shelf it never came back to, with
        // nothing on any screen saying so.
        const shipments = shipmentsOf(li);
        const back = requested.locationId
          ? [{ locationId: requested.locationId, quantity: fromFulfilled }]
          : takeFromShipments(shipments, fromFulfilled, refundedFulfilledUnits(returnableLine(li))).map((s) => ({ locationId: s.locationId, quantity: s.quantity }));
        // Belt and braces, and reachable by no caller today: a restock must never lose units. It
        // would take a line whose SUCCESS parcels carry fewer units than `fulfilledQuantity` says
        // shipped, and the two are written in one transaction at both ends (createFulfillment
        // increments as it writes the parcel, cancelFulfillment decrements as it cancels one and
        // refuses outright once refunded units are involved), while `fromFulfilled` is already
        // capped at `restockableFulfilledUnits` above — which is never more than the parcels have
        // left. Kept rather than asserted because the cost is one comparison and the alternative is
        // stock silently vanishing; a reader should not go hunting for the case that reaches it.
        const placed = back.reduce((sum, b) => sum + b.quantity, 0);
        const fallback = shipments[0]?.locationId ?? li.fulfillmentOrderLineItems[0]?.fulfillmentOrder.assignedLocationId;
        if (placed < fromFulfilled && fallback) back.push({ locationId: fallback, quantity: fromFulfilled - placed });
        // one movement per location (two parcels from one shelf are one restock), sorted by
        // location id: the same order lockStockRows holds this item's rows in
        for (const { locationId, quantity } of shipmentLocations(back).sort((a, b) => (a.locationId < b.locationId ? -1 : a.locationId > b.locationId ? 1 : 0))) {
          moves.push({ storeId, inventoryItemId, locationId, changes: { available: quantity }, reason: "REFUND_RESTOCK", referenceDocumentUri: `refund:${refundId}`, userId, groupId });
        }
      }
    }
    // the stock, in the order the lock took the rows in
    for (const m of [...moves].sort(byInventoryItemId)) await moveInventory(tx, m);

    // current totals
    const lineSubtotal = suggested.lineItems.reduce((s, l) => s + l.subtotal, 0);
    const lineTax = suggested.lineItems.reduce((s, l) => s + l.totalTax, 0);
    const orderLevel = suggested.lineItems.reduce((s, l) => s + l.orderLevelDiscount, 0);
    const productLevel = suggested.lineItems.reduce((s, l) => {
      const li = order.lineItems.find((x) => x.id === l.lineItemId)!;
      return s + (li.originalUnitPrice * l.quantity - l.discountedSubtotal);
    }, 0);
    await tx.order.update({
      where: { id: orderId },
      data: {
        // cancelling already zeroed the current totals of a cancelled order
        ...(order.cancelledAt
          ? {}
          : {
              currentSubtotalPrice: { decrement: lineSubtotal },
              currentTotalTax: { decrement: lineTax + suggested.shipping.tax },
              currentShippingPrice: { decrement: suggested.shipping.subtotal },
              currentTotalDiscounts: { decrement: orderLevel + productLevel },
              currentTotalPrice: { decrement: lineSubtotal + suggested.shipping.subtotal + (order.taxesIncluded ? 0 : lineTax + suggested.shipping.tax) },
            }),
        totalRefundedShipping: { increment: suggested.shipping.subtotal },
      },
    });

    // manual payments refund immediately; stripe refunds are created after commit
    const stripeParts: { parentId: string; amount: number; paymentIntentId: string }[] = [];
    for (const part of distribution.transactions) {
      const parent = order.transactions.find((t) => t.id === part.parentTransactionId)!;
      if (parent.gateway === "stripe" && parent.stripePaymentIntentId) {
        stripeParts.push({ parentId: parent.id, amount: part.amount, paymentIntentId: parent.stripePaymentIntentId });
        await tx.orderTransaction.create({
          data: { storeId, orderId, kind: "REFUND", status: "PENDING", amount: part.amount, currencyCode: order.currencyCode, gateway: "stripe", formattedGateway: parent.formattedGateway, parentTransactionId: parent.id, refundId, stripePaymentIntentId: parent.stripePaymentIntentId, test: parent.test, createdByUserId: userId },
        });
      } else {
        // gift card money goes straight back onto the card it came from
        const toGiftCard = parent.gateway === "gift_card" && parent.giftCardId ? parent.giftCardId : null;
        await tx.orderTransaction.create({
          data: {
            storeId, orderId, kind: "REFUND", status: "SUCCESS", amount: part.amount, currencyCode: order.currencyCode, gateway: parent.gateway, formattedGateway: parent.formattedGateway,
            manualPaymentGateway: parent.manualPaymentGateway, parentTransactionId: parent.id, refundId, createdByUserId: userId, giftCardId: parent.giftCardId, accountNumber: parent.accountNumber,
          },
        });
        if (toGiftCard) await creditGiftCard(tx, storeId, toGiftCard, part.amount, { orderId, refundId, note: `Refund on order ${order.name}` });
      }
    }
    const units = suggested.lineItems.reduce((s, l) => s + l.quantity, 0);
    const restocked = suggested.lineItems.some((l) => input.lines.find((r) => r.lineItemId === l.lineItemId)?.restockType !== "NO_RESTOCK");
    const on = settling ? ` on return ${settling.name}` : "";
    const message =
      amount > 0
        ? `Refunded ${formatMoney(amount, order.currencyCode)}${on}${input.reason ? `: ${input.reason}` : ""}`
        : `${units} item${units === 1 ? " was" : "s were"} removed from the order${restocked ? " and restocked" : ""}${on}${input.reason ? `: ${input.reason}` : ""}`;
    if (settling) {
      for (const line of suggested.lineItems) {
        const onReturn = returnLineOf(line.lineItemId);
        if (onReturn) await tx.returnLineItem.update({ where: { id: onReturn.id }, data: { refundedQuantity: { increment: line.quantity } } });
      }
      await tx.return.update({ where: { id: settling.id }, data: { updatedAt: new Date() } });
    }
    await logOrderEvent(tx, storeId, orderId, "refunded", message, { userId });
    await tx.refund.update({ where: { id: refundId }, data: { totalRefunded: amount - stripeParts.reduce((s, p) => s + p.amount, 0), processedAt: new Date() } });
    // a card refund Stripe hasn't answered for yet is reported with that state rather than withheld
    await emitWebhook(tx, storeId, "REFUNDS_CREATE", () => refundPayload(tx, storeId, refundId));
    if (settling) await emitWebhook(tx, storeId, "RETURNS_UPDATE", () => returnPayload(tx, storeId, settling.id));
    await recomputeOrder(tx, orderId, { suppressOrderUpdated: opts.suppressOrderUpdated });
    return { replay: false as const, stripeParts, currency: order.currencyCode, amount };
  }, TX_OPTIONS);
  if (plan.replay) {
    // a repeated submission: finish any card refund whose Stripe call never got an answer (same keys)
    const unanswered = await db.orderTransaction.findMany({ where: { refundId, kind: "REFUND", status: "PENDING", stripeRefundId: null, stripePaymentIntentId: { not: null } }, select: { parentTransactionId: true, amount: true, stripePaymentIntentId: true, currencyCode: true } });
    await pushStripeRefunds(storeId, orderId, refundId, unanswered.filter((t) => t.parentTransactionId).map((t) => ({ parentId: t.parentTransactionId!, amount: t.amount, paymentIntentId: t.stripePaymentIntentId! })), unanswered[0]?.currencyCode ?? "USD");
    return { refundId };
  }

  // 2) talk to Stripe outside the DB transaction; each call is idempotent per refund+parent
  await pushStripeRefunds(storeId, orderId, refundId, plan.stripeParts, plan.currency);
  // no "refund of $0.00" email when no money moves (items taken off an unpaid order)
  if (input.notifyCustomer && plan.amount > 0) await enqueue(db, "SEND_EMAIL", { kind: "ORDER_REFUND", orderId, refundId }, { storeId });
  done(storeId, orderId);
  return { refundId };
}

// ───────────────────────── cancel ─────────────────────────

const CANCEL_REASON_TEXT: Record<"CUSTOMER" | "DECLINED" | "FRAUD" | "INVENTORY" | "OTHER" | "STAFF", string> = {
  CUSTOMER: "customer changed or cancelled the order",
  DECLINED: "payment declined",
  FRAUD: "fraudulent order",
  INVENTORY: "items unavailable",
  STAFF: "staff error",
  OTHER: "other reason",
};

export const cancelInputSchema = z.object({
  reason: z.enum(["CUSTOMER", "DECLINED", "FRAUD", "INVENTORY", "OTHER", "STAFF"]).default("CUSTOMER"),
  refund: z.boolean().default(true),
  restock: z.boolean().default(true),
  notifyCustomer: z.boolean().default(true),
  staffNote: z.string().trim().max(500).nullish(),
});

/** Cancel an order: refund what was paid (optional), void/fail pending payments, release stock. */
export async function cancelOrder(storeId: string, orderId: string, raw: unknown, userId: string | null) {
  const input = cancelInputSchema.parse(raw);
  const order = await db.order.findFirst({
    where: { id: orderId, storeId },
    include: { lineItems: true, transactions: true, shippingLines: { orderBy: { id: "asc" } }, returns: { where: { status: { in: ["REQUESTED", "OPEN"] } }, select: { name: true } } },
  });
  if (!order) throw new UserError("Order not found");
  if (order.cancelledAt) throw new UserError("This order is already cancelled");
  if (order.lineItems.some((l) => l.fulfilledQuantity > 0 && l.currentQuantity > 0)) throw new UserError("Cancel or refund the fulfilled items first; fulfilled orders can't be cancelled");
  // A live return expects items to come back and would restock them against a cancelled order, with
  // nothing tying the two together. Closing or declining it first is the merchant's decision, not ours.
  if (order.returns.length) throw new UserError(`Close or decline return ${order.returns[0].name} before cancelling this order`);

  // refund paid money for every remaining unit (+ shipping), restocking as requested
  if (input.refund && order.totalReceived - order.totalRefunded > 0) {
    await createRefund(storeId, orderId, {
      lines: order.lineItems.filter((l) => l.currentQuantity > 0).map((l) => ({ lineItemId: l.id, quantity: l.currentQuantity, restockType: input.restock ? "CANCEL" : "NO_RESTOCK" })),
      shipping: order.shippingLines.some((s) => s.currentDiscountedPrice > 0) ? { fullRefund: true } : null,
      reason: "Order cancelled",
      notifyCustomer: false,
    }, userId);
  }

  // void an open card authorization before committing the cancellation
  const fresh = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { transactions: true } });
  const children = new Map<string, number>();
  for (const t of fresh.transactions) if (t.parentTransactionId && t.status === "SUCCESS" && (t.kind === "CAPTURE" || t.kind === "VOID")) children.set(t.parentTransactionId, (children.get(t.parentTransactionId) ?? 0) + t.amount);
  const openAuth = fresh.transactions.find((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS" && t.amount - (children.get(t.id) ?? 0) > 0);
  if (openAuth?.stripePaymentIntentId) {
    await getStripe().paymentIntents.cancel(openAuth.stripePaymentIntentId, { cancellation_reason: "requested_by_customer" }, { idempotencyKey: `void:${openAuth.id}` });
  }

  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    // a concurrent cancel may have won while this request was refunding or voiding
    const locked = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { cancelledAt: true, lineItems: { select: { fulfilledQuantity: true, currentQuantity: true } }, returns: { where: { status: { in: ["REQUESTED", "OPEN"] } }, select: { name: true } } },
    });
    if (locked.cancelledAt) throw new UserError("This order is already cancelled");
    if (locked.lineItems.some((l) => l.fulfilledQuantity > 0 && l.currentQuantity > 0)) throw new UserError("Cancel or refund the fulfilled items first; fulfilled orders can't be cancelled");
    if (locked.returns.length) throw new UserError(`Close or decline return ${locked.returns[0].name} before cancelling this order`);
    const alreadyVoided = openAuth ? await tx.orderTransaction.findFirst({ where: { parentTransactionId: openAuth.id, kind: "VOID", status: "SUCCESS" }, select: { id: true } }) : null;
    if (openAuth && !alreadyVoided) {
      await tx.orderTransaction.create({ data: { storeId, orderId, kind: "VOID", status: "SUCCESS", amount: openAuth.amount - (children.get(openAuth.id) ?? 0), currencyCode: fresh.currencyCode, gateway: openAuth.gateway, formattedGateway: openAuth.formattedGateway, parentTransactionId: openAuth.id, stripePaymentIntentId: openAuth.stripePaymentIntentId, test: openAuth.test, createdByUserId: userId } });
    }
    await tx.orderTransaction.updateMany({ where: { orderId, kind: "SALE", status: "PENDING" }, data: { status: "FAILURE", message: "Order cancelled" } });

    // release whatever is still committed on open fulfillment orders
    const fos = await tx.fulfillmentOrder.findMany({ where: { orderId, status: { notIn: ["CLOSED", "CANCELLED"] } }, include: { lineItems: true } });
    const groupId = randomUUID();
    // what will move, before anything moves, in lockStockRows' order (see createFulfillment above)
    const moves: MoveInventoryInput[] = [];
    for (const fo of fos) {
      for (const l of fo.lineItems) {
        if (l.remainingQuantity <= 0 || !l.inventoryItemId) continue;
        const item = await tx.inventoryItem.findUnique({ where: { id: l.inventoryItemId }, select: { tracked: true } });
        if (item?.tracked) {
          moves.push({
            storeId, inventoryItemId: l.inventoryItemId, locationId: fo.assignedLocationId, changes: input.restock ? { committed: -l.remainingQuantity, available: l.remainingQuantity } : { committed: -l.remainingQuantity },
            reason: input.restock ? "ORDER_CANCELLED" : "ORDER_LINE_REMOVED", referenceDocumentUri: `order:${orderId}`, userId, groupId,
          });
        }
      }
    }
    await lockStockRows(tx, storeId, moves.map((m) => m.inventoryItemId));
    for (const m of [...moves].sort(byInventoryItemId)) await moveInventory(tx, m);
    for (const fo of fos) {
      for (const l of fo.lineItems) {
        // the same predicate the movement pass used, so this zeroes exactly the lines it zeroed before
        if (l.remainingQuantity <= 0 || !l.inventoryItemId) continue;
        await tx.fulfillmentOrderLineItem.update({ where: { id: l.id }, data: { remainingQuantity: 0 } });
      }
      await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: nextFulfillmentOrderStatus(fo.status, "CANCEL_ORDER") } });
    }
    // a cancelled order no longer contains any items, so it owes nothing
    await tx.lineItem.updateMany({ where: { orderId }, data: { currentQuantity: 0 } });
    await tx.order.update({
      where: { id: orderId },
      data: {
        cancelledAt: new Date(),
        cancelReason: input.reason,
        cancellationStaffNote: input.staffNote ?? null,
        currentSubtotalPrice: 0,
        currentTotalDiscounts: 0,
        currentShippingPrice: 0,
        currentTotalTax: 0,
        currentTotalPrice: 0,
      },
    });
    await logOrderEvent(tx, storeId, orderId, "cancelled", `Order was cancelled: ${CANCEL_REASON_TEXT[input.reason]}${input.restock ? ". Items were restocked" : ""}`, { userId });
    await recomputeOrder(tx, orderId, { suppressWebhooks: true });
    await emitWebhook(tx, storeId, "ORDERS_CANCELLED", () => orderPayload(tx, storeId, orderId));
    if (input.notifyCustomer) await enqueue(tx, "SEND_EMAIL", { kind: "ORDER_CANCELLED", orderId }, { storeId });
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

// ───────────────────────── notes, tags, archive, timeline ─────────────────────────

export async function updateOrderNote(storeId: string, orderId: string, note: string, actor: ActorInput) {
  const queued = await db.$transaction(async (tx) => {
    const res = await tx.order.updateMany({ where: { id: orderId, storeId }, data: { note: note.trim().slice(0, 5000) || null } });
    if (!res.count) throw new UserError("Order not found");
    await logOrderEvent(tx, storeId, orderId, "note", "Order note updated", { actor });
    return emitOrderUpdated(tx, storeId, orderId);
  });
  kickWebhooks(queued);
}

export async function updateOrderTags(storeId: string, orderId: string, list: string[], actor: ActorInput = null) {
  const seen = new Set<string>();
  const clean = list.map((t) => t.trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 250);
  const queued = await db.$transaction(async (tx) => {
    const res = await tx.order.updateMany({ where: { id: orderId, storeId }, data: { tags: clean } });
    if (!res.count) throw new UserError("Order not found");
    await logOrderEvent(tx, storeId, orderId, "tags", clean.length ? `Tags updated: ${clean.join(", ")}` : "Tags removed", { actor });
    return emitOrderUpdated(tx, storeId, orderId);
  });
  kickWebhooks(queued);
}

/** Archive or unarchive orders of this store; returns how many changed. */
export async function setOrdersArchived(storeId: string, ids: string[], archived: boolean, userId: string | null = null) {
  const result = await db.$transaction(async (tx) => {
    const targets = await tx.order.findMany({ where: { storeId, id: { in: ids }, archivedAt: archived ? null : { not: null } }, select: { id: true } });
    if (!targets.length) return { count: 0, queued: 0 };
    await tx.order.updateMany({ where: { id: { in: targets.map((o) => o.id) } }, data: { archivedAt: archived ? new Date() : null } });
    let queued = 0;
    for (const o of targets) {
      await logOrderEvent(tx, storeId, o.id, archived ? "archived" : "unarchived", archived ? "Order was archived" : "Order was unarchived", { userId });
      queued += await emitOrderUpdated(tx, storeId, o.id);
    }
    return { count: targets.length, queued };
  });
  kickWebhooks(result.queued);
  return result.count;
}

export async function addTimelineComment(storeId: string, orderId: string, message: string, userId: string) {
  const text = message.trim().slice(0, 2000);
  if (!text) throw new UserError("Write a comment first");
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, select: { id: true } });
  if (!order) throw new UserError("Order not found");
  await db.event.create({ data: { storeId, subjectType: "ORDER", subjectId: orderId, type: "COMMENT", action: "comment", message: text, userId, attributeToUser: true } });
}
