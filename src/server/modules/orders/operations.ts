import "server-only";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { formatMoney } from "@/lib/money";
import { moveInventory } from "@/server/modules/inventory";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { getStripe } from "@/server/payments/stripe";
import { logOrderEvent } from "./core";
import {
  IllegalFulfillmentOrderTransitionError,
  financialAggregates,
  fulfillEventFor,
  fulfillmentStatus as deriveFulfillmentStatus,
  nextFulfillmentOrderStatus,
  orderShouldClose,
} from "@/lib/commerce/order-status";
import { distributeRefundAcrossTransactions, suggestRefund, type RefundRequest } from "@/lib/commerce/refunds";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/** Lock the order row for the rest of the transaction (serializes concurrent operations). */
async function lockOrder(tx: Tx, storeId: string, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Order" WHERE "id" = ${orderId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) throw new UserError("Order not found");
}

/** Re-derive payment/fulfillment status, money aggregates and closing from source rows. */
export async function recomputeOrder(tx: Tx, orderId: string) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { transactions: true, fulfillmentOrders: { include: { lineItems: true } }, lineItems: true },
  });
  const fin = financialAggregates(
    order.transactions.map((t) => ({ id: t.id, kind: t.kind, status: t.status, amount: t.amount, parentTransactionId: t.parentTransactionId, authorizationExpiresAt: t.authorizationExpiresAt })),
    { totalPrice: order.totalPrice, currentTotalPrice: order.currentTotalPrice, cancelled: Boolean(order.cancelledAt) },
  );
  const ful = deriveFulfillmentStatus(
    order.fulfillmentOrders.map((fo) => ({ status: fo.status, lineItems: fo.lineItems.map((l) => ({ remainingQuantity: l.remainingQuantity })) })),
    order.lineItems.map((l) => ({ fulfilledQuantity: l.fulfilledQuantity })),
  );
  const close = orderShouldClose({ fulfillmentStatus: ful, totalOutstanding: fin.totalOutstanding, lineItems: order.lineItems.map((l) => ({ currentQuantity: l.currentQuantity })), cancelled: Boolean(order.cancelledAt) });
  return tx.order.update({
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
}

function done(storeId: string, orderId: string) {
  invalidate(tags.products(storeId));
  kickJobs();
  return orderId;
}

// ───────────────────────── payments ─────────────────────────

/** Record payment for an order with a pending manual payment (or any outstanding balance). */
export async function markAsPaid(storeId: string, orderId: string, userId: string | null) {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { transactions: true, fulfillmentOrders: { include: { holds: { where: { releasedAt: null } } } } } });
    if (order.cancelledAt) throw new UserError("Cancelled orders can't be marked as paid");
    if (order.totalOutstanding <= 0) throw new UserError("This order has no outstanding balance");
    const pending = order.transactions.find((t) => t.kind === "SALE" && t.status === "PENDING" && t.manualPaymentGateway);
    if (pending) {
      await tx.orderTransaction.update({ where: { id: pending.id }, data: { status: "SUCCESS", processedAt: new Date(), amount: order.totalOutstanding } });
    } else {
      await tx.orderTransaction.create({
        data: { storeId, orderId, kind: "SALE", status: "SUCCESS", amount: order.totalOutstanding, currencyCode: order.currencyCode, gateway: "manual", formattedGateway: "Manual", manualPaymentGateway: true, createdByUserId: userId },
      });
    }
    // payment holds release automatically once paid
    for (const fo of order.fulfillmentOrders) {
      const paymentHolds = fo.holds.filter((h) => h.reason === "AWAITING_PAYMENT");
      if (!paymentHolds.length) continue;
      await tx.fulfillmentHold.updateMany({ where: { id: { in: paymentHolds.map((h) => h.id) } }, data: { releasedAt: new Date() } });
      const remaining = fo.holds.length - paymentHolds.length;
      if (fo.status === "ON_HOLD") await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: nextFulfillmentOrderStatus("ON_HOLD", "RELEASE_HOLD", { activeHoldsAfter: remaining, fulfillAt: fo.fulfillAt, now: new Date() }) } });
    }
    await logOrderEvent(tx, storeId, orderId, "paid", `Order marked as paid: ${formatMoney(order.totalOutstanding, order.currencyCode)}`, { userId });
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
  const capturable = auth.amount - (children.get(auth.id) ?? 0);
  const toCapture = amount ?? capturable;
  if (toCapture <= 0 || toCapture > capturable) throw new UserError(`You can capture up to ${formatMoney(capturable, order.currencyCode)}`);
  const pi = await getStripe().paymentIntents.capture(auth.stripePaymentIntentId, { amount_to_capture: toCapture, final_capture: true }, { idempotencyKey: `capture:${auth.id}:${toCapture}` });
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    await tx.orderTransaction.create({
      data: {
        storeId, orderId, kind: "CAPTURE", status: pi.status === "succeeded" ? "SUCCESS" : "PENDING", amount: toCapture, currencyCode: order.currencyCode,
        gateway: "stripe", formattedGateway: auth.formattedGateway, parentTransactionId: auth.id, stripePaymentIntentId: pi.id,
        stripeChargeId: typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null), test: auth.test, createdByUserId: userId,
      },
    });
    await logOrderEvent(tx, storeId, orderId, "capture", `Captured ${formatMoney(toCapture, order.currencyCode)}`, { userId });
    await recomputeOrder(tx, orderId);
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

// ───────────────────────── fulfillment ─────────────────────────

export const fulfillmentInputSchema = z.object({
  fulfillmentOrderId: z.string().min(1),
  lines: z.array(z.object({ fulfillmentOrderLineItemId: z.string().min(1), quantity: z.number().int().min(0) })).min(1),
  tracking: z
    .object({ company: z.string().trim().max(100).nullish(), number: z.string().trim().max(100).nullish(), url: z.url().or(z.literal("")).nullish() })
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
      status = nextFulfillmentOrderStatus(fo.status, fulfillEventFor(remainingTotal, total));
    } catch (e) {
      if (e instanceof IllegalFulfillmentOrderTransitionError) throw new UserError(fo.status === "ON_HOLD" ? "Release the hold before fulfilling these items" : "These items can't be fulfilled right now");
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
    for (const r of requested) {
      const foLine = fo.lineItems.find((l) => l.id === r.fulfillmentOrderLineItemId)!;
      await tx.fulfillmentLineItem.create({ data: { storeId, fulfillmentId: fulfillment.id, lineItemId: foLine.lineItemId, quantity: r.quantity } });
      await tx.fulfillmentOrderLineItem.update({ where: { id: foLine.id }, data: { remainingQuantity: { decrement: r.quantity } } });
      await tx.lineItem.update({ where: { id: foLine.lineItemId }, data: { fulfilledQuantity: { increment: r.quantity } } });
      const item = foLine.lineItem.variant?.inventoryItem;
      if (item?.tracked && foLine.inventoryItemId) {
        await moveInventory(tx, { storeId, inventoryItemId: foLine.inventoryItemId, locationId: fo.assignedLocationId, changes: { committed: -r.quantity }, reason: "ORDER_FULFILLED", referenceDocumentUri: `fulfillment:${fulfillment.id}`, userId, groupId });
      }
    }
    if (input.tracking && (input.tracking.number || input.tracking.url)) {
      await tx.fulfillmentTrackingInfo.create({ data: { storeId, fulfillmentId: fulfillment.id, company: input.tracking.company || null, number: input.tracking.number || null, url: input.tracking.url || null } });
    }
    await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status } });
    await logOrderEvent(tx, storeId, orderId, "fulfilled", `${total} item${total === 1 ? "" : "s"} ${pickup ? "marked ready for pickup" : "fulfilled"}${input.tracking?.number ? ` (tracking ${input.tracking.number})` : ""}`, { userId });
    await recomputeOrder(tx, orderId);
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
  const f = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId }, include: { lineItems: true, fulfillmentOrder: { include: { lineItems: true } } } });
  if (!f) throw new UserError("Fulfillment not found");
  if (f.status === "CANCELLED") throw new UserError("This fulfillment is already cancelled");
  await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, f.orderId);
    const groupId = randomUUID();
    for (const fl of f.lineItems) {
      const foLine = f.fulfillmentOrder.lineItems.find((l) => l.lineItemId === fl.lineItemId);
      if (foLine) await tx.fulfillmentOrderLineItem.update({ where: { id: foLine.id }, data: { remainingQuantity: { increment: fl.quantity } } });
      await tx.lineItem.update({ where: { id: fl.lineItemId }, data: { fulfilledQuantity: { decrement: fl.quantity } } });
      if (foLine?.inventoryItemId) {
        const item = await tx.inventoryItem.findUnique({ where: { id: foLine.inventoryItemId }, select: { tracked: true } });
        if (item?.tracked) await moveInventory(tx, { storeId, inventoryItemId: foLine.inventoryItemId, locationId: f.locationId, changes: { committed: fl.quantity }, reason: "FULFILLMENT_CANCELLED", referenceDocumentUri: `fulfillment:${f.id}`, userId, groupId });
      }
    }
    await tx.fulfillment.update({ where: { id: f.id }, data: { status: "CANCELLED", displayStatus: "CANCELED" } });
    const otherActive = await tx.fulfillment.count({ where: { fulfillmentOrderId: f.fulfillmentOrderId, status: "SUCCESS" } });
    await tx.fulfillmentOrder.update({ where: { id: f.fulfillmentOrderId }, data: { status: nextFulfillmentOrderStatus(f.fulfillmentOrder.status, "CANCEL_FULFILLMENT", { hasFulfillments: otherActive > 0 }) } });
    await logOrderEvent(tx, storeId, f.orderId, "fulfillment_cancelled", `Fulfillment ${f.name} was cancelled`, { userId });
    await recomputeOrder(tx, f.orderId);
  }, TX_OPTIONS);
  return done(storeId, f.orderId);
}

export async function updateTracking(storeId: string, fulfillmentId: string, tracking: { company?: string | null; number?: string | null; url?: string | null }, notify: boolean, userId: string | null) {
  const f = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId } });
  if (!f) throw new UserError("Fulfillment not found");
  await db.$transaction(async (tx) => {
    await tx.fulfillmentTrackingInfo.deleteMany({ where: { fulfillmentId } });
    if (tracking.number || tracking.url) await tx.fulfillmentTrackingInfo.create({ data: { storeId, fulfillmentId, company: tracking.company || null, number: tracking.number || null, url: tracking.url || null } });
    await logOrderEvent(tx, storeId, f.orderId, "tracking_updated", `Tracking updated${tracking.number ? ` to ${tracking.number}` : ""}`, { userId });
    if (notify) await enqueue(tx, "SEND_EMAIL", { kind: "SHIPPING_CONFIRMATION", orderId: f.orderId, fulfillmentId }, { storeId });
  });
  return done(storeId, f.orderId);
}

/** Record delivery progress (in transit, delivered, picked up …). */
export async function addFulfillmentEvent(storeId: string, fulfillmentId: string, status: "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "PICKED_UP" | "ATTEMPTED_DELIVERY" | "FAILURE", userId: string | null) {
  const f = await db.fulfillment.findFirst({ where: { id: fulfillmentId, storeId } });
  if (!f) throw new UserError("Fulfillment not found");
  await db.$transaction(async (tx) => {
    await tx.fulfillmentEvent.create({ data: { storeId, fulfillmentId, status } });
    await tx.fulfillment.update({ where: { id: fulfillmentId }, data: { displayStatus: status, deliveredAt: status === "DELIVERED" || status === "PICKED_UP" ? new Date() : undefined } });
    await logOrderEvent(tx, storeId, f.orderId, "fulfillment_event", `${f.name} marked as ${status.toLowerCase().replace(/_/g, " ")}`, { userId });
  });
  return done(storeId, f.orderId);
}

// ───────────────────────── refunds ─────────────────────────

export const refundInputSchema = z.object({
  lines: z.array(z.object({ lineItemId: z.string().min(1), quantity: z.number().int().min(0), restockType: z.enum(["CANCEL", "RETURN", "NO_RESTOCK"]).default("NO_RESTOCK"), locationId: z.string().nullish() })).default([]),
  shipping: z.union([z.object({ fullRefund: z.literal(true) }), z.object({ amount: z.number().int().min(0) })]).nullish(),
  amount: z.number().int().min(1).nullish(),
  reason: z.string().trim().max(500).nullish(),
  notifyCustomer: z.boolean().default(true),
});
export type RefundInput = z.infer<typeof refundInputSchema>;

async function loadRefundState(tx: Tx | typeof db, orderId: string) {
  return tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      lineItems: { include: { taxLines: true, discountAllocations: { include: { discountApplication: true } }, fulfillmentOrderLineItems: { include: { fulfillmentOrder: true } }, variant: { include: { inventoryItem: true } } } },
      shippingLines: { include: { taxLines: true, refundShippingLines: true } },
      transactions: true,
    },
  });
}

function toRefundState(order: Awaited<ReturnType<typeof loadRefundState>>) {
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
    totalRefunded: order.totalRefunded,
    taxesIncluded: order.taxesIncluded,
  };
}

function toRefundRequest(input: RefundInput): RefundRequest {
  return {
    refundLineItems: input.lines.filter((l) => l.quantity > 0).map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })),
    shipping: input.shipping ? ("fullRefund" in input.shipping ? { fullRefund: true } : { amount: input.shipping.amount }) : null,
  };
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
export async function createRefund(storeId: string, orderId: string, raw: unknown, userId: string | null) {
  const input = refundInputSchema.parse(raw);
  const refundId = randomUUID();

  // 1) compute and persist the refund skeleton inside a lock, deciding what each gateway owes
  const plan = await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await loadRefundState(tx, orderId);
    const suggested = suggestRefund(toRefundState(order), toRefundRequest(input));
    if (suggested.errors.length) throw new UserError(suggested.errors[0].message);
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

    await tx.refund.create({ data: { id: refundId, storeId, orderId, note: input.reason ?? null, notifyCustomer: input.notifyCustomer, createdByUserId: userId } });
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
    for (const line of suggested.lineItems) {
      const requested = input.lines.find((l) => l.lineItemId === line.lineItemId)!;
      const li = order.lineItems.find((l) => l.id === line.lineItemId)!;
      await tx.lineItem.update({ where: { id: li.id }, data: { currentQuantity: { decrement: line.quantity }, refundedQuantity: { increment: line.quantity } } });
      for (const a of line.allocations) {
        const alloc = li.discountAllocations.find((x) => x.discountApplication.index === a.applicationIndex && x.discountApplication.discountClass === "ORDER");
        if (alloc) await tx.discountAllocation.update({ where: { id: alloc.id }, data: { refundedAmount: a.refundedAmount } });
      }
      const inventoryItemId = li.variant?.inventoryItem?.tracked ? li.variant.inventoryItemId : null;
      const unfulfilled = Math.max(0, li.currentQuantity - li.fulfilledQuantity);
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
          await moveInventory(tx, {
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
      if (fromFulfilled > 0 && inventoryItemId && requested.restockType === "RETURN") {
        const locationId = requested.locationId ?? li.fulfillmentOrderLineItems[0]?.fulfillmentOrder.assignedLocationId;
        if (locationId) await moveInventory(tx, { storeId, inventoryItemId, locationId, changes: { available: fromFulfilled }, reason: "REFUND_RESTOCK", referenceDocumentUri: `refund:${refundId}`, userId, groupId });
      }
    }

    // current totals
    const lineSubtotal = suggested.lineItems.reduce((s, l) => s + l.subtotal, 0);
    const lineTax = suggested.lineItems.reduce((s, l) => s + l.totalTax, 0);
    const orderLevel = suggested.lineItems.reduce((s, l) => s + l.orderLevelDiscount, 0);
    await tx.order.update({
      where: { id: orderId },
      data: {
        currentSubtotalPrice: { decrement: lineSubtotal },
        currentTotalTax: { decrement: lineTax + suggested.shipping.tax },
        currentShippingPrice: { decrement: suggested.shipping.subtotal },
        currentTotalDiscounts: { decrement: orderLevel },
        currentTotalPrice: { decrement: lineSubtotal + suggested.shipping.subtotal + (order.taxesIncluded ? 0 : lineTax + suggested.shipping.tax) },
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
        await tx.orderTransaction.create({
          data: { storeId, orderId, kind: "REFUND", status: "SUCCESS", amount: part.amount, currencyCode: order.currencyCode, gateway: parent.gateway, formattedGateway: parent.formattedGateway, manualPaymentGateway: parent.manualPaymentGateway, parentTransactionId: parent.id, refundId, createdByUserId: userId },
        });
      }
    }
    await logOrderEvent(tx, storeId, orderId, "refunded", `Refunded ${formatMoney(amount, order.currencyCode)}${input.reason ? `: ${input.reason}` : ""}`, { userId });
    await tx.refund.update({ where: { id: refundId }, data: { totalRefunded: amount - stripeParts.reduce((s, p) => s + p.amount, 0), processedAt: new Date() } });
    await recomputeOrder(tx, orderId);
    return { stripeParts, currency: order.currencyCode };
  }, TX_OPTIONS);

  // 2) talk to Stripe outside the DB transaction; each call is idempotent per refund+parent
  for (const part of plan.stripeParts) {
    try {
      const r = await getStripe().refunds.create({ payment_intent: part.paymentIntentId, amount: part.amount, metadata: { refundId, orderId } }, { idempotencyKey: `refund:${refundId}:${part.parentId}` });
      const status = r.status === "succeeded" ? "SUCCESS" : r.status === "failed" || r.status === "canceled" ? "FAILURE" : "PENDING";
      await db.$transaction(async (tx) => {
        await tx.orderTransaction.updateMany({ where: { refundId, parentTransactionId: part.parentId, kind: "REFUND" }, data: { status, stripeRefundId: r.id, stripeChargeId: typeof r.charge === "string" ? r.charge : (r.charge?.id ?? null) } });
        if (status === "SUCCESS") await tx.refund.update({ where: { id: refundId }, data: { totalRefunded: { increment: part.amount } } });
        await recomputeOrder(tx, orderId);
      });
    } catch (e) {
      await db.$transaction(async (tx) => {
        await tx.orderTransaction.updateMany({ where: { refundId, parentTransactionId: part.parentId, kind: "REFUND" }, data: { status: "FAILURE", errorCode: "stripe_error", message: e instanceof Error ? e.message.slice(0, 500) : "Refund failed" } });
        await logOrderEvent(tx, storeId, orderId, "refund_failed", `Card refund of ${formatMoney(part.amount, plan.currency)} failed: ${e instanceof Error ? e.message : "unknown error"}`, { critical: true });
        await recomputeOrder(tx, orderId);
      });
    }
  }
  if (input.notifyCustomer) await enqueue(db, "SEND_EMAIL", { kind: "ORDER_REFUND", orderId, refundId }, { storeId });
  done(storeId, orderId);
  return { refundId };
}

// ───────────────────────── cancel ─────────────────────────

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
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, include: { lineItems: true, transactions: true, shippingLines: true } });
  if (!order) throw new UserError("Order not found");
  if (order.cancelledAt) throw new UserError("This order is already cancelled");
  if (order.lineItems.some((l) => l.fulfilledQuantity > 0 && l.currentQuantity > 0)) throw new UserError("Cancel or refund the fulfilled items first; fulfilled orders can't be cancelled");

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
    if (openAuth) {
      await tx.orderTransaction.create({ data: { storeId, orderId, kind: "VOID", status: "SUCCESS", amount: openAuth.amount - (children.get(openAuth.id) ?? 0), currencyCode: fresh.currencyCode, gateway: openAuth.gateway, formattedGateway: openAuth.formattedGateway, parentTransactionId: openAuth.id, stripePaymentIntentId: openAuth.stripePaymentIntentId, test: openAuth.test, createdByUserId: userId } });
    }
    await tx.orderTransaction.updateMany({ where: { orderId, kind: "SALE", status: "PENDING" }, data: { status: "FAILURE", message: "Order cancelled" } });

    // release whatever is still committed on open fulfillment orders
    const fos = await tx.fulfillmentOrder.findMany({ where: { orderId, status: { notIn: ["CLOSED", "CANCELLED"] } }, include: { lineItems: true } });
    const groupId = randomUUID();
    for (const fo of fos) {
      for (const l of fo.lineItems) {
        if (l.remainingQuantity <= 0 || !l.inventoryItemId) continue;
        const item = await tx.inventoryItem.findUnique({ where: { id: l.inventoryItemId }, select: { tracked: true } });
        if (item?.tracked) {
          await moveInventory(tx, {
            storeId, inventoryItemId: l.inventoryItemId, locationId: fo.assignedLocationId, changes: input.restock ? { committed: -l.remainingQuantity, available: l.remainingQuantity } : { committed: -l.remainingQuantity },
            reason: input.restock ? "ORDER_CANCELLED" : "ORDER_LINE_REMOVED", referenceDocumentUri: `order:${orderId}`, userId, groupId,
          });
        }
        await tx.fulfillmentOrderLineItem.update({ where: { id: l.id }, data: { remainingQuantity: 0 } });
      }
      await tx.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: nextFulfillmentOrderStatus(fo.status, "CANCEL_ORDER") } });
    }
    await tx.order.update({ where: { id: orderId }, data: { cancelledAt: new Date(), cancelReason: input.reason, cancellationStaffNote: input.staffNote ?? null } });
    await logOrderEvent(tx, storeId, orderId, "cancelled", `Order was cancelled (${input.reason.toLowerCase()})${input.restock ? " and items were restocked" : ""}`, { userId });
    await recomputeOrder(tx, orderId);
    if (input.notifyCustomer) await enqueue(tx, "SEND_EMAIL", { kind: "ORDER_CANCELLED", orderId }, { storeId });
  }, TX_OPTIONS);
  return done(storeId, orderId);
}

// ───────────────────────── notes, tags, archive, timeline ─────────────────────────

export async function updateOrderNote(storeId: string, orderId: string, note: string, userId: string | null) {
  const res = await db.order.updateMany({ where: { id: orderId, storeId }, data: { note: note.trim().slice(0, 5000) || null } });
  if (!res.count) throw new UserError("Order not found");
  await logOrderEvent(db as unknown as Tx, storeId, orderId, "note", "Order note updated", { userId });
}

export async function updateOrderTags(storeId: string, orderId: string, list: string[]) {
  const seen = new Set<string>();
  const clean = list.map((t) => t.trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 250);
  const res = await db.order.updateMany({ where: { id: orderId, storeId }, data: { tags: clean } });
  if (!res.count) throw new UserError("Order not found");
}

export async function setOrdersArchived(storeId: string, ids: string[], archived: boolean) {
  await db.order.updateMany({ where: { storeId, id: { in: ids } }, data: { archivedAt: archived ? new Date() : null } });
}

export async function addTimelineComment(storeId: string, orderId: string, message: string, userId: string) {
  const text = message.trim().slice(0, 2000);
  if (!text) throw new UserError("Write a comment first");
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, select: { id: true } });
  if (!order) throw new UserError("Order not found");
  await db.event.create({ data: { storeId, subjectType: "ORDER", subjectId: orderId, type: "COMMENT", action: "comment", message: text, userId, attributeToUser: true } });
}
