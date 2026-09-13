import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";
import { formatAddressLines } from "@/server/modules/orders/core";
import { financialStatusLabel, fulfillmentStatusLabel } from "@/lib/commerce/order-status";
import type {
  CustomerView,
  FulfillmentOrderView,
  FulfillmentView,
  LineView,
  OrderHeaderView,
  PaymentView,
  SummaryRow,
  TimelineEventView,
  TransactionView,
} from "./types";

type Order = OrderDetail["order"];
type Line = Order["lineItems"][number];

const CHANNELS: Record<string, string> = { web: "Online Store", draft_order: "Draft Orders", admin: "Admin", pos: "Point of Sale" };
export const CANCEL_REASON_LABELS: Record<string, string> = {
  CUSTOMER: "Customer changed/cancelled order",
  FRAUD: "Fraudulent order",
  INVENTORY: "Items unavailable",
  DECLINED: "Payment declined",
  STAFF: "Staff error",
  OTHER: "Other",
};
const HOLD_REASONS: Record<string, string> = {
  AWAITING_PAYMENT: "Awaiting payment",
  INVENTORY_OUT_OF_STOCK: "Inventory out of stock",
  INCORRECT_ADDRESS: "Incorrect address",
  HIGH_RISK_OF_FRAUD: "High risk of fraud",
  OTHER: "Other",
};
const TX_KINDS: Record<string, string> = { AUTHORIZATION: "Authorization", CAPTURE: "Capture", SALE: "Sale", VOID: "Void", REFUND: "Refund" };
const TX_STATUSES: Record<string, { label: string; tone: TransactionView["tone"] }> = {
  PENDING: { label: "Pending", tone: "warning" },
  SUCCESS: { label: "Success", tone: "success" },
  FAILURE: { label: "Failure", tone: "critical" },
  ERROR: { label: "Error", tone: "critical" },
  AWAITING_RESPONSE: { label: "Awaiting response", tone: "warning" },
  UNKNOWN: { label: "Unknown", tone: "neutral" },
};

export function channelLabel(sourceName: string) {
  return CHANNELS[sourceName] ?? sourceName.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Date formatters in the store's time zone (falls back to UTC for an unknown zone). */
export function storeDateFormatters(timeZone: string) {
  const make = (opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat("en-US", { ...opts, timeZone });
    } catch {
      return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" });
    }
  };
  const dateTime = make({ dateStyle: "long", timeStyle: "short" });
  const date = make({ dateStyle: "long" });
  const time = make({ timeStyle: "short" });
  const short = make({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return {
    dateTime: (d: Date) => dateTime.format(d),
    date: (d: Date) => date.format(d),
    time: (d: Date) => time.format(d),
    short: (d: Date) => short.format(d),
  };
}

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

/** Images, tag suggestions and the customer's order ordinal (small storeId-scoped reads). */
export async function loadOrderExtras(storeId: string, order: Order) {
  const variantIds = [...new Set(order.lineItems.filter((l) => !l.imageUrl && l.variantId).map((l) => l.variantId!))];
  const productIds = [...new Set(order.lineItems.filter((l) => !l.imageUrl && l.productId).map((l) => l.productId!))];
  const [variants, products, tagRows, ordinalCount] = await Promise.all([
    variantIds.length
      ? db.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, media: { select: { mediaFile: { select: { url: true } } } } } })
      : [],
    productIds.length
      ? db.product.findMany({ where: { storeId, id: { in: productIds } }, select: { id: true, featuredMedia: { select: { mediaFile: { select: { url: true } } } } } })
      : [],
    db.$queryRaw<{ tag: string }[]>`SELECT DISTINCT t AS "tag" FROM "Order", unnest("tags") AS t WHERE "storeId" = ${storeId} ORDER BY 1 LIMIT 250`,
    order.customerId ? db.order.count({ where: { storeId, customerId: order.customerId, createdAt: { lte: order.createdAt } } }) : Promise.resolve(0),
  ]);
  const variantImage = new Map(variants.map((v) => [v.id, v.media?.mediaFile.url ?? null]));
  const productImage = new Map(products.map((p) => [p.id, p.featuredMedia?.mediaFile.url ?? null]));
  const imageFor = (l: Line) => l.imageUrl ?? (l.variantId ? variantImage.get(l.variantId) : null) ?? (l.productId ? productImage.get(l.productId) : null) ?? null;
  return { imageFor, tagSuggestions: tagRows.map((r) => r.tag), customerOrdinal: ordinalCount };
}

export function buildOrderView(
  detail: OrderDetail,
  opts: { handle: string; timeZone: string; imageFor: (l: Line) => string | null; customerOrdinal: number },
) {
  const { order } = detail;
  const fmt = storeDateFormatters(opts.timeZone);
  const currency = order.currencyCode;
  const cancelled = Boolean(order.cancelledAt);

  // ── quantities: what is still open, what was removed before shipping, what was refunded after ──
  const openRemaining = new Map<string, number>();
  for (const fo of order.fulfillmentOrders) {
    if (!OPEN_FO.has(fo.status)) continue;
    for (const l of fo.lineItems) openRemaining.set(l.lineItemId, (openRemaining.get(l.lineItemId) ?? 0) + l.remainingQuantity);
  }
  const removedOf = (l: Line) => Math.max(0, l.quantity - l.fulfilledQuantity - (openRemaining.get(l.id) ?? 0));
  const fulfilledRefundLeft = new Map(order.lineItems.map((l) => [l.id, Math.max(0, l.refundedQuantity - removedOf(l))]));

  const lineBase = (l: Line, key: string): Omit<LineView, "quantity" | "struckQuantity"> => ({
    key,
    title: l.title,
    variantTitle: l.variantTitle,
    sku: l.sku,
    imageUrl: opts.imageFor(l),
    productHref: l.productId ? `/store/${opts.handle}/products/${l.productId}` : null,
    unitPrice: l.quantity > 0 ? Math.round(l.discountedTotal / l.quantity) : l.originalUnitPrice,
    originalUnitPrice: l.originalUnitPrice,
  });

  // ── open fulfillment orders ──
  const fulfillmentOrders: FulfillmentOrderView[] = order.fulfillmentOrders
    .filter((fo) => OPEN_FO.has(fo.status) && fo.lineItems.some((l) => l.remainingQuantity > 0))
    .map((fo) => {
      const lines = fo.lineItems
        .filter((l) => l.remainingQuantity > 0)
        .map((l): LineView => {
          const removed = removedOf(l.lineItem);
          return { ...lineBase(l.lineItem, l.id), quantity: l.remainingQuantity, struckQuantity: removed > 0 ? l.remainingQuantity + removed : null };
        });
      return {
        id: fo.id,
        status: fo.status as FulfillmentOrderView["status"],
        locationName: fo.assignedLocation.name,
        deliveryMethod: fo.deliveryMethodType,
        deliveryMethodName: fo.deliveryMethodName,
        holds: fo.holds.map((h) => ({ reason: HOLD_REASONS[h.reason] ?? h.reason, notes: h.reasonNotes })),
        fulfillAtLabel: fo.fulfillAt ? fmt.dateTime(fo.fulfillAt) : null,
        itemCount: lines.reduce((s, l) => s + l.quantity, 0),
        lines,
      };
    });

  // ── fulfillments (refunded units taken off the oldest fulfillments first) ──
  const pickupFo = new Set(order.fulfillmentOrders.filter((fo) => fo.deliveryMethodType === "PICK_UP").map((fo) => fo.id));
  const fulfillments: FulfillmentView[] = order.fulfillments
    .filter((f) => f.status === "SUCCESS")
    .map((f) => {
      const lines = f.lineItems.map((fl): LineView => {
        const left = fulfilledRefundLeft.get(fl.lineItemId) ?? 0;
        const refunded = Math.min(left, fl.quantity);
        fulfilledRefundLeft.set(fl.lineItemId, left - refunded);
        return { ...lineBase(fl.lineItem, fl.id), quantity: fl.quantity - refunded, struckQuantity: refunded > 0 ? fl.quantity : null };
      });
      const t = f.trackingInfo[0];
      return {
        id: f.id,
        name: f.name,
        displayStatus: f.displayStatus,
        isPickup: pickupFo.has(f.fulfillmentOrderId) || f.displayStatus === "READY_FOR_PICKUP" || f.displayStatus === "PICKED_UP",
        locationName: f.location.name,
        createdAtLabel: fmt.dateTime(f.createdAt),
        deliveredAtLabel: f.deliveredAt ? fmt.dateTime(f.deliveredAt) : null,
        tracking: t ? { company: t.company, number: t.number, url: t.url } : null,
        itemCount: lines.reduce((s, l) => s + l.quantity, 0),
        lines,
      };
    });

  // ── units removed before they were fulfilled (refunds, cancellation) ──
  const removed: LineView[] = order.lineItems
    .filter((l) => removedOf(l) > 0 && (openRemaining.get(l.id) ?? 0) === 0)
    .map((l) => ({ ...lineBase(l, l.id), quantity: 0, struckQuantity: removedOf(l) }));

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
  const hasAuthorization = order.transactions.some((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS" && t.stripePaymentIntentId);
  const payment: PaymentView = {
    currency,
    financialStatus: order.financialStatus,
    statusLabel: financialStatusLabel(order.financialStatus),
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
    gatewayName: order.paymentGatewayNames[0] ?? null,
    canMarkAsPaid: !cancelled && order.totalOutstanding > 0 && order.totalCapturable === 0 && (hasPendingManual || order.totalReceived === 0),
    canCapture: !cancelled && order.totalCapturable > 0 && hasAuthorization,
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
        dateLabel: fmt.dateTime(t.processedAt),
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
    createdLabel: fmt.dateTime(order.processedAt),
    channel: channelLabel(order.sourceName),
    financialStatus: order.financialStatus,
    financialLabel: financialStatusLabel(order.financialStatus),
    fulfillmentStatus: order.fulfillmentStatus,
    fulfillmentLabel: fulfillmentStatusLabel(order.fulfillmentStatus),
    cancelled,
    cancelledLabel: order.cancelledAt ? fmt.dateTime(order.cancelledAt) : null,
    cancelReasonLabel: order.cancelReason ? (CANCEL_REASON_LABELS[order.cancelReason] ?? order.cancelReason) : null,
    cancellationNote: order.cancellationStaffNote,
    archived: Boolean(order.archivedAt),
    closed: Boolean(order.closedAt),
    refundLabel: refundable > 0 ? "Refund" : !cancelled && hasItems ? "Restock" : null,
    hasFulfilledItems: order.lineItems.some((l) => l.fulfilledQuantity > 0 && l.currentQuantity > 0),
    refundableAmount: refundable,
    currency,
    hasEmail: Boolean(order.email),
  };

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
    dateLabel: fmt.date(e.createdAt),
    timeLabel: fmt.time(e.createdAt),
    userName: e.attributeToUser || e.type === "COMMENT" ? e.userName : null,
    critical: e.criticalAlert,
    comment: e.type === "COMMENT",
  }));

  return {
    header,
    fulfillmentOrders,
    fulfillments,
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
    },
    timeline,
    currency,
  };
}

export type OrderView = ReturnType<typeof buildOrderView>;
