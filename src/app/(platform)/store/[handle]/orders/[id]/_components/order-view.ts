import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";
import { formatAddressLines } from "@/server/modules/orders/core";
import { disputeNeedsAttention, disputeOutcome, disputeReasonLabel, disputeStatusLabel, isDisputeInquiry } from "@/lib/commerce/disputes";
import { byShipmentAge, outstandingUnits, refundableUnits, returnDeclineReasonLabel, returnReasonLabel, takeFromShipments, type LineShipment } from "@/lib/commerce/returns";
import { returnableUnits } from "@/server/modules/orders/returns";
import { findUnfinishedEdit, type UnfinishedOrderEdit } from "@/server/modules/orders/edit";
import { timelineActorName } from "@/server/modules/staff/actor";
import { cancelReasonLabel, channelLabel, dateLabel, deliveryMethodLabel, holdReasonLabel, longDateLabel, timeLabel } from "../../_lib/format";
import { lineItemImages } from "../../_lib/line-images";
import type {
  CustomerView,
  DisputeView,
  FulfillmentOrderView,
  FulfillmentView,
  LineView,
  OrderHeaderView,
  PaymentView,
  ReturnView,
  SummaryRow,
  TimelineEventView,
  TransactionView,
  UnfinishedEditView,
} from "./types";

type Order = OrderDetail["order"];
/** The plain line item row (fulfillment and fulfillment-order lines include it without relations). */
type Line = Order["fulfillmentOrders"][number]["lineItems"][number]["lineItem"];

const TX_KINDS: Record<string, string> = { AUTHORIZATION: "Authorization", CAPTURE: "Capture", SALE: "Sale", VOID: "Void", REFUND: "Refund" };
const TX_STATUSES: Record<string, { label: string; tone: TransactionView["tone"] }> = {
  PENDING: { label: "Pending", tone: "warning" },
  SUCCESS: { label: "Success", tone: "success" },
  FAILURE: { label: "Failure", tone: "critical" },
  ERROR: { label: "Error", tone: "critical" },
  AWAITING_RESPONSE: { label: "Awaiting response", tone: "warning" },
  UNKNOWN: { label: "Unknown", tone: "neutral" },
};

/** "62500" ppm → "6.25%" */
function ratePercent(ratePpm: number) {
  return `${Number((ratePpm / 10000).toFixed(4))}%`;
}

function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

const OPEN_FO = new Set(["OPEN", "IN_PROGRESS", "SCHEDULED", "ON_HOLD", "INCOMPLETE"]);

/** The `Dispute` columns the payment card reads (see buildOrderView's `disputes` option). */
export type DisputeRow = { id: string; status: string; amount: number; currencyCode: string; reason: string; evidenceDueBy: Date | null; stripeCreatedAt: Date | null; createdAt: Date };

/** A location a shipment could be moved to (see `FulfillmentOrderCardView.moveTargets`). */
export type LocationOption = { id: string; name: string };

/**
 * A fulfillment order card plus the locations this shipment may be moved to — empty when the store
 * has only one active location, or when this shipment cannot be moved at all (see `moveTargets`).
 *
 * It is declared here rather than in `./types` because it is not a property of a fulfillment order:
 * it is what *this loader* could find out about the store around it, and the card is the only
 * reader. An empty list is the whole answer for "don't draw the control".
 */
export type FulfillmentOrderCardView = FulfillmentOrderView & { moveTargets: LocationOption[] };

/** Images, tag suggestions, the customer's order ordinal, the source draft, any chargebacks, an unfinished edit and the store's active locations (small storeId-scoped reads). */
export async function loadOrderExtras(storeId: string, order: Order) {
  const [images, tagRows, ordinalCount, draftOrder, disputes, unfinishedEdit, locations] = await Promise.all([
    lineItemImages(storeId, order.lineItems),
    db.$queryRaw<{ tag: string }[]>`SELECT DISTINCT t AS "tag" FROM "Order", unnest("tags") AS t WHERE "storeId" = ${storeId} ORDER BY 1 LIMIT 250`,
    order.customerId ? db.order.count({ where: { storeId, customerId: order.customerId, createdAt: { lte: order.createdAt } } }) : Promise.resolve(0),
    order.draftOrderId ? db.draftOrder.findFirst({ where: { id: order.draftOrderId, storeId }, select: { id: true, name: true } }) : Promise.resolve(null),
    // read here rather than in getOrderDetail: chargebacks are rare, and this keeps the order
    // detail query — which every other order screen shares — the size it already is
    db.dispute.findMany({
      where: { storeId, orderId: order.id },
      select: { id: true, status: true, amount: true, currencyCode: true, reason: true, evidenceDueBy: true, stripeCreatedAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    // an edit whose second transaction never ran: one indexed lookup, and the rest only when it hits
    findUnfinishedEdit(storeId, order.id),
    // where an open shipment could be moved to. Read for every order page and not only when the
    // control is drawn, because "is there anywhere else to move it?" is the question that decides
    // whether to draw it; a store has a handful of locations, so this is an indexed read of a few rows.
    db.location.findMany({ where: { storeId, isActive: true }, select: { id: true, name: true }, orderBy: [{ fulfillmentPriority: "asc" }, { name: "asc" }] }),
  ]);
  const imageFor = (l: Line) => images.get(l.id)?.url ?? null;
  return { imageFor, tagSuggestions: tagRows.map((r) => r.tag), customerOrdinal: ordinalCount, draftOrder, disputes, unfinishedEdit, locations };
}

export function buildOrderView(
  detail: OrderDetail,
  opts: {
    handle: string;
    timeZone: string;
    imageFor: (l: Line) => string | null;
    customerOrdinal: number;
    draftOrder: { id: string; name: string } | null;
    /** Every chargeback against this order, newest first (loadOrderExtras). */
    disputes: DisputeRow[];
    /**
     * The edit this order was left in the middle of (loadOrderExtras), or null. Optional so a
     * caller that only needs the rest of the page — a test building the view model by hand — is not
     * forced to read it; the page itself always passes it.
     */
    unfinishedEdit?: UnfinishedOrderEdit | null;
    /**
     * The store's active locations (loadOrderExtras), for the "Move to another location" control.
     *
     * **Required, unlike `unfinishedEdit`**, and that is the whole guard: an omitted list is not a
     * one-location store, it is a page that forgot to read them, and the control then silently
     * renders nowhere. The page did forget exactly that, and nothing went red — the control was
     * dead in the running app while every `moveTargets` assertion passed, because the tests built
     * the view themselves. A caller with nothing to offer passes `[]` and says so.
     */
    locations: LocationOption[];
  },
) {
  const { order } = detail;
  const tz = opts.timeZone;
  const currency = order.currencyCode;
  const cancelled = Boolean(order.cancelledAt);

  // ── quantities: what is still open, what was removed before shipping, what was refunded after ──
  const openRemaining = new Map<string, number>();
  for (const fo of order.fulfillmentOrders) {
    if (!OPEN_FO.has(fo.status)) continue;
    for (const l of fo.lineItems) openRemaining.set(l.lineItemId, (openRemaining.get(l.lineItemId) ?? 0) + l.remainingQuantity);
  }
  const removedOf = (l: Line) => Math.max(0, l.quantity - l.fulfilledQuantity - (openRemaining.get(l.id) ?? 0));

  // Refunded shipped units, attributed to the parcels that carried them, oldest parcel first. The
  // refund service walks the same parcels with the same helper to decide which shelf a restocked
  // unit goes back to (orders/operations.ts), so a unit struck through on the annex's shipment here
  // is the unit whose stock went back to the annex there. Two copies of this walk would disagree
  // the first time one of them was edited.
  const shipmentsOfLine = new Map<string, LineShipment[]>();
  const shipments = order.fulfillments.filter((f) => f.status === "SUCCESS").sort(byShipmentAge);
  for (const f of shipments) {
    for (const fl of f.lineItems) shipmentsOfLine.set(fl.lineItemId, [...(shipmentsOfLine.get(fl.lineItemId) ?? []), { id: fl.id, locationId: f.locationId, quantity: fl.quantity }]);
  }
  /** units of one shipment's line that a refund has already taken back (keyed by fulfillment line). */
  const refundedOfShipment = new Map<string, number>();
  for (const l of order.lineItems) {
    for (const s of takeFromShipments(shipmentsOfLine.get(l.id) ?? [], Math.max(0, l.refundedQuantity - removedOf(l)))) refundedOfShipment.set(s.id, s.quantity);
  }

  /** The stored discounted line total, or its share for fewer units (so whole lines add up exactly). */
  const totalFor = (l: Line, qty: number) => (qty >= l.quantity ? l.discountedTotal : l.quantity > 0 ? Math.round((l.discountedTotal * qty) / l.quantity) : 0);
  /** `quantity` units shown; `struckQuantity` shown struck through (removed lines show 0 + the struck units). */
  const lineView = (l: Line, key: string, quantity: number, struckQuantity: number | null): LineView => ({
    key,
    title: l.title,
    variantTitle: l.variantTitle,
    sku: l.sku,
    imageUrl: opts.imageFor(l),
    productHref: l.productId ? `/store/${opts.handle}/products/${l.productId}` : null,
    unitPrice: l.quantity > 0 ? Math.round(l.discountedTotal / l.quantity) : l.originalUnitPrice,
    originalUnitPrice: l.originalUnitPrice,
    quantity,
    struckQuantity,
    total: totalFor(l, quantity === 0 && struckQuantity !== null ? struckQuantity : quantity),
    added: Boolean(l.orderEditId),
  });

  // ── open fulfillment orders ──
  /**
   * Where this shipment may be moved to, which is also whether the control is drawn at all. The
   * rules are `moveFulfillmentOrder`'s own (orders/operations.ts), read off what the page already
   * holds: nowhere else to go, a hold, a pickup promise, or units already picked here — the last one
   * counting *any* fulfillment row, cancelled parcels included, exactly as the service does. The
   * service re-checks every one of them under its lock; this only decides what to offer.
   */
  const fulfilledFrom = new Set(order.fulfillments.map((f) => f.fulfillmentOrderId));
  const moveTargetsFor = (fo: Order["fulfillmentOrders"][number]) =>
    fo.holds.length || fo.deliveryMethodType === "PICK_UP" || fo.status === "IN_PROGRESS" || fulfilledFrom.has(fo.id) || cancelled
      ? []
      : opts.locations.filter((l) => l.id !== fo.assignedLocationId);

  const fulfillmentOrders: FulfillmentOrderCardView[] = order.fulfillmentOrders
    .filter((fo) => OPEN_FO.has(fo.status) && fo.lineItems.some((l) => l.remainingQuantity > 0))
    .map((fo) => {
      const lines = fo.lineItems
        .filter((l) => l.remainingQuantity > 0)
        .map((l) => {
          const removed = removedOf(l.lineItem);
          return lineView(l.lineItem, l.id, l.remainingQuantity, removed > 0 ? l.remainingQuantity + removed : null);
        });
      return {
        id: fo.id,
        status: fo.status as FulfillmentOrderView["status"],
        locationName: fo.assignedLocation.name,
        deliveryMethod: fo.deliveryMethodType,
        deliveryMethodLabel: deliveryMethodLabel(fo.deliveryMethodType, fo.deliveryMethodName, order.shippingLines[0]?.title ?? null),
        // The id travels with each hold: releasing one of several stacked holds names that one row.
        //
        // `releasedByPayment` says *the payment will clear this one*, which is narrower than "the
        // payment path placed it": `markAsPaid` refuses an order with no outstanding balance, and so
        // does the hold's own guard (orders/operations.ts), so once the balance reaches zero by some
        // other route — an edit that took the priced line off — the only thing that can move the
        // hold is a hand release. Deriving the flag from the reason alone hid the Release button on
        // exactly the shipment that needed it and left it ON_HOLD for ever.
        holds: fo.holds.map((h) => ({ id: h.id, reason: holdReasonLabel(h.reason), notes: h.reasonNotes, releasedByPayment: h.reason === "AWAITING_PAYMENT" && order.totalOutstanding > 0 })),
        fulfillAtLabel: fo.fulfillAt ? longDateLabel(fo.fulfillAt, tz) : null,
        moveTargets: moveTargetsFor(fo),
        itemCount: lines.reduce((s, l) => s + l.quantity, 0),
        lines,
      };
    });

  // ── fulfillments (refunded units taken off the oldest fulfillments first) ──
  const pickupFo = new Set(order.fulfillmentOrders.filter((fo) => fo.deliveryMethodType === "PICK_UP").map((fo) => fo.id));
  const fulfillments: FulfillmentView[] = shipments.map((f) => {
    const lines = f.lineItems.map((fl) => {
      const refunded = refundedOfShipment.get(fl.id) ?? 0;
      return lineView(fl.lineItem, fl.id, fl.quantity - refunded, refunded > 0 ? fl.quantity : null);
    });
    const t = f.trackingInfo[0];
    return {
      id: f.id,
      name: f.name,
      displayStatus: f.displayStatus,
      isPickup: pickupFo.has(f.fulfillmentOrderId) || f.displayStatus === "READY_FOR_PICKUP" || f.displayStatus === "PICKED_UP",
      locationName: f.location.name,
      createdAtLabel: longDateLabel(f.createdAt, tz),
      deliveredAtLabel: f.deliveredAt ? longDateLabel(f.deliveredAt, tz) : null,
      tracking: t ? { company: t.company, number: t.number, url: t.url } : null,
      itemCount: lines.reduce((s, l) => s + l.quantity, 0),
      lines,
    };
  });

  // ── units removed before they were fulfilled (refunds, cancellation) ──
  const removed: LineView[] = order.lineItems
    .filter((l) => removedOf(l) > 0 && (openRemaining.get(l.id) ?? 0) === 0)
    .map((l) => lineView(l, l.id, 0, removedOf(l)));

  // ── returns ──
  // every live return holds its units out of the returnable pool; a closed one holds only what
  // arrived or was paid for, so closing an empty return gives the units back (Appendix P)
  const returnable = returnableUnits(order);
  const returns: ReturnView[] = order.returns.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    createdLabel: longDateLabel(r.createdAt, tz),
    note: r.note,
    declineReasonLabel: r.declineReason ? returnDeclineReasonLabel(r.declineReason) : null,
    declineNote: r.declineNote,
    itemCount: r.lineItems.reduce((s, l) => s + l.quantity, 0),
    receivedCount: r.lineItems.reduce((s, l) => s + l.receivedQuantity, 0),
    outstandingCount: r.lineItems.reduce((s, l) => s + outstandingUnits(l), 0),
    refundableCount: r.lineItems.reduce((s, l) => s + refundableUnits(l), 0),
    refundedAmount: r.refunds.reduce((s, f) => s + f.totalRefunded, 0),
    lines: r.lineItems.map((l) => ({
      id: l.id,
      lineItemId: l.lineItemId,
      title: l.lineItem.title,
      variantTitle: l.lineItem.variantTitle,
      sku: l.lineItem.sku,
      imageUrl: opts.imageFor(l.lineItem),
      quantity: l.quantity,
      receivedQuantity: l.receivedQuantity,
      restockedQuantity: l.restockedQuantity,
      damagedQuantity: l.damagedQuantity,
      refundedQuantity: l.refundedQuantity,
      reasonLabel: l.reason === "UNKNOWN" ? null : returnReasonLabel(l.reason),
      reasonNote: l.reasonNote,
    })),
  }));

  // ── payment summary ──
  const discounts: SummaryRow[] = order.discountApplications
    .filter((a) => a.totalAllocated > 0)
    .map((a) => ({
      key: a.id,
      label: "Discount",
      detail: a.code ?? a.title ?? (a.type === "MANUAL" ? "Custom discount" : "Automatic discount"),
      amount: -a.totalAllocated,
    }));
  const shipping: SummaryRow[] = order.shippingLines.map((s) => ({ key: s.id, label: "Shipping", detail: s.title, amount: s.originalPrice }));
  const taxGroups = new Map<string, SummaryRow>();
  for (const t of order.taxLines) {
    const key = `${t.title}|${t.ratePpm}`;
    const row = taxGroups.get(key) ?? { key, label: "Taxes", detail: `${t.title} ${ratePercent(t.ratePpm)}${order.taxesIncluded ? " (Included)" : ""}`, amount: 0 };
    row.amount += t.price;
    taxGroups.set(key, row);
  }
  const taxes = [...taxGroups.values()];

  const hasPendingManual = order.transactions.some((t) => t.kind === "SALE" && t.status === "PENDING" && t.manualPaymentGateway);
  // an edit that added items leaves a new balance on an order that was already paid for: that money
  // has to be collectable, and "Mark as paid" is the only control there is for it
  const addedByEdit = order.orderEdits.some((e) => e.addedTotal > 0);
  const hasAuthorization = order.transactions.some((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS" && t.stripePaymentIntentId);

  // The dispute that still needs the merchant. A won dispute left money where it was, so it has
  // nothing to add to a PAID badge; a lost one is the case the badge cannot state at all, because no
  // transaction moved and the order is still PAID. An OPEN one is preferred over a lost one whatever
  // their order: Stripe allows several disputes on one payment, and the one with a deadline on it is
  // the one the merchant can still do something about — a lost one is only history.
  const liveDispute = opts.disputes.find((d) => disputeOutcome(d.status) === "OPEN") ?? opts.disputes.find((d) => disputeNeedsAttention(d.status)) ?? null;
  const openDispute: DisputeView | null = liveDispute
    ? {
        id: liveDispute.id,
        status: liveDispute.status,
        statusLabel: disputeStatusLabel(liveDispute.status),
        outcome: disputeOutcome(liveDispute.status) === "LOST" ? "LOST" : "OPEN",
        kind: isDisputeInquiry(liveDispute.status) ? "INQUIRY" : "CHARGEBACK",
        amount: liveDispute.amount,
        // the dispute's own currency, not the order's: Stripe states it separately, and this block
        // exists to stop the page asserting something about money that is not so
        currency: liveDispute.currencyCode,
        reasonLabel: disputeReasonLabel(liveDispute.reason),
        evidenceDueLabel: liveDispute.evidenceDueBy ? longDateLabel(liveDispute.evidenceDueBy, tz) : null,
        // Stripe's own `created` when the webhook carried one — the date the bank acted — and our
        // own `createdAt` otherwise. The two are different facts, so the card says which one it is
        // rather than printing a date that a redelivery or a replay from runStripeEventMaintenance
        // can put days after the event it names. Nothing is backfilled: a dispute recorded before
        // the column existed keeps the weaker, true "Recorded".
        dateKind: liveDispute.stripeCreatedAt ? "OPENED" : "RECORDED",
        dateLabel: longDateLabel(liveDispute.stripeCreatedAt ?? liveDispute.createdAt, tz),
      }
    : null;

  const payment: PaymentView = {
    currency,
    financialStatus: order.financialStatus,
    openDispute,
    itemCount: order.lineItems.reduce((s, l) => s + l.quantity, 0),
    subtotal: order.totalLineItemsPrice,
    discounts,
    shipping,
    taxes,
    taxesIncluded: order.taxesIncluded,
    total: order.totalPrice,
    paid: order.totalReceived,
    refunded: order.totalRefunded,
    net: order.netPayment,
    outstanding: order.totalOutstanding,
    capturable: order.totalCapturable,
    // a capture never takes more than the order still owes (items may have been taken off)
    captureAmount: Math.min(order.totalCapturable, order.totalOutstanding),
    gatewayName: order.paymentGatewayNames[0] ?? null,
    // PARTIALLY_PAID is here for the part payment that consumed the pending manual row: money has
    // arrived, so `totalReceived === 0` no longer answers, and the rest still has to be collectable
    canMarkAsPaid: !cancelled && order.totalOutstanding > 0 && order.totalCapturable === 0 && (hasPendingManual || order.totalReceived === 0 || addedByEdit || order.financialStatus === "PARTIALLY_PAID"),
    canCapture: !cancelled && order.totalCapturable > 0 && order.totalOutstanding > 0 && hasAuthorization,
    cancelled,
    transactions: order.transactions.map((t) => {
      const s = TX_STATUSES[t.status] ?? { label: t.status, tone: "neutral" as const };
      return {
        id: t.id,
        kind: TX_KINDS[t.kind] ?? t.kind,
        gateway: t.formattedGateway || t.gateway,
        amount: t.amount,
        status: s.label,
        tone: s.tone,
        dateLabel: longDateLabel(t.processedAt, tz),
        message: t.status === "FAILURE" || t.status === "ERROR" ? t.message : null,
      };
    }),
  };

  // ── header ──
  const refundable = Math.max(0, order.totalReceived - order.totalRefunded);
  const hasItems = order.lineItems.some((l) => l.currentQuantity > 0);
  const header: OrderHeaderView = {
    id: order.id,
    name: order.name,
    createdLabel: longDateLabel(order.processedAt, tz),
    channel: channelLabel(order.sourceName),
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    cancelled,
    cancelledLabel: order.cancelledAt ? longDateLabel(order.cancelledAt, tz) : null,
    cancelReasonLabel: order.cancelReason ? cancelReasonLabel(order.cancelReason) : null,
    cancellationNote: order.cancellationStaffNote,
    archived: Boolean(order.archivedAt),
    closed: Boolean(order.closedAt),
    refundLabel: refundable > 0 ? "Refund" : !cancelled && hasItems ? "Restock" : null,
    hasFulfilledItems: order.lineItems.some((l) => l.fulfilledQuantity > 0 && l.currentQuantity > 0),
    canReturn: !cancelled && order.lineItems.some((l) => (returnable.get(l.id) ?? 0) > 0),
    // adding items is always possible on a live order, so this is only about the order's own state
    canEdit: !cancelled && !order.archivedAt,
    openReturnName: order.returns.find((r) => r.status === "REQUESTED" || r.status === "OPEN")?.name ?? null,
    refundableAmount: refundable,
    currency,
    hasEmail: Boolean(order.email),
  };

  // ── an edit that was never finished ──
  // Its added items are already on the order — the first transaction committed them — while the
  // units it was going to take off are still here. Only its own id can finish it; a fresh edit
  // would add the same items a second time, which is the whole reason this is on the page. It goes
  // as soon as the edit applies, and it is not offered on a cancelled or archived order, where the
  // edit screen refuses to open at all (edit/page.tsx).
  const unfinished = opts.unfinishedEdit ?? null;
  const unfinishedEdit: UnfinishedEditView | null =
    unfinished && !cancelled && !header.archived
      ? {
          id: unfinished.id,
          startedLabel: longDateLabel(unfinished.startedAt, tz),
          additions: unfinished.additions,
          addedTotal: unfinished.addedTotal,
          additionsRemovedSince: unfinished.additionsRemovedSince,
          refunded: unfinished.refunded,
          resumeHref: `/store/${opts.handle}/orders/${order.id}/edit?edit=${unfinished.id}`,
        }
      : null;

  // ── customer + addresses ──
  const c = order.customer;
  const customer: CustomerView | null = c
    ? {
        id: c.id,
        name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "Customer",
        email: order.email ?? c.email,
        phone: order.phone ?? c.phone,
        ordersCount: c._count.orders,
        href: `/store/${opts.handle}/customers/${c.id}`,
      }
    : null;
  const shippingAddress = formatAddressLines(order.shippingAddress);
  const billingAddress = formatAddressLines(order.billingAddress);
  const billingSameAsShipping = billingAddress.length > 0 && billingAddress.join("\n") === shippingAddress.join("\n");

  // ── timeline ──
  const timeline: TimelineEventView[] = detail.events.map((e) => ({
    id: e.id,
    message: e.message,
    dateLabel: dateLabel(e.createdAt, tz),
    timeLabel: timeLabel(e.createdAt, tz),
    userName: timelineActorName(e, e.type === "COMMENT"),
    critical: e.criticalAlert,
    comment: e.type === "COMMENT",
  }));

  return {
    header,
    unfinishedEdit,
    fulfillmentOrders,
    fulfillments,
    returns,
    removed,
    payment,
    customer,
    contact: { email: order.email, phone: order.phone },
    shippingAddress,
    billingAddress,
    billingSameAsShipping,
    requiresShipping: order.requiresShipping,
    note: order.note,
    tags: order.tags,
    conversion: {
      channel: channelLabel(order.sourceName),
      landingSite: order.landingSite,
      referringSite: order.referringSite,
      ordinalLabel: c && opts.customerOrdinal > 0 ? `This is their ${ordinal(opts.customerOrdinal)} order` : null,
      draftOrder: opts.draftOrder ? { name: opts.draftOrder.name, href: `/store/${opts.handle}/orders/drafts/${opts.draftOrder.id}` } : null,
    },
    timeline,
    currency,
  };
}

export type OrderView = ReturnType<typeof buildOrderView>;
