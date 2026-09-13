/**
 * Refund engine (docs/PLAN.md, Appendix E — `suggestedRefund`).
 *
 * Pure module: no I/O, no database, no clock. All money is integer minor units.
 *
 * Proration is CUMULATIVE: the share of a line total for refunding q units when `already`
 * units were refunded before is `round(total*(already+q)/Q) − round(total*already/Q)`.
 * Because every refund is the difference of two cumulative values, any sequence of partial
 * refunds telescopes to exactly `total` — no cent drifts across refunds.
 *
 * Rounding is half-up (toward +∞, the same as `Math.round`/`applyBps` in `@/lib/money`) and is
 * computed exactly with BigInt, so quantities × amounts beyond 2^53 stay correct.
 *
 * Decisions where Appendix E is silent or ambiguous (merchant-expected behaviour):
 * - Order-level (ORDER-class) allocation parts use the allocation's stored `refundedAmount`
 *   (`part = round(allocated*(already+q)/Q) − refundedAmount`), exactly as the spec says, clamped
 *   to [0, allocated − refundedAmount]. Rounding each allocation on its own can drift from the
 *   line when several allocations (nearly) use up the line, e.g. $10 × 3 with two $5 order
 *   discounts refunded one unit at a time gives line subtotals 0, 1, 0 and leaves one allocation
 *   at 499/500 for good. So the step's total part is kept within [floor, ceiling]:
 *   ceiling = the line share (the subtotal never goes negative); floor = what the allocations still
 *   owe minus the line money left after this refund (the refunded line money never exceeds what the
 *   customer paid, and the last units always restore every allocation). Parts above the ceiling are
 *   trimmed from the highest applicationIndex; parts below the floor are topped up from the lowest.
 *   When the spec's parts already fit (every realistic line) they are used unchanged.
 * - Shipping tax is prorated cumulatively from the stored shipping `TaxLine.price` for both
 *   `fullRefund` and a custom `amount` (base = original discounted shipping =
 *   currentDiscountedPrice + alreadyRefunded). This equals "amount × rate" up to one minor unit
 *   of rounding, but never refunds more tax than was charged across several partial shipping
 *   refunds and refunds no tax on shipping that was not taxed (Appendix H: refund tax is
 *   prorated from stored tax, never recomputed). `ratePpm` is accepted for display only.
 * - A custom shipping `amount` on an order with several shipping lines is split across them in
 *   proportion to their remaining (current) price, largest-remainder, via `splitProportionally`.
 * - `taxesIncluded` orders: prices already contain the tax, so `total = subtotal` and `tax` only
 *   reports the included portion (otherwise tax would be refunded twice).
 * - Request problems (unknown/duplicate line, bad quantity, bad shipping amount) are returned as
 *   `errors`; the offending line/shipping part is left out of the totals so a preview can still
 *   show the valid parts. Callers must refuse to create a refund while `errors` is non-empty.
 *   Zero-quantity lines are skipped silently (admin forms send every line, most at 0).
 * - Validation messages are shown to merchants as-is, so they never contain internal ids or raw
 *   minor-unit amounts (the engine has no currency to format them); ids stay on the error object.
 * - Refund money is split across parent transactions gift cards first (Shopify's suggested split
 *   "tries to refund the gift card in full first"), then stripe/manual, newest capture first.
 * - Corrupt order data is a programmer error and throws: non-integer money or quantities throw a
 *   TypeError, negative counters or money throw a RangeError (a negative refundedQuantity, for
 *   example, would otherwise let more units than were bought be refunded). A negative
 *   `currentDiscountedPrice` on shipping is tolerated and treated as nothing left to refund.
 */
import { splitProportionally } from "@/lib/money";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A tax line stored on an order line item (its `price` is the tax charged for the whole line). */
export interface RefundTaxLineInput {
  price: number;
  ratePpm?: number;
}

/** An ORDER-class discount allocation on a line (`DiscountAllocation`). */
export interface OrderLevelAllocationInput {
  applicationIndex: number;
  allocatedAmount: number;
  refundedAmount: number;
}

/** The refund-relevant slice of an order `LineItem`. */
export interface RefundableLineItem {
  id: string;
  /** Original quantity Q. */
  quantity: number;
  /** quantity − refundedQuantity (what can still be refunded). */
  currentQuantity: number;
  /** Units refunded by earlier refunds ("already"). */
  refundedQuantity: number;
  /** Line total after PRODUCT-class discounts only. */
  discountedTotal: number;
  taxLines: RefundTaxLineInput[];
  orderLevelAllocations: OrderLevelAllocationInput[];
}

/** A tax line stored on a shipping line. */
export interface RefundShippingTaxLineInput {
  price: number;
  /** Informational; the refund tax is prorated from `price`, never recomputed from the rate. */
  ratePpm?: number;
}

/** The refund-relevant slice of an order `ShippingLine`. */
export interface RefundableShippingLine {
  id: string;
  /** Shipping still refundable (discountedPrice minus earlier shipping refunds). */
  currentDiscountedPrice: number;
  taxLines: RefundShippingTaxLineInput[];
  /** Shipping subtotal already refunded by earlier refunds. */
  alreadyRefunded: number;
}

/** Order state the suggestion is computed from. */
export interface RefundOrderState {
  lineItems: RefundableLineItem[];
  shippingLines: RefundableShippingLine[];
  /** Σ SUCCESS SALE/CAPTURE amounts. */
  totalReceived: number;
  /** Σ SUCCESS REFUND amounts. */
  totalRefunded: number;
  /** Prices include tax (Store.taxesIncluded at order time). Defaults to false. */
  taxesIncluded?: boolean;
}

/** One requested refund line. */
export interface RefundLineRequest {
  lineItemId: string;
  quantity: number;
}

/**
 * Shipping part of the request: refund everything left, a custom amount, or nothing.
 * Mirrors Shopify's RefundShippingInput: `fullRefund: true` wins over `amount`;
 * `{ fullRefund: false }` without an amount means no shipping refund.
 */
export type ShippingRefundRequest = { fullRefund: true } | { fullRefund?: false; amount?: number | null } | null;

/** The merchant's refund request. */
export interface RefundRequest {
  refundLineItems: RefundLineRequest[];
  shipping?: ShippingRefundRequest;
}

/** How one ORDER-class allocation moves because of this refund. */
export interface RefundAllocationUpdate {
  applicationIndex: number;
  /** Order-level discount given back with this refund (subtracted from the line share). */
  amount: number;
  /** The allocation's `refundedAmount` after this refund (persist this). */
  refundedAmount: number;
}

/** Suggested money for one refunded line. */
export interface SuggestedRefundLine {
  lineItemId: string;
  quantity: number;
  /** Share of `discountedTotal` (after PRODUCT-class discounts, before ORDER-class ones). */
  discountedSubtotal: number;
  /** Σ allocation amounts (ORDER-class discount share). */
  orderLevelDiscount: number;
  /** discountedSubtotal − orderLevelDiscount; authoritative line refund amount (pre-tax unless taxesIncluded). */
  subtotal: number;
  /** subtotal / quantity rounded half-up; display value for RefundLineItem.price. */
  price: number;
  totalTax: number;
  /** Sorted by applicationIndex. */
  allocations: RefundAllocationUpdate[];
}

/** Suggested money for one shipping line (only lines with something to refund are listed). */
export interface SuggestedRefundShippingLine {
  shippingLineId: string;
  subtotal: number;
  tax: number;
}

/** Shipping part of the suggestion. */
export interface SuggestedRefundShipping {
  lines: SuggestedRefundShippingLine[];
  subtotal: number;
  tax: number;
  /** Σ currentDiscountedPrice — the most shipping that can still be refunded. */
  maximumRefundable: number;
}

/** Machine-readable reasons a request is invalid. */
export type RefundErrorCode =
  | "UNKNOWN_LINE_ITEM"
  | "DUPLICATE_LINE_ITEM"
  | "NEGATIVE_QUANTITY"
  | "NON_INTEGER_QUANTITY"
  | "QUANTITY_EXCEEDS_REFUNDABLE"
  | "NEGATIVE_SHIPPING_AMOUNT"
  | "NON_INTEGER_SHIPPING_AMOUNT"
  | "SHIPPING_EXCEEDS_REFUNDABLE";

/** A validation problem with the request. */
export interface RefundValidationError {
  code: RefundErrorCode;
  field: "refundLineItems" | "shipping";
  message: string;
  /** Position in `refundLineItems` (line errors only). */
  index?: number;
  lineItemId?: string;
}

/** Result of {@link suggestRefund}. */
export interface SuggestedRefund {
  lineItems: SuggestedRefundLine[];
  shipping: SuggestedRefundShipping;
  /** Σ line subtotals + shipping subtotal. */
  subtotal: number;
  /** Σ line tax + shipping tax (the included portion when taxesIncluded). */
  tax: number;
  /** Σ ORDER-class discount given back across lines. */
  orderLevelDiscount: number;
  /** subtotal + tax (or subtotal when taxesIncluded), before the maxRefundable cap. */
  uncappedTotal: number;
  /** min(uncappedTotal, maxRefundable). */
  total: number;
  /** max(0, totalReceived − totalRefunded). */
  maxRefundable: number;
  errors: RefundValidationError[];
}

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

const BIG_ZERO = BigInt(0);
const BIG_ONE = BigInt(1);
const BIG_TWO = BigInt(2);

/** round(value × numerator / denominator), half-up, exact for any safe integers (denominator > 0). */
function roundMulDiv(value: number, numerator: number, denominator: number): number {
  const den = BigInt(denominator);
  const n = BIG_TWO * BigInt(value) * BigInt(numerator) + den;
  const d = BIG_TWO * den;
  const q = n / d; // BigInt division truncates toward zero; convert to floor below
  return Number(n % d !== BIG_ZERO && n < BIG_ZERO ? q - BIG_ONE : q);
}

/**
 * Cumulative share of `total` for `quantity` more units out of `totalQuantity`, after `already` units.
 * Throws a RangeError for negative units or when already + quantity exceeds totalQuantity (that would
 * share more than `total`); sharing 0 units is always 0.
 */
export function cumulativeShare(total: number, already: number, quantity: number, totalQuantity: number): number {
  if (quantity === 0) return 0;
  if (already < 0 || quantity < 0 || already + quantity > totalQuantity) {
    throw new RangeError(`Cannot share ${quantity} more of ${totalQuantity} units after ${already}`);
  }
  return roundMulDiv(total, already + quantity, totalQuantity) - roundMulDiv(total, already, totalQuantity);
}

/** Sum of a list of integers. */
function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

/** Throw when order data is not a safe integer (money and quantities must be integer minor units). */
function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${label} must be a safe integer, got ${String(value)}`);
}

/** Throw when order data is not a non-negative safe integer (counters and stored money never go below 0). */
function assertNonNegative(value: number, label: string): void {
  assertInteger(value, label);
  if (value < 0) throw new RangeError(`${label} must not be negative, got ${String(value)}`);
}

/** Validate that every number in the order state is an integer and every counter/amount is non-negative. */
function assertOrderState(order: RefundOrderState): void {
  assertNonNegative(order.totalReceived, "totalReceived");
  assertNonNegative(order.totalRefunded, "totalRefunded");
  for (const li of order.lineItems) {
    const at = `lineItems[${li.id}]`;
    assertNonNegative(li.quantity, `${at}.quantity`);
    assertNonNegative(li.currentQuantity, `${at}.currentQuantity`);
    assertNonNegative(li.refundedQuantity, `${at}.refundedQuantity`);
    assertNonNegative(li.discountedTotal, `${at}.discountedTotal`);
    li.taxLines.forEach((t, i) => assertNonNegative(t.price, `${at}.taxLines[${i}].price`));
    li.orderLevelAllocations.forEach((a, i) => {
      assertNonNegative(a.allocatedAmount, `${at}.orderLevelAllocations[${i}].allocatedAmount`);
      assertNonNegative(a.refundedAmount, `${at}.orderLevelAllocations[${i}].refundedAmount`);
    });
  }
  for (const sl of order.shippingLines) {
    const at = `shippingLines[${sl.id}]`;
    assertInteger(sl.currentDiscountedPrice, `${at}.currentDiscountedPrice`);
    assertNonNegative(sl.alreadyRefunded, `${at}.alreadyRefunded`);
    sl.taxLines.forEach((t, i) => assertNonNegative(t.price, `${at}.taxLines[${i}].price`));
  }
}

// ---------------------------------------------------------------------------
// Line items
// ---------------------------------------------------------------------------

/** Units of a line that can still be refunded (the stricter of the two stored counters). */
function refundableQuantity(li: RefundableLineItem): number {
  return Math.max(0, Math.min(li.currentQuantity, li.quantity - li.refundedQuantity));
}

/** Bounds for the total ORDER-class discount given back by one refund of one line. */
interface AllocationBounds {
  /** The line share of this refund: more discount would make the line subtotal negative. */
  ceiling: number;
  /** Line money still unrefunded after this refund (discountedTotal − cumulative line share). */
  lineLeftAfter: number;
}

/** Move `parts` so they sum to `total`: trim from the last application first, top up (within outstanding) from the first. */
function adjustParts(parts: number[], outstanding: number[], total: number): number[] {
  const out = [...parts];
  let delta = total - sum(out);
  for (let i = out.length - 1; i >= 0 && delta < 0; i--) {
    const cut = Math.min(out[i], -delta);
    out[i] -= cut;
    delta += cut;
  }
  for (let i = 0; i < out.length && delta > 0; i++) {
    const add = Math.min(outstanding[i] - out[i], delta);
    out[i] += add;
    delta -= add;
  }
  return out;
}

/**
 * Prorate ORDER-class allocations for a refund reaching `refundedAfter` of `totalQuantity` units.
 * Spec part per allocation, clamped to its outstanding amount; the total is then kept within
 * [floor, ceiling] (see the module header) so the line never drifts from its allocations.
 */
function refundAllocations(
  allocations: OrderLevelAllocationInput[],
  refundedAfter: number,
  totalQuantity: number,
  bounds: AllocationBounds,
): RefundAllocationUpdate[] {
  const sorted = [...allocations].sort((a, b) => a.applicationIndex - b.applicationIndex);
  const outstanding = sorted.map((a) => Math.max(0, a.allocatedAmount - a.refundedAmount));
  const wanted = sorted.map((a, i) => {
    const target = totalQuantity > 0 ? roundMulDiv(a.allocatedAmount, refundedAfter, totalQuantity) : 0;
    return Math.min(Math.max(0, target - a.refundedAmount), outstanding[i]);
  });
  const ceiling = Math.max(0, bounds.ceiling);
  const floor = Math.min(ceiling, Math.max(0, sum(outstanding) - Math.max(0, bounds.lineLeftAfter)));
  const parts = adjustParts(wanted, outstanding, Math.min(Math.max(sum(wanted), floor), ceiling));
  return sorted.map((a, i) => ({
    applicationIndex: a.applicationIndex,
    amount: parts[i],
    refundedAmount: a.refundedAmount + parts[i],
  }));
}

/** Suggested money for refunding `quantity` (> 0, already validated) units of one line. */
function refundLine(li: RefundableLineItem, quantity: number): SuggestedRefundLine {
  const already = li.refundedQuantity;
  const refundedAfter = already + quantity;
  const discountedSubtotal = cumulativeShare(li.discountedTotal, already, quantity, li.quantity);
  const totalTax = sum(li.taxLines.map((t) => cumulativeShare(t.price, already, quantity, li.quantity)));
  const lineLeftAfter = li.quantity > 0 ? li.discountedTotal - roundMulDiv(li.discountedTotal, refundedAfter, li.quantity) : 0;
  const allocations = refundAllocations(li.orderLevelAllocations, refundedAfter, li.quantity, {
    ceiling: discountedSubtotal,
    lineLeftAfter,
  });
  const orderLevelDiscount = sum(allocations.map((a) => a.amount));
  const subtotal = discountedSubtotal - orderLevelDiscount;
  return {
    lineItemId: li.id,
    quantity,
    discountedSubtotal,
    orderLevelDiscount,
    subtotal,
    price: roundMulDiv(subtotal, 1, quantity),
    totalTax,
    allocations,
  };
}

/** Validate one requested line; returns an error or null when it is fine. */
function validateLine(
  rl: RefundLineRequest,
  index: number,
  li: RefundableLineItem | undefined,
  seen: Set<string>,
): RefundValidationError | null {
  const base = { field: "refundLineItems" as const, index, lineItemId: rl.lineItemId };
  // Messages are shown to the merchant as-is, so they never contain internal ids (those are on the error).
  if (!li) return { ...base, code: "UNKNOWN_LINE_ITEM", message: "An item in this refund is not on the order" };
  if (seen.has(rl.lineItemId)) {
    return { ...base, code: "DUPLICATE_LINE_ITEM", message: "An item is listed more than once in this refund" };
  }
  if (!Number.isSafeInteger(rl.quantity)) {
    return { ...base, code: "NON_INTEGER_QUANTITY", message: "Refund quantity must be a whole number" };
  }
  if (rl.quantity < 0) return { ...base, code: "NEGATIVE_QUANTITY", message: "Refund quantity cannot be negative" };
  const max = refundableQuantity(li);
  if (rl.quantity > max) {
    return {
      ...base,
      code: "QUANTITY_EXCEEDS_REFUNDABLE",
      message: `Only ${max} of this item can still be refunded`,
    };
  }
  return null;
}

/** Validate and price every requested line; invalid and zero-quantity lines are left out. */
function refundLines(
  order: RefundOrderState,
  requests: RefundLineRequest[],
  errors: RefundValidationError[],
): SuggestedRefundLine[] {
  const byId = new Map(order.lineItems.map((li) => [li.id, li]));
  const seen = new Set<string>();
  const out: SuggestedRefundLine[] = [];
  requests.forEach((rl, index) => {
    const li = byId.get(rl.lineItemId);
    const error = validateLine(rl, index, li, seen);
    if (li) seen.add(rl.lineItemId);
    if (error) errors.push(error);
    else if (li && rl.quantity > 0) out.push(refundLine(li, rl.quantity));
  });
  return out;
}

// ---------------------------------------------------------------------------
// Shipping
// ---------------------------------------------------------------------------

/** Tax to refund for `amount` more shipping on one line, prorated cumulatively from stored tax. */
function shippingTaxShare(sl: RefundableShippingLine, amount: number): number {
  const original = sl.currentDiscountedPrice + sl.alreadyRefunded;
  return sum(sl.taxLines.map((t) => cumulativeShare(t.price, sl.alreadyRefunded, amount, original)));
}

/**
 * Validate a custom shipping amount against what is left; returns an error or null.
 * Messages carry no amounts: the engine has no currency to format minor units with, and the
 * merchant would read "400" as $400. The UI shows `shipping.maximumRefundable`, formatted.
 */
function validateShippingAmount(amount: number, maximumRefundable: number): RefundValidationError | null {
  const field = "shipping" as const;
  if (!Number.isSafeInteger(amount)) {
    return { field, code: "NON_INTEGER_SHIPPING_AMOUNT", message: "Shipping refund must be whole minor units" };
  }
  if (amount < 0) return { field, code: "NEGATIVE_SHIPPING_AMOUNT", message: "Shipping refund cannot be negative" };
  if (amount > maximumRefundable) {
    return {
      field,
      code: "SHIPPING_EXCEEDS_REFUNDABLE",
      message: "Shipping refund is more than the shipping left to refund",
    };
  }
  return null;
}

/** Per-shipping-line refund subtotals requested, or null when nothing (or something invalid) is requested. */
function shippingAmounts(
  lines: RefundableShippingLine[],
  request: ShippingRefundRequest | undefined,
  maximumRefundable: number,
  errors: RefundValidationError[],
): number[] | null {
  if (!request) return null;
  const remaining = lines.map((sl) => Math.max(0, sl.currentDiscountedPrice));
  // Only a literal `true` refunds everything: a stray truthy value (e.g. an unparsed "false" form
  // string) must never trigger a full shipping refund.
  if (request.fullRefund === true) return remaining;
  if (request.amount === undefined || request.amount === null) return null;
  const error = validateShippingAmount(request.amount, maximumRefundable);
  if (error) {
    errors.push(error);
    return null;
  }
  return splitProportionally(request.amount, remaining);
}

/** Suggested shipping refund (subtotal and prorated tax per shipping line). */
function refundShipping(
  lines: RefundableShippingLine[],
  request: ShippingRefundRequest | undefined,
  errors: RefundValidationError[],
): SuggestedRefundShipping {
  const maximumRefundable = sum(lines.map((sl) => Math.max(0, sl.currentDiscountedPrice)));
  const amounts = shippingAmounts(lines, request, maximumRefundable, errors);
  const refunded = amounts
    ? lines
        .map((sl, i) => ({ shippingLineId: sl.id, subtotal: amounts[i], tax: shippingTaxShare(sl, amounts[i]) }))
        .filter((l) => l.subtotal !== 0 || l.tax !== 0)
    : [];
  return {
    lines: refunded,
    subtotal: sum(refunded.map((l) => l.subtotal)),
    tax: sum(refunded.map((l) => l.tax)),
    maximumRefundable,
  };
}

// ---------------------------------------------------------------------------
// suggestRefund
// ---------------------------------------------------------------------------

/** Compute the suggested refund (lines, shipping, totals, validation errors) for a request. Pure. */
export function suggestRefund(order: RefundOrderState, request: RefundRequest): SuggestedRefund {
  assertOrderState(order);
  const errors: RefundValidationError[] = [];
  const lineItems = refundLines(order, request.refundLineItems, errors);
  const shipping = refundShipping(order.shippingLines, request.shipping, errors);

  const subtotal = sum(lineItems.map((l) => l.subtotal)) + shipping.subtotal;
  const tax = sum(lineItems.map((l) => l.totalTax)) + shipping.tax;
  const uncappedTotal = order.taxesIncluded ? subtotal : subtotal + tax;
  const maxRefundable = Math.max(0, order.totalReceived - order.totalRefunded);

  return {
    lineItems,
    shipping,
    subtotal,
    tax,
    orderLevelDiscount: sum(lineItems.map((l) => l.orderLevelDiscount)),
    uncappedTotal,
    total: Math.min(uncappedTotal, maxRefundable),
    maxRefundable,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

/** A capturing transaction (SUCCESS SALE or CAPTURE) the refund can be sent back to. */
export interface RefundParentTransaction {
  id: string;
  /** "stripe" | "manual" | "gift_card" (gift cards are refunded first; any other gateway is treated like stripe/manual). */
  gateway: string;
  /** Captured amount minus what earlier refunds already sent back to it. */
  refundableAmount: number;
  /** When it was captured; newer first. Without dates, later entries in the list count as newer. */
  processedAt?: Date;
}

/** Money assigned to one parent transaction. */
export interface RefundTransactionAllocation {
  parentTransactionId: string;
  gateway: string;
  amount: number;
}

/** Result of {@link distributeRefundAcrossTransactions}. */
export interface RefundDistribution {
  transactions: RefundTransactionAllocation[];
  allocated: number;
  /** Part of the amount no parent could take (> 0 means the refund cannot be sent in full). */
  shortfall: number;
}

/**
 * 0 for gift cards (refunded first), 1 for real-money gateways (stripe, manual, others).
 * Shopify's suggested split "tries to refund the gift card in full first" (Help Center, Refunding orders).
 */
function gatewayRank(gateway: string): number {
  return gateway === "gift_card" ? 0 : 1;
}

/** Capture time in ms, or −∞ when unknown/invalid (unknown sorts as oldest). */
function processedTime(parent: RefundParentTransaction): number {
  const t = parent.processedAt ? parent.processedAt.getTime() : Number.NaN;
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** Sort order: gift_card before stripe/manual, then newest capture first, then later list position first. */
function compareParents(
  a: { parent: RefundParentTransaction; index: number },
  b: { parent: RefundParentTransaction; index: number },
): number {
  const rank = gatewayRank(a.parent.gateway) - gatewayRank(b.parent.gateway);
  if (rank !== 0) return rank;
  const ta = processedTime(a.parent);
  const tb = processedTime(b.parent);
  if (ta !== tb) return tb > ta ? 1 : -1;
  return b.index - a.index;
}

/**
 * Split a refund amount across parent transactions. Order chosen (merchant-expected, as Shopify's
 * suggested refund): gift-card parents first, filled in full, then real-money parents (stripe,
 * manual, any other gateway); within each group the most recent capture first (by `processedAt`,
 * falling back to list position, later = newer). Each parent takes at most its `refundableAmount`;
 * anything left over is the `shortfall`.
 */
export function distributeRefundAcrossTransactions(
  amount: number,
  parents: RefundParentTransaction[],
): RefundDistribution {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError(`Refund amount must be a non-negative integer, got ${String(amount)}`);
  }
  parents.forEach((p) => assertInteger(p.refundableAmount, `parents[${p.id}].refundableAmount`));

  const ordered = parents
    .map((parent, index) => ({ parent, index }))
    .filter(({ parent }) => parent.refundableAmount > 0)
    .sort(compareParents);

  const transactions: RefundTransactionAllocation[] = [];
  let remaining = amount;
  for (const { parent } of ordered) {
    if (remaining === 0) break;
    const take = Math.min(remaining, parent.refundableAmount);
    transactions.push({ parentTransactionId: parent.id, gateway: parent.gateway, amount: take });
    remaining -= take;
  }
  return { transactions, allocated: amount - remaining, shortfall: remaining };
}
