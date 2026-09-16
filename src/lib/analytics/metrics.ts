/**
 * Analytics metric definitions — the single source of truth for what every number on the
 * dashboard, the reports and the home page means. Pure: the SQL in src/server/modules/analytics
 * only sums the raw inputs described below; every derived figure is computed here.
 *
 * Money is integer minor units of the store currency. A "range" is a half-open interval of
 * instants [start, end) built from calendar days in the store zone (see ./dates.ts).
 *
 * WHICH ROWS COUNT
 * - Orders are counted by `Order.processedAt` (the order date) falling in the range. Test orders
 *   (`Order.test`) never count. Cancelled and unpaid orders do count: a sale is recorded when the
 *   order is placed and taken back only by a refund (Shopify's convention).
 * - Refunds are counted by `Refund.processedAt` (its `createdAt` while unset) falling in the range,
 *   whatever the date of the order they belong to. Refunds of test orders never count.
 *
 * SALES (per order o in range, per refund r in range)
 * - Orders            = number of orders.
 * - Gross sales       = Σ LineItem.originalTotal (unit price × quantity, before any discount).
 * - Discounts         = Σ product-level discounts (LineItem.totalDiscount)
 *                       + Σ order-level discounts (DiscountAllocation.allocatedAmount of ORDER-class
 *                       applications). Shipping discounts are not included (see Shipping).
 * - Returns           = Σ RefundLineItem.subtotal: the value of refunded items after their
 *                       discounts, on the day of the refund. Refund discrepancies (refunding more or
 *                       less than the items' value) and refunded shipping are not returns.
 * - Net sales         = Gross sales − Discounts − Returns.
 * - Shipping          = Σ ShippingLine.discountedPrice (shipping charged after shipping discounts)
 *                       − Σ RefundShippingLine.subtotalAmount (shipping refunded).
 * - Taxes             = Σ TaxLine.price (taxes charged on items and shipping)
 *                       − Σ (RefundLineItem.totalTax + RefundShippingLine.taxAmount) (taxes refunded).
 * - Total sales       = Net sales + Shipping + Taxes added on top of prices, where
 *                       "taxes added on top" = Taxes of orders with taxesIncluded = false.
 *                       Tax-inclusive orders (Order.taxesIncluded) already carry their tax inside
 *                       their prices: following Shopify, those taxes are included in gross sales
 *                       (and in shipping when shipping is taxed) and are not added again. The Taxes
 *                       figure still reports them. For a store that never changed the setting:
 *                         tax-exclusive:  Total sales = Net sales + Shipping + Taxes
 *                         tax-inclusive:  Total sales = Net sales + Shipping
 *                       Without refunds, Total sales = Σ Order.totalPrice.
 * - Average order value = (Gross sales − Discounts) / Orders (0 when there are no orders). Returns
 *                       are left out on purpose: they belong to other days.
 *
 * CUSTOMERS
 * - Returning customer rate = customers with an order in the range who also placed an order
 *   before the range ÷ customers with an order in the range × 100 (orders without a customer are
 *   left out of both). 0 when no customer ordered.
 *
 * ONLINE STORE (StorefrontEvent rows with occurredAt in the range)
 * - Sessions          = distinct sessionId. A session belongs to the bucket of its first event
 *                       in the range.
 * - Converted session = a session with a CHECKOUT_COMPLETED event, or one whose events carry a
 *                       cartId that became an order (Order.cartId), in both cases not a test order.
 * - Conversion rate   = converted sessions ÷ sessions × 100 (0 without sessions).
 * - Funnel            = sessions → sessions with ADD_TO_CART → sessions with CHECKOUT_STARTED →
 *                       converted sessions; each step's rate is relative to all sessions.
 *
 * COMPARISON
 * - % change = (current − previous) ÷ |previous| × 100; null (shown as "—") when previous is 0.
 */

/** Sums over the orders placed in a range (the SQL returns exactly these). */
export type OrderSums = {
  orders: number;
  grossSales: number;
  discounts: number;
  /** shipping charged after shipping discounts */
  shipping: number;
  /** all taxes charged */
  taxes: number;
  /** taxes of tax-exclusive orders only (added on top of prices) */
  taxesOnTop: number;
};

/** Sums over the refunds processed in a range. */
export type RefundSums = {
  returns: number;
  shippingRefunded: number;
  taxesRefunded: number;
  /** refunded taxes of tax-exclusive orders only */
  taxesOnTopRefunded: number;
};

export type SalesMetrics = {
  orders: number;
  grossSales: number;
  discounts: number;
  returns: number;
  netSales: number;
  shipping: number;
  taxes: number;
  totalSales: number;
  averageOrderValue: number;
};

export const EMPTY_ORDER_SUMS: OrderSums = { orders: 0, grossSales: 0, discounts: 0, shipping: 0, taxes: 0, taxesOnTop: 0 };
export const EMPTY_REFUND_SUMS: RefundSums = { returns: 0, shippingRefunded: 0, taxesRefunded: 0, taxesOnTopRefunded: 0 };

/** (Gross sales − Discounts) / Orders, rounded to a minor unit; 0 without orders. */
export function averageOrderValue(grossSales: number, discounts: number, orders: number): number {
  return orders > 0 ? Math.round((grossSales - discounts) / orders) : 0;
}

/** Every sales figure from the raw sums (see the definitions above). */
export function salesMetrics(o: OrderSums, r: RefundSums): SalesMetrics {
  const netSales = o.grossSales - o.discounts - r.returns;
  const shipping = o.shipping - r.shippingRefunded;
  const taxes = o.taxes - r.taxesRefunded;
  const taxesOnTop = o.taxesOnTop - r.taxesOnTopRefunded;
  return {
    orders: o.orders,
    grossSales: o.grossSales,
    discounts: o.discounts,
    returns: r.returns,
    netSales,
    shipping,
    taxes,
    totalSales: netSales + shipping + taxesOnTop,
    averageOrderValue: averageOrderValue(o.grossSales, o.discounts, o.orders),
  };
}

/** a ÷ b × 100, or 0 when b is 0. */
export function ratePercent(numerator: number, denominator: number): number {
  return denominator > 0 ? (numerator / denominator) * 100 : 0;
}

export const conversionRate = (convertedSessions: number, sessions: number) => ratePercent(convertedSessions, sessions);
export const returningCustomerRate = (returningCustomers: number, customers: number) => ratePercent(returningCustomers, customers);

/** Relative change in percent; null when the previous value is 0 (or either side is missing). */
export function percentChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export type FunnelCounts = { sessions: number; addedToCart: number; reachedCheckout: number; converted: number };
export type FunnelStep = { key: keyof FunnelCounts; label: string; sessions: number; rate: number };

export function funnelSteps(c: FunnelCounts): FunnelStep[] {
  return [
    { key: "sessions", label: "Sessions", sessions: c.sessions, rate: c.sessions > 0 ? 100 : 0 },
    { key: "addedToCart", label: "Added to cart", sessions: c.addedToCart, rate: ratePercent(c.addedToCart, c.sessions) },
    { key: "reachedCheckout", label: "Reached checkout", sessions: c.reachedCheckout, rate: ratePercent(c.reachedCheckout, c.sessions) },
    { key: "converted", label: "Sessions converted", sessions: c.converted, rate: ratePercent(c.converted, c.sessions) },
  ];
}

// ───────────────────────── reference implementation ─────────────────────────
// The same definitions over plain records. The server computes them in SQL; tests compare both.

export type OrderRecord = {
  processedAt: Date;
  test: boolean;
  taxesIncluded: boolean;
  customerId: string | null;
  lines: { originalTotal: number; productDiscount: number; orderDiscount: number }[];
  /** discounted shipping price of each shipping line */
  shipping: number[];
  /** every tax line of the order (items and shipping) */
  taxes: number[];
};

export type RefundRecord = {
  processedAt: Date;
  orderTest: boolean;
  orderTaxesIncluded: boolean;
  lines: { subtotal: number; totalTax: number }[];
  shipping: { subtotal: number; tax: number }[];
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const inRange = (at: Date, start: Date, end: Date) => at.getTime() >= start.getTime() && at.getTime() < end.getTime();

export function orderSumsOf(orders: OrderRecord[], start: Date, end: Date): OrderSums {
  const acc = { ...EMPTY_ORDER_SUMS };
  for (const o of orders) {
    if (o.test || !inRange(o.processedAt, start, end)) continue;
    const taxes = sum(o.taxes);
    acc.orders += 1;
    acc.grossSales += sum(o.lines.map((l) => l.originalTotal));
    acc.discounts += sum(o.lines.map((l) => l.productDiscount + l.orderDiscount));
    acc.shipping += sum(o.shipping);
    acc.taxes += taxes;
    if (!o.taxesIncluded) acc.taxesOnTop += taxes;
  }
  return acc;
}

export function refundSumsOf(refunds: RefundRecord[], start: Date, end: Date): RefundSums {
  const acc = { ...EMPTY_REFUND_SUMS };
  for (const r of refunds) {
    if (r.orderTest || !inRange(r.processedAt, start, end)) continue;
    const taxes = sum(r.lines.map((l) => l.totalTax)) + sum(r.shipping.map((s) => s.tax));
    acc.returns += sum(r.lines.map((l) => l.subtotal));
    acc.shippingRefunded += sum(r.shipping.map((s) => s.subtotal));
    acc.taxesRefunded += taxes;
    if (!r.orderTaxesIncluded) acc.taxesOnTopRefunded += taxes;
  }
  return acc;
}

/** Returning customer rate over plain records (every order of the store, any date). */
export function returningCustomersOf(orders: Pick<OrderRecord, "processedAt" | "test" | "customerId">[], start: Date, end: Date) {
  const live = orders.filter((o) => !o.test && o.customerId);
  const inside = new Set(live.filter((o) => inRange(o.processedAt, start, end)).map((o) => o.customerId!));
  const before = new Set(live.filter((o) => o.processedAt.getTime() < start.getTime()).map((o) => o.customerId!));
  const returning = [...inside].filter((id) => before.has(id)).length;
  return { customers: inside.size, returning, rate: returningCustomerRate(returning, inside.size) };
}
