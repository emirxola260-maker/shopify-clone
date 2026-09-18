/**
 * Order status engine — docs/PLAN.md Appendix B (with the payment-transaction rules of Appendices C and E).
 *
 * Pure derivations the order services run after every order write:
 *  - financialAggregates()        payment totals + OrderFinancialStatus from OrderTransaction rows (B.1)
 *  - fulfillmentStatus()          OrderFulfillmentStatus from FulfillmentOrder rows (B.2)
 *  - nextFulfillmentOrderStatus() the FulfillmentOrder transition function (B.2 table)
 *  - orderShouldClose()           whether Order.closedAt should be set
 *  - financialStatusLabel() / fulfillmentStatusLabel()  admin badge text
 *
 * No I/O and no clock: callers pass `now` wherever time matters. Money is integer minor units.
 */

// ---------------------------------------------------------------------------
// Enums (string unions mirroring prisma/schema.prisma; kept local so the engine stays Prisma-free)
// ---------------------------------------------------------------------------

export const ORDER_TRANSACTION_KINDS = ["AUTHORIZATION", "CAPTURE", "SALE", "VOID", "REFUND"] as const;
export type OrderTransactionKind = (typeof ORDER_TRANSACTION_KINDS)[number];

export const ORDER_TRANSACTION_STATUSES = ["PENDING", "SUCCESS", "FAILURE", "ERROR", "AWAITING_RESPONSE", "UNKNOWN"] as const;
export type OrderTransactionStatus = (typeof ORDER_TRANSACTION_STATUSES)[number];

export const ORDER_FINANCIAL_STATUSES = [
  "PENDING",
  "AUTHORIZED",
  "PARTIALLY_PAID",
  "PAID",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
  "VOIDED",
] as const;
export type OrderFinancialStatus = (typeof ORDER_FINANCIAL_STATUSES)[number];

export const ORDER_FULFILLMENT_STATUSES = ["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "ON_HOLD", "SCHEDULED"] as const;
export type OrderFulfillmentStatus = (typeof ORDER_FULFILLMENT_STATUSES)[number];

export const FULFILLMENT_ORDER_STATUSES = [
  "OPEN",
  "IN_PROGRESS",
  "SCHEDULED",
  "ON_HOLD",
  "INCOMPLETE",
  "CLOSED",
  "CANCELLED",
] as const;
export type FulfillmentOrderStatus = (typeof FULFILLMENT_ORDER_STATUSES)[number];

export const FULFILLMENT_ORDER_EVENTS = [
  "FULFILL_PARTIAL", // a fulfillment covers part of the FO's remaining units
  "FULFILL_ALL", // a fulfillment covers all of the FO's remaining units
  "HOLD", // a FulfillmentHold row was added
  "RELEASE_HOLD", // a FulfillmentHold row was released
  "CANCEL_FULFILLMENT", // a fulfillment on this FO was cancelled and its quantities restored
  "CANCEL_ORDER", // the order was cancelled
  "SCHEDULE_DUE", // fulfillAt reached (job) or "fulfill now"
  "REMOVE_UNFULFILLED", // refunds/cancellations brought the FO's remaining quantity to 0
] as const;
export type FulfillmentOrderEvent = (typeof FULFILLMENT_ORDER_EVENTS)[number];

/**
 * The reasons staff may hold a shipment for by hand — three of `FulfillmentHoldReason`'s five
 * (prisma/schema.prisma), mirrored here like the statuses above so the engine stays Prisma-free.
 *
 * The other two belong to machinery: the order writer places AWAITING_PAYMENT on a held unpaid
 * order and INVENTORY_OUT_OF_STOCK when a paid order oversold a DENY line, and marking the order as
 * paid is what clears the first. A hold staff wrote under one of those reasons would be released by
 * a payment nobody connected it to, so the hold service accepts only these three.
 */
export const MANUAL_FULFILLMENT_HOLD_REASONS = ["INCORRECT_ADDRESS", "HIGH_RISK_OF_FRAUD", "OTHER"] as const;
export type ManualFulfillmentHoldReason = (typeof MANUAL_FULFILLMENT_HOLD_REASONS)[number];

/** True for a hold reason staff may place themselves (see MANUAL_FULFILLMENT_HOLD_REASONS). */
export function isManualHoldReason(reason: string): reason is ManualFulfillmentHoldReason {
  return isOneOf(MANUAL_FULFILLMENT_HOLD_REASONS, reason);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type OrderStatusErrorCode = "ILLEGAL_TRANSITION" | "INVALID_INPUT";

/** Base class of every error thrown by the order-status engine. */
export class OrderStatusError extends Error {
  readonly code: OrderStatusErrorCode;
  constructor(code: OrderStatusErrorCode, message: string) {
    super(message);
    this.name = "OrderStatusError";
    this.code = code;
  }
}

/** Input breaks an engine invariant (non-integer money, negative quantity, unknown enum value, bad date). */
export class OrderStatusInputError extends OrderStatusError {
  constructor(message: string) {
    super("INVALID_INPUT", message);
    this.name = "OrderStatusInputError";
  }
}

/** The event is not allowed from the fulfillment order's current status (or on a cancelled order). */
export class IllegalFulfillmentOrderTransitionError extends OrderStatusError {
  readonly from: FulfillmentOrderStatus;
  readonly event: FulfillmentOrderEvent;
  constructor(from: FulfillmentOrderStatus, event: FulfillmentOrderEvent, reason?: string) {
    super("ILLEGAL_TRANSITION", `Cannot apply ${event} to a fulfillment order that is ${from}${reason ? ` (${reason})` : ""}`);
    this.name = "IllegalFulfillmentOrderTransitionError";
    this.from = from;
    this.event = event;
  }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/** Type guard: `value` is one of the literal strings in `list`. */
function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

/** Throws unless `value` is an integer in [0, MAX_SAFE_INTEGER]. */
function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new OrderStatusInputError(`${label} must be a non-negative integer, got ${String(value)}`);
  }
}

/** a + b, throwing instead of silently losing integer precision. */
function addSafe(a: number, b: number, label: string): number {
  const total = a + b;
  if (!Number.isSafeInteger(total)) throw new OrderStatusInputError(`${label} exceeds Number.MAX_SAFE_INTEGER`);
  return total;
}

/** Sum of already-validated integers, overflow-checked. */
function sumSafe(values: readonly number[], label: string): number {
  return values.reduce((acc, v) => addSafe(acc, v, label), 0);
}

/** Epoch milliseconds of a valid Date; throws on Invalid Date or non-Date values. */
function timeOf(date: Date, label: string): number {
  const ms = date instanceof Date ? date.getTime() : Number.NaN;
  if (!Number.isFinite(ms)) throw new OrderStatusInputError(`${label} is not a valid date`);
  return ms;
}

/**
 * Throws when an optional date is present but not a valid Date. Review fix: dates are checked whenever they are
 * given, not only on the branch that reads them, so the same bad input cannot pass on one path and throw on another.
 */
function assertOptionalDate(date: Date | null | undefined, label: string): void {
  if (date != null) timeOf(date, label);
}

/** True when `date` is strictly after `now`; a null date is never in the future. */
function isFuture(date: Date | null | undefined, now: Date | undefined): boolean {
  if (date == null) return false;
  if (now === undefined) throw new OrderStatusInputError("`now` is required when fulfillAt is set");
  return timeOf(date, "fulfillAt") > timeOf(now, "now");
}

// ---------------------------------------------------------------------------
// B.1 — financial aggregates
// ---------------------------------------------------------------------------

/** One OrderTransaction row, as far as payment aggregates are concerned. */
export interface PaymentTransactionInput {
  id: string;
  kind: OrderTransactionKind;
  status: OrderTransactionStatus;
  /** Positive-or-zero integer minor units. */
  amount: number;
  parentTransactionId: string | null;
  /** AUTHORIZATION rows only; with `now`, a lapsed authorization counts as expired. */
  authorizationExpiresAt?: Date | null;
}

/** The order totals the derivation compares payments against. */
export interface FinancialTotalsInput {
  /** Order.totalPrice (at creation) — the PAID threshold of a cancelled order; a 0 here marks a free order. */
  totalPrice: number;
  /** Order.currentTotalPrice (after refunds/removals) — the outstanding base and the PAID threshold of an open order. */
  currentTotalPrice: number;
  /** Order.cancelledAt != null. */
  cancelled: boolean;
}

/** Values written back to the Order row by recomputeFinancialAggregates. */
export interface FinancialAggregates {
  totalReceived: number;
  totalRefunded: number;
  totalCapturable: number;
  netPayment: number;
  totalOutstanding: number;
  financialStatus: OrderFinancialStatus;
}

interface AuthorizationSummary {
  totalCapturable: number;
  anyVoidedOrExpired: boolean;
}

/** Throws when a transaction row carries an unknown enum value or a non-integer/negative amount. */
function assertTransaction(t: PaymentTransactionInput): void {
  if (!isOneOf(ORDER_TRANSACTION_KINDS, t.kind)) {
    throw new OrderStatusInputError(`transaction ${t.id}: unknown kind ${String(t.kind)}`);
  }
  if (!isOneOf(ORDER_TRANSACTION_STATUSES, t.status)) {
    throw new OrderStatusInputError(`transaction ${t.id}: unknown status ${String(t.status)}`);
  }
  assertNonNegativeInteger(t.amount, `transaction ${t.id} amount`);
  assertOptionalDate(t.authorizationExpiresAt, `transaction ${t.id} authorizationExpiresAt`);
}

/**
 * Throws when two rows share an id. Review fix: a row passed twice (e.g. `[...order.transactions, created]` after
 * re-reading rows that already include `created`) was silently double-counted, turning a half-paid order into PAID.
 */
function assertUniqueTransactionIds(transactions: readonly PaymentTransactionInput[]): void {
  const seen = new Set<string>();
  for (const t of transactions) {
    if (seen.has(t.id)) throw new OrderStatusInputError(`transaction ${t.id} appears more than once`);
    seen.add(t.id);
  }
}

/** Throws when the order totals are not non-negative integers. */
function assertTotals(totals: FinancialTotalsInput): void {
  assertNonNegativeInteger(totals.totalPrice, "totalPrice");
  assertNonNegativeInteger(totals.currentTotalPrice, "currentTotalPrice");
}

/** Σ amount of the given kinds (callers pass SUCCESS rows only). */
function sumOfKinds(rows: readonly PaymentTransactionInput[], kinds: readonly OrderTransactionKind[], label: string): number {
  return sumSafe(rows.filter((t) => kinds.includes(t.kind)).map((t) => t.amount), label);
}

/** An authorization is expired once `now >= authorizationExpiresAt` (only when both are known). */
function isAuthorizationExpired(auth: PaymentTransactionInput, nowMs: number | null): boolean {
  if (nowMs === null || auth.authorizationExpiresAt == null) return false;
  return nowMs >= timeOf(auth.authorizationExpiresAt, `transaction ${auth.id} authorizationExpiresAt`);
}

/**
 * Capturable money left on SUCCESS authorizations, and whether any authorization was voided/expired.
 *
 * Decisions (spec: "Σ SUCCESS AUTHORIZATION − Σ its children (CAPTURE | VOID)"):
 *  - Only SUCCESS children count; a pending/failed capture or void leaves the authorization capturable.
 *  - A SUCCESS VOID releases the authorization's whole remainder, whatever amount it records (Stripe cancels the
 *    entire PaymentIntent; a VOID recorded with amount 0 must not leave money "capturable"). Recording a VOID for
 *    the released remainder is also how a final partial capture (`final_capture: true`) is represented.
 *  - Each authorization's remainder is clamped at 0, so an over-captured authorization never eats into another's.
 *  - An expired authorization (see isAuthorizationExpired) has nothing capturable left.
 *  - VOID only ever targets authorizations in this system (paymentIntents.cancel), so any SUCCESS VOID means
 *    "an authorization was voided" for the VOIDED branch, even when its parent row is not in the list.
 */
function summarizeAuthorizations(succeeded: readonly PaymentTransactionInput[], nowMs: number | null): AuthorizationSummary {
  const captured = new Map<string, number>();
  const voided = new Set<string>();
  for (const t of succeeded) {
    if (!t.parentTransactionId) continue;
    const parentId = t.parentTransactionId;
    if (t.kind === "CAPTURE") captured.set(parentId, addSafe(captured.get(parentId) ?? 0, t.amount, "captured"));
    if (t.kind === "VOID") voided.add(parentId);
  }
  let totalCapturable = 0;
  let anyExpired = false;
  for (const auth of succeeded) {
    if (auth.kind !== "AUTHORIZATION") continue;
    const expired = isAuthorizationExpired(auth, nowMs);
    anyExpired = anyExpired || expired;
    if (expired || voided.has(auth.id)) continue;
    totalCapturable = addSafe(totalCapturable, Math.max(0, auth.amount - (captured.get(auth.id) ?? 0)), "totalCapturable");
  }
  return { totalCapturable, anyVoidedOrExpired: anyExpired || succeeded.some((t) => t.kind === "VOID") };
}

/**
 * Status when no money has been received or refunded (the spec's first branch).
 *
 * Decision: a zero-total order (100% discount, free items) is PAID — Shopify reports free orders as paid, and the
 * spec's literal branch would leave it PENDING forever with nothing to collect. It stays PAID on cancel, matching
 * the spec's "PAID + cancel without refund → PAID" row. This rule sits after AUTHORIZED/VOIDED, which cannot
 * occur on a zero-total order anyway.
 */
function unpaidFinancialStatus(auth: AuthorizationSummary, totals: FinancialTotalsInput): OrderFinancialStatus {
  if (auth.totalCapturable > 0) return "AUTHORIZED";
  if (auth.anyVoidedOrExpired) return "VOIDED";
  if (totals.totalPrice === 0) return "PAID";
  if (totals.cancelled) return "VOIDED";
  return "PENDING";
}

/**
 * What the customer has to have paid for the order to count as PAID (spec: `received >= totalPrice`).
 *
 * Review fix (decision): on an open order the threshold is currentTotalPrice, so that — while nothing was refunded —
 * PAID ⟺ totalOutstanding == 0. currentTotalPrice differs from totalPrice before any refund only when lines were
 * removed without moving money (the refund screen on an unpaid/authorized order: maxRefundable is 0) or, later, when
 * an order edit changes the total. With the literal totalPrice such an order, once the reduced total was paid, read
 * "Partially paid" with nothing outstanding and sat in the Unpaid tab forever; Shopify shows it as Paid (and an
 * order edited upwards as Partially paid until the new balance is received).
 *
 * A cancelled order keeps the original totalPrice: the cancel flow zeroes currentTotalPrice, and cancelling without
 * a refund must not move the status (spec row "PAID + cancel without refund → PAID"; a deposit-only order stays
 * Partially paid instead of turning Paid).
 */
function paidThreshold(totals: FinancialTotalsInput): number {
  return totals.cancelled ? totals.totalPrice : totals.currentTotalPrice;
}

/** The B.1 status ladder: unpaid → paid → refunded. */
function deriveFinancialStatus(
  received: number,
  refunded: number,
  auth: AuthorizationSummary,
  totals: FinancialTotalsInput,
): OrderFinancialStatus {
  if (received === 0 && refunded === 0) return unpaidFinancialStatus(auth, totals);
  if (refunded === 0) return received >= paidThreshold(totals) ? "PAID" : "PARTIALLY_PAID";
  return refunded >= received ? "REFUNDED" : "PARTIALLY_REFUNDED";
}

/**
 * Derive Order.totalReceived/totalRefunded/totalCapturable/netPayment/totalOutstanding/financialStatus from
 * the order's transactions (Appendix B.1). Only SUCCESS rows move money. Pass `now` to treat authorizations past
 * `authorizationExpiresAt` as expired; without it expiry is ignored (a Stripe `payment_intent.canceled` VOID row
 * still marks them voided).
 *
 * totalOutstanding follows the spec literally — max(0, currentTotalPrice − netPayment) — also for cancelled
 * orders; the cancel/refund flow is what lowers currentTotalPrice. PAID vs PARTIALLY_PAID compares against
 * currentTotalPrice on open orders and totalPrice on cancelled ones (see paidThreshold).
 */
export function financialAggregates(
  transactions: readonly PaymentTransactionInput[],
  totals: FinancialTotalsInput,
  now?: Date,
): FinancialAggregates {
  assertTotals(totals);
  transactions.forEach(assertTransaction);
  assertUniqueTransactionIds(transactions);
  const nowMs = now === undefined ? null : timeOf(now, "now");
  const succeeded = transactions.filter((t) => t.status === "SUCCESS");
  const totalReceived = sumOfKinds(succeeded, ["SALE", "CAPTURE"], "totalReceived");
  const totalRefunded = sumOfKinds(succeeded, ["REFUND"], "totalRefunded");
  const auth = summarizeAuthorizations(succeeded, nowMs);
  const netPayment = totalReceived - totalRefunded;
  const totalOutstanding = Math.max(0, addSafe(totals.currentTotalPrice, -netPayment, "totalOutstanding"));
  return {
    totalReceived,
    totalRefunded,
    totalCapturable: auth.totalCapturable,
    netPayment,
    totalOutstanding,
    financialStatus: deriveFinancialStatus(totalReceived, totalRefunded, auth, totals),
  };
}

// ---------------------------------------------------------------------------
// B.2 — order fulfillment status
// ---------------------------------------------------------------------------

/** One FulfillmentOrder row with its line items' remaining quantities. */
export interface FulfillmentOrderSnapshot {
  status: FulfillmentOrderStatus;
  lineItems: readonly { remainingQuantity: number }[];
}

/** One order LineItem, as far as fulfillment status is concerned. */
export interface FulfilledLineSnapshot {
  fulfilledQuantity: number;
}

/** True for every fulfillment order status except CLOSED and CANCELLED (the spec's "open" FOs). */
export function isOpenFulfillmentOrderStatus(status: FulfillmentOrderStatus): boolean {
  return status !== "CLOSED" && status !== "CANCELLED";
}

/** Throws on an unknown fulfillment order status. */
function assertFulfillmentOrderStatus(status: FulfillmentOrderStatus): void {
  if (!isOneOf(FULFILLMENT_ORDER_STATUSES, status)) {
    throw new OrderStatusInputError(`unknown fulfillment order status ${String(status)}`);
  }
}

/** Throws on an unknown order fulfillment status. */
function assertOrderFulfillmentStatus(status: OrderFulfillmentStatus): void {
  if (!isOneOf(ORDER_FULFILLMENT_STATUSES, status)) {
    throw new OrderStatusInputError(`unknown order fulfillment status ${String(status)}`);
  }
}

/** Throws on an unknown status or a non-integer/negative remaining quantity. */
function assertFulfillmentOrder(fo: FulfillmentOrderSnapshot): void {
  assertFulfillmentOrderStatus(fo.status);
  fo.lineItems.forEach((li) => assertNonNegativeInteger(li.remainingQuantity, "remainingQuantity"));
}

/**
 * Derive Order.fulfillmentStatus (Appendix B.2): FULFILLED when nothing remains on open FOs and something was
 * fulfilled; PARTIALLY_FULFILLED when something was fulfilled; ON_HOLD / SCHEDULED when every open FO is;
 * otherwise UNFULFILLED (cancelled orders included). INCOMPLETE FOs count as open.
 */
export function fulfillmentStatus(
  fulfillmentOrders: readonly FulfillmentOrderSnapshot[],
  lineItems: readonly FulfilledLineSnapshot[],
): OrderFulfillmentStatus {
  fulfillmentOrders.forEach(assertFulfillmentOrder);
  lineItems.forEach((li) => assertNonNegativeInteger(li.fulfilledQuantity, "fulfilledQuantity"));
  const open = fulfillmentOrders.filter((fo) => isOpenFulfillmentOrderStatus(fo.status));
  const remaining = sumSafe(open.flatMap((fo) => fo.lineItems.map((li) => li.remainingQuantity)), "remaining quantity");
  const fulfilled = sumSafe(lineItems.map((li) => li.fulfilledQuantity), "fulfilled quantity");
  if (remaining === 0 && fulfilled > 0) return "FULFILLED";
  if (fulfilled > 0) return "PARTIALLY_FULFILLED";
  if (open.length > 0 && open.every((fo) => fo.status === "ON_HOLD")) return "ON_HOLD";
  if (open.length > 0 && open.every((fo) => fo.status === "SCHEDULED")) return "SCHEDULED";
  return "UNFULFILLED";
}

// ---------------------------------------------------------------------------
// Fulfillment-order transitions (B.2 table)
// ---------------------------------------------------------------------------

/** Facts about the FO *after* the triggering write, needed by the branching transitions. */
export interface FulfillmentOrderTransitionContext {
  /**
   * RELEASE_HOLD / CANCEL_FULFILLMENT: unreleased holds still on the FO after the write (default 0 — none left).
   * An FO that becomes fulfillable again while holds remain goes back to ON_HOLD.
   */
  activeHoldsAfter?: number;
  /** RELEASE_HOLD / CANCEL_FULFILLMENT: the FO still has at least one non-cancelled fulfillment (default false). */
  hasFulfillments?: boolean;
  /** RELEASE_HOLD: the FO's fulfillAt; still in the future → back to SCHEDULED. */
  fulfillAt?: Date | null;
  /** Current time; required whenever `fulfillAt` decides the result. */
  now?: Date;
  /**
   * Order.cancelledAt != null (default false). A cancelled order's fulfillment orders are frozen: every event but
   * CANCEL_ORDER is illegal. Without it, cancelling a fulfillment on a CLOSED FO of a cancelled order reopened the FO
   * (the order read Unfulfilled and stock was re-committed for an order that will never ship), and a scheduled-
   * fulfillment job racing the cancel could open a FO the cancel had just frozen. Shopify cannot un-cancel an order.
   */
  orderCancelled?: boolean;
}

const FULFILLABLE_FO_STATUSES: readonly FulfillmentOrderStatus[] = ["OPEN", "IN_PROGRESS"];
const OPEN_FO_STATUSES: readonly FulfillmentOrderStatus[] = FULFILLMENT_ORDER_STATUSES.filter(isOpenFulfillmentOrderStatus);

/**
 * The statuses each event may be applied to (the legality half of the B.2 table; the switch in
 * nextFulfillmentOrderStatus computes the target).
 */
const EVENT_SOURCES: Readonly<Record<FulfillmentOrderEvent, readonly FulfillmentOrderStatus[]>> = {
  FULFILL_PARTIAL: FULFILLABLE_FO_STATUSES,
  FULFILL_ALL: FULFILLABLE_FO_STATUSES,
  HOLD: OPEN_FO_STATUSES,
  RELEASE_HOLD: ["ON_HOLD"],
  CANCEL_FULFILLMENT: ["CLOSED", "IN_PROGRESS", "ON_HOLD"],
  CANCEL_ORDER: FULFILLMENT_ORDER_STATUSES,
  SCHEDULE_DUE: ["SCHEDULED"],
  REMOVE_UNFULFILLED: OPEN_FO_STATUSES,
};

/** Throws on an unknown fulfillment order event. */
function assertFulfillmentOrderEvent(event: FulfillmentOrderEvent): void {
  if (!isOneOf(FULFILLMENT_ORDER_EVENTS, event)) {
    throw new OrderStatusInputError(`unknown fulfillment order event ${String(event)}`);
  }
}

/** Throws IllegalFulfillmentOrderTransitionError unless `event` may be applied to `current`. */
function assertTransitionAllowed(
  current: FulfillmentOrderStatus,
  event: FulfillmentOrderEvent,
  context: FulfillmentOrderTransitionContext,
): void {
  if (context.orderCancelled && event !== "CANCEL_ORDER") {
    throw new IllegalFulfillmentOrderTransitionError(current, event, "it belongs to a cancelled order");
  }
  if (!EVENT_SOURCES[event].includes(current)) throw new IllegalFulfillmentOrderTransitionError(current, event);
}

/**
 * Throws when a context field is present but invalid. Review fix: the context is checked on every legal event, not
 * only on the branch that reads a field, so the same bad input cannot pass on one path and throw on another.
 */
function assertTransitionContext(context: FulfillmentOrderTransitionContext): void {
  if (context.activeHoldsAfter != null) assertNonNegativeInteger(context.activeHoldsAfter, "activeHoldsAfter");
  assertOptionalDate(context.fulfillAt, "fulfillAt");
  assertOptionalDate(context.now, "now");
}

/** `activeHoldsAfter` (default 0; validated by assertTransitionContext). */
function activeHoldCount(context: FulfillmentOrderTransitionContext): number {
  return context.activeHoldsAfter ?? 0;
}

/**
 * ON_HOLD → status once a hold is released. Other holds left → ON_HOLD. Otherwise the spec's "OPEN (or SCHEDULED)",
 * refined: an FO that already has fulfillments resumes as IN_PROGRESS (it was partially fulfilled before the hold),
 * one whose fulfillAt is still in the future returns to SCHEDULED, anything else is OPEN.
 */
function statusAfterHoldReleased(context: FulfillmentOrderTransitionContext): FulfillmentOrderStatus {
  if (activeHoldCount(context) > 0) return "ON_HOLD";
  if (context.hasFulfillments) return "IN_PROGRESS";
  return isFuture(context.fulfillAt, context.now) ? "SCHEDULED" : "OPEN";
}

/**
 * Status after a fulfillment on this FO is cancelled. Spec: CLOSED → IN_PROGRESS / OPEN (IN_PROGRESS while another
 * fulfillment remains). Also allowed from IN_PROGRESS (same rule) and ON_HOLD (the hold persists); an FO that is
 * OPEN/SCHEDULED/INCOMPLETE has no fulfillment to cancel and a CANCELLED FO is terminal.
 *
 * Review fix: an FO reopened while it still carries unreleased holds (activeHoldsAfter > 0) returns to ON_HOLD.
 * REMOVE_UNFULFILLED may close a held FO without releasing its hold rows; reopening that FO as OPEN/IN_PROGRESS
 * would let staff fulfil units that are still held (e.g. for fraud). This keeps the invariant that an open FO with an
 * active hold is always ON_HOLD, the same rule RELEASE_HOLD follows.
 */
function statusAfterFulfillmentCancelled(
  current: FulfillmentOrderStatus,
  context: FulfillmentOrderTransitionContext,
): FulfillmentOrderStatus {
  if (current === "ON_HOLD" || activeHoldCount(context) > 0) return "ON_HOLD";
  return context.hasFulfillments ? "IN_PROGRESS" : "OPEN";
}

/**
 * FulfillmentOrder transition function (Appendix B.2). Throws IllegalFulfillmentOrderTransitionError for events the
 * current status does not allow — e.g. fulfilling a CLOSED, CANCELLED, ON_HOLD or SCHEDULED FO — and for every event
 * but CANCEL_ORDER when `context.orderCancelled` is set. Checks run in this order: unknown status/event
 * (OrderStatusInputError), legality (IllegalFulfillmentOrderTransitionError), invalid context (OrderStatusInputError).
 *
 * Decisions beyond the table:
 *  - FULFILL_* only from OPEN / IN_PROGRESS: held FOs must be released and scheduled FOs opened ("fulfill now") first.
 *  - HOLD on an ON_HOLD FO is allowed (Shopify stacks several holds) and stays ON_HOLD.
 *  - REMOVE_UNFULFILLED closes any open FO once its remaining quantity is 0, even when it has fulfillments
 *    (the spec mentions "no fulfillments"; an FO with nothing left to do should not stay IN_PROGRESS forever).
 *  - CANCEL_ORDER leaves CLOSED (already fulfilled) and CANCELLED FOs unchanged instead of throwing, so the
 *    cancel flow can map every FO of the order (also with `orderCancelled`, so re-running it is idempotent).
 *  - CANCEL_FULFILLMENT reopens into ON_HOLD while unreleased holds remain (pass `activeHoldsAfter`).
 *  - A cancelled order's FOs are frozen (pass `orderCancelled`): nothing can reopen, fulfil, hold or schedule them.
 */
export function nextFulfillmentOrderStatus(
  current: FulfillmentOrderStatus,
  event: FulfillmentOrderEvent,
  context: FulfillmentOrderTransitionContext = {},
): FulfillmentOrderStatus {
  assertFulfillmentOrderStatus(current);
  assertFulfillmentOrderEvent(event);
  assertTransitionAllowed(current, event, context);
  assertTransitionContext(context);
  switch (event) {
    case "FULFILL_PARTIAL":
      return "IN_PROGRESS";
    case "FULFILL_ALL":
      return "CLOSED";
    case "HOLD":
      return "ON_HOLD";
    case "RELEASE_HOLD":
      return statusAfterHoldReleased(context);
    case "CANCEL_FULFILLMENT":
      return statusAfterFulfillmentCancelled(current, context);
    case "CANCEL_ORDER":
      return isOpenFulfillmentOrderStatus(current) ? "CANCELLED" : current;
    case "SCHEDULE_DUE":
      return "OPEN";
    case "REMOVE_UNFULFILLED":
      return "CLOSED";
    default:
      throw new OrderStatusInputError(`unknown fulfillment order event ${String(event satisfies never)}`);
  }
}

/**
 * Pick FULFILL_ALL or FULFILL_PARTIAL for a fulfillment of `quantity` units against an FO with
 * `remainingQuantity` units left ("covers all remaining" → FULFILL_ALL). Throws when quantity is 0 or too large.
 */
export function fulfillEventFor(
  remainingQuantity: number,
  quantity: number,
): Extract<FulfillmentOrderEvent, "FULFILL_ALL" | "FULFILL_PARTIAL"> {
  assertNonNegativeInteger(remainingQuantity, "remainingQuantity");
  assertNonNegativeInteger(quantity, "quantity");
  if (quantity === 0) throw new OrderStatusInputError("a fulfillment must cover at least one unit");
  if (quantity > remainingQuantity) {
    throw new OrderStatusInputError(`cannot fulfill ${quantity} units when only ${remainingQuantity} remain`);
  }
  return quantity === remainingQuantity ? "FULFILL_ALL" : "FULFILL_PARTIAL";
}

/** Facts known when an FO is created at order placement. */
export interface InitialFulfillmentOrderContext {
  /** A hold is placed at creation (AWAITING_PAYMENT for held manual orders, INVENTORY_OUT_OF_STOCK on DENY races). */
  onHold?: boolean;
  /** Scheduled fulfil date (draft order "schedule"). */
  fulfillAt?: Date | null;
  /** Current time; required whenever `fulfillAt` is set. */
  now?: Date;
}

/**
 * Status of a newly created FO (the "—" rows of the B.2 table): ON_HOLD when held (a hold wins over a schedule;
 * releasing it later returns to SCHEDULED if fulfillAt is still ahead), SCHEDULED when fulfillAt > now, else OPEN.
 *
 * Review fix: fulfillAt and now are validated whenever given. A held FO created with an Invalid Date fulfillAt used
 * to be accepted here; the later RELEASE_HOLD then threw on the stored date and the FO could never leave ON_HOLD.
 */
export function initialFulfillmentOrderStatus(context: InitialFulfillmentOrderContext = {}): FulfillmentOrderStatus {
  assertOptionalDate(context.fulfillAt, "fulfillAt");
  assertOptionalDate(context.now, "now");
  if (context.onHold) return "ON_HOLD";
  return isFuture(context.fulfillAt, context.now) ? "SCHEDULED" : "OPEN";
}

// ---------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------

/** Facts about the order after a write, as far as closing is concerned. */
export interface OrderCloseInput {
  fulfillmentStatus: OrderFulfillmentStatus;
  /** Order.totalOutstanding (from financialAggregates). */
  totalOutstanding: number;
  /** LineItem.currentQuantity = quantity − refundedQuantity (refunds and restock CANCEL both lower it). */
  lineItems: readonly { currentQuantity: number }[];
  /** Order.cancelledAt != null. */
  cancelled?: boolean;
}

export type OrderCloseReason = "CANCELLED" | "ALL_LINES_REMOVED" | "FULFILLED_AND_PAID";

/**
 * Why the order should be closed now, or null. Spec: closedAt is set "when fulfilled and nothing outstanding, or
 * when every line was refunded/cancelled; cancelling sets cancelledAt and closes". An order with no line items is
 * not closed by the every-line rule (no vacuous truth). The caller only sets closedAt when it is still null.
 *
 * Review fix: an unknown fulfillmentStatus (e.g. a lower-cased "fulfilled") throws instead of silently never matching
 * FULFILLED and leaving a fulfilled, paid order open forever.
 */
export function orderCloseReason(input: OrderCloseInput): OrderCloseReason | null {
  assertOrderFulfillmentStatus(input.fulfillmentStatus);
  assertNonNegativeInteger(input.totalOutstanding, "totalOutstanding");
  input.lineItems.forEach((li) => assertNonNegativeInteger(li.currentQuantity, "currentQuantity"));
  if (input.cancelled) return "CANCELLED";
  if (input.lineItems.length > 0 && input.lineItems.every((li) => li.currentQuantity === 0)) return "ALL_LINES_REMOVED";
  if (input.fulfillmentStatus === "FULFILLED" && input.totalOutstanding === 0) return "FULFILLED_AND_PAID";
  return null;
}

/** True when the order should be closed (see orderCloseReason). */
export function orderShouldClose(input: OrderCloseInput): boolean {
  return orderCloseReason(input) !== null;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Admin badge text per financial status. */
export const FINANCIAL_STATUS_LABELS: Readonly<Record<OrderFinancialStatus, string>> = Object.freeze({
  PENDING: "Payment pending",
  AUTHORIZED: "Authorized",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  PARTIALLY_REFUNDED: "Partially refunded",
  REFUNDED: "Refunded",
  VOIDED: "Voided",
});

/** Admin badge text per order fulfillment status. */
export const FULFILLMENT_STATUS_LABELS: Readonly<Record<OrderFulfillmentStatus, string>> = Object.freeze({
  UNFULFILLED: "Unfulfilled",
  PARTIALLY_FULFILLED: "Partially fulfilled",
  FULFILLED: "Fulfilled",
  ON_HOLD: "On hold",
  SCHEDULED: "Scheduled",
});

/** "PARTIALLY_REFUNDED" → "Partially refunded" (fallback for enum values added later). */
function humanizeEnum(value: string): string {
  const words = String(value).toLowerCase().split("_").filter(Boolean).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Look up a label, falling back to the humanized enum value. */
function labelFor(labels: Readonly<Record<string, string>>, value: string): string {
  return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : humanizeEnum(value);
}

/** Displayed payment label for a financial status, e.g. "Paid", "Partially refunded". */
export function financialStatusLabel(status: OrderFinancialStatus): string {
  return labelFor(FINANCIAL_STATUS_LABELS, status);
}

/** Displayed fulfillment label for an order fulfillment status, e.g. "Unfulfilled", "On hold". */
export function fulfillmentStatusLabel(status: OrderFulfillmentStatus): string {
  return labelFor(FULFILLMENT_STATUS_LABELS, status);
}

/**
 * "HIGH_RISK_OF_FRAUD" → "High risk of fraud", for the timeline entries the hold service writes.
 * The admin screens keep their own table of the same five values (orders/_lib/format.ts); humanizing
 * the enum spells every one of them identically, so this is that table's twin and not a second copy
 * of it that could drift.
 */
export function fulfillmentHoldReasonLabel(reason: string): string {
  return humanizeEnum(reason);
}
