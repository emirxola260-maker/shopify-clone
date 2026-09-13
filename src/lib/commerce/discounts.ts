/**
 * Discount evaluation engine (docs/PLAN.md Appendix F).
 *
 * Pure module: no I/O, no clock, no randomness — the caller passes `now`, the resolved
 * discount definitions and the customer's usage history. Money is integer minor units,
 * percentages are basis points (10000 = 100%).
 *
 * Pipeline: eligibility → combination set (codes in entry order, then automatic discounts by
 * estimated value) → PRODUCT (compounding on the discounted line) → ORDER (split across
 * non-gift-card lines) → SHIPPING (selected option).
 *
 * Decisions where the spec is silent (chosen to match what a Shopify merchant expects):
 * - The class is derived from the type (FREE_SHIPPING → SHIPPING, BXGY → PRODUCT, BASIC →
 *   PRODUCT unless ORDER) so combination rules and behaviour can never disagree.
 * - ORDER and SHIPPING discounts always target the whole order (all non-gift-card lines);
 *   `customerGetsItemsType` only narrows PRODUCT and BXGY discounts. DiscountItem rows only
 *   count for the matching items type (PRODUCTS → product/variant rows, COLLECTIONS → collection rows).
 * - Minimum requirements are measured on pre-discount amounts of the requirement lines
 *   (entitled lines, or the "customer buys" lines for BXGY); gift-card lines never count.
 * - A CUSTOMERS-only discount with no identified customer is CUSTOMER_REQUIRED (prompt to log
 *   in / enter email); an identified customer not on the list is CUSTOMER_NOT_ELIGIBLE.
 * - Free-shipping destination rules are checked only once a country is known, so a code entered
 *   before the address is provisionally accepted. `includeRestOfWorld` matches when the caller
 *   says the destination fell into the store's rest-of-world zone.
 * - A shipping discount stays accepted (it still occupies its place in the combination set) when
 *   no shipping option is chosen yet or the chosen rate exceeds `maximumShippingPrice`; its
 *   application then has totalAllocated 0. Callers persisting an order may drop 0-value applications.
 * - The same discount can only be applied once: a second code for it is NOT_COMBINABLE.
 * - BXGY: sets and rewarded units are planned at eligibility time on original unit prices. Units
 *   are never both prerequisite and reward; rewards are the cheapest entitled units, and a unit
 *   that is also a prerequisite is only rewarded while the remaining prerequisites still qualify.
 *   PURCHASE_AMOUNT offers repeat per multiple of `customerBuysAmount` (capped by usesPerOrderLimit).
 *   A plan with zero sets is BXGY_PREREQ. Reward amounts are computed on the line's current
 *   (already discounted) total, so BXGY compounds like any other product discount.
 * - Automatic discounts are ranked by their value estimated alone on the undiscounted cart; ties
 *   keep the caller's order. Ineligible automatic discounts are dropped silently (only codes are reported).
 * - Percentages are clamped to 0..10000 bps and amounts to >= 0; zero-amount allocations are not recorded.
 * - Application indexes are 0-based in application order.
 */
import { applyBps, splitProportionally } from "@/lib/money";

export type DiscountMethod = "CODE" | "AUTOMATIC";
export type DiscountType = "BASIC" | "BXGY" | "FREE_SHIPPING";
export type DiscountClass = "PRODUCT" | "ORDER" | "SHIPPING";
export type DiscountItemsType = "ALL" | "PRODUCTS" | "COLLECTIONS";
export type PricingValueType = "PERCENTAGE" | "FIXED_AMOUNT";
export type DiscountCustomerSelectionType = "ALL" | "CUSTOMERS";
export type DiscountMinimumRequirementType = "NONE" | "SUBTOTAL" | "QUANTITY";
export type DiscountCustomerBuysValueType = "QUANTITY" | "PURCHASE_AMOUNT";
export type DiscountDestinationSelectionType = "ALL" | "COUNTRIES";
export type DiscountItemRole = "CUSTOMER_GETS" | "CUSTOMER_BUYS";
export type DiscountApplicationType = "AUTOMATIC" | "DISCOUNT_CODE";
export type DiscountAllocationMethod = "ACROSS" | "EACH";
export type DiscountTargetSelection = "ALL" | "ENTITLED" | "EXPLICIT";
export type DiscountTargetType = "LINE_ITEM" | "SHIPPING_LINE";

/** One DiscountItem row: an entitled (CUSTOMER_GETS) or prerequisite (CUSTOMER_BUYS) product, variant or collection. */
export type DiscountItemRef = {
  role: DiscountItemRole;
  productId?: string | null;
  variantId?: string | null;
  collectionId?: string | null;
};

/** A Discount row plus its DiscountItem rows and DiscountCustomer ids (field names follow prisma/schema.prisma). */
export type DiscountDefinition = {
  id: string;
  title: string;
  method: DiscountMethod;
  type: DiscountType;
  discountClass: DiscountClass;
  startsAt: Date;
  endsAt: Date | null;
  usageLimit: number | null;
  usageCount: number;
  appliesOncePerCustomer: boolean;
  usesPerOrderLimit: number | null;
  combinesWithOrderDiscounts: boolean;
  combinesWithProductDiscounts: boolean;
  combinesWithShippingDiscounts: boolean;
  customerSelectionType: DiscountCustomerSelectionType;
  minimumRequirementType: DiscountMinimumRequirementType;
  minimumSubtotal: number | null;
  minimumQuantity: number | null;
  customerGetsItemsType: DiscountItemsType;
  valueType: PricingValueType | null;
  percentageBps: number | null;
  amount: number | null;
  appliesOnEachItem: boolean;
  customerGetsQuantity: number | null;
  customerBuysItemsType: DiscountItemsType | null;
  customerBuysValueType: DiscountCustomerBuysValueType | null;
  customerBuysQuantity: number | null;
  customerBuysAmount: number | null;
  maximumShippingPrice: number | null;
  destinationSelectionType: DiscountDestinationSelectionType;
  destinationCountryCodes: readonly string[];
  /** In PLAN.md A.11 but not (yet) in prisma/schema.prisma; defaults to false. */
  includeRestOfWorld?: boolean;
  items: readonly DiscountItemRef[];
  /** DiscountCustomer.customerId values (used when customerSelectionType is CUSTOMERS). */
  customerIds: readonly string[];
};

/** A cart line as the engine sees it. `unitPrice` is the undiscounted unit price in minor units. */
export type DiscountCartLine = {
  id: string;
  productId: string;
  variantId: string;
  collectionIds: readonly string[];
  quantity: number;
  unitPrice: number;
  isGiftCard: boolean;
};

/** A code the buyer entered, with its resolved discount (null when no DiscountRedeemCode matched). */
export type EnteredDiscountCode = { code: string; discount: DiscountDefinition | null };

export type DiscountContext = {
  now: Date;
  customerId: string | null;
  email: string | null;
  /** Discount ids already redeemed by this customer or email (from DiscountUsage). */
  usedDiscountIds: ReadonlySet<string> | readonly string[];
  /** ISO country code of the shipping address, or null when not known yet. */
  shippingCountryCode: string | null;
  /** True when the destination matched the store's rest-of-world zone. */
  shippingCountryIsRestOfWorld?: boolean;
  /** Price of the selected shipping option, or null when none is selected. */
  selectedShippingPrice: number | null;
};

export type EvaluateDiscountsInput = {
  lines: readonly DiscountCartLine[];
  /** Entered codes in entry order. */
  codes: readonly EnteredDiscountCode[];
  /** Automatic discounts that may be active (the date window is re-checked here). */
  automatic: readonly DiscountDefinition[];
  context: DiscountContext;
};

export type DiscountRejectReason =
  | "NOT_FOUND"
  | "EXPIRED_OR_SCHEDULED"
  | "CUSTOMER_NOT_ELIGIBLE"
  | "USAGE_LIMIT_REACHED"
  | "CUSTOMER_REQUIRED"
  | "ALREADY_USED"
  | "MIN_SUBTOTAL"
  | "MIN_QUANTITY"
  | "BXGY_PREREQ"
  | "DESTINATION"
  | "NO_ENTITLED_ITEMS"
  | "NOT_COMBINABLE";

export type LineDiscountResult = {
  lineId: string;
  originalTotal: number;
  /** PRODUCT-class discounts only (LineItem.totalDiscount). */
  productDiscount: number;
  /** originalTotal − productDiscount (LineItem.discountedTotal). */
  discountedTotal: number;
  /** This line's share of ORDER-class discounts (kept for refund proration). */
  orderDiscountAllocated: number;
};

/** Maps 1:1 onto a DiscountApplication row. `value` is bps for PERCENTAGE, minor units for FIXED_AMOUNT. */
export type DiscountApplicationResult = {
  index: number;
  type: DiscountApplicationType;
  discountId: string;
  code: string | null;
  title: string;
  discountClass: DiscountClass;
  allocationMethod: DiscountAllocationMethod;
  targetSelection: DiscountTargetSelection;
  targetType: DiscountTargetType;
  valueType: PricingValueType;
  value: number;
  totalAllocated: number;
};

/** Allocation target used for the shipping line. */
export const SHIPPING_TARGET = "shipping";

/** Maps onto a DiscountAllocation row; `target` is a cart line id or SHIPPING_TARGET. */
export type DiscountAllocationResult = { applicationIndex: number; target: string; amount: number };

export type DiscountTotals = {
  /** Σ originalTotal over all lines (gift cards included). */
  subtotalBeforeDiscounts: number;
  productDiscountTotal: number;
  /** Order-level discounts (Order.cartDiscountAmount). */
  orderDiscountTotal: number;
  /** subtotalBeforeDiscounts − productDiscountTotal − orderDiscountTotal. */
  subtotal: number;
  shippingDiscount: number;
  /** productDiscountTotal + orderDiscountTotal + shippingDiscount. */
  totalDiscounts: number;
};

export type RejectedDiscountCode = { code: string; discountId: string | null; reason: DiscountRejectReason };

export type DiscountEvaluation = {
  lines: LineDiscountResult[];
  applications: DiscountApplicationResult[];
  allocations: DiscountAllocationResult[];
  totals: DiscountTotals;
  rejected: RejectedDiscountCode[];
};

// ───────────────────────── internal state ─────────────────────────

/** Mutable per-line working state. */
type WorkLine = { src: DiscountCartLine; originalTotal: number; discountedTotal: number; orderAllocated: number };

/** Rewarded units per line id for a BXGY discount. */
type BxgyPlan = Map<string, number>;

/** An eligible discount waiting to be combined and applied. */
type Candidate = { discount: DiscountDefinition; code: string | null; plan: BxgyPlan | null };

type Context = Omit<DiscountContext, "usedDiscountIds"> & { used: ReadonlySet<string> };

type Eligibility = { ok: true; plan: BxgyPlan | null } | { ok: false; reason: DiscountRejectReason };

type Recorder = { applications: DiscountApplicationResult[]; allocations: DiscountAllocationResult[]; shippingLeft: number };

const MAX_BPS = 10_000;
const CLASS_RANK: Record<DiscountClass, number> = { PRODUCT: 0, ORDER: 1, SHIPPING: 2 };

// ───────────────────────── small helpers ─────────────────────────

/** Upper-cases and trims a code the way DiscountRedeemCode.codeNormalized is stored. */
export function normalizeDiscountCode(code: string): string {
  return code.trim().toUpperCase();
}

/** True when startsAt <= now < endsAt (a null endsAt never expires). */
export function isActiveAt(d: Pick<DiscountDefinition, "startsAt" | "endsAt">, now: Date): boolean {
  const t = now.getTime();
  return d.startsAt.getTime() <= t && (d.endsAt === null || t < d.endsAt.getTime());
}

/** The effective class, derived from the type so behaviour and combination rules agree. */
function classOf(d: DiscountDefinition): DiscountClass {
  if (d.type === "FREE_SHIPPING") return "SHIPPING";
  if (d.type === "BXGY") return "PRODUCT";
  return d.discountClass === "ORDER" ? "ORDER" : "PRODUCT";
}

/** Whether `d` allows being combined with a discount of class `cls`. */
function allowsClass(d: DiscountDefinition, cls: DiscountClass): boolean {
  if (cls === "PRODUCT") return d.combinesWithProductDiscounts;
  if (cls === "ORDER") return d.combinesWithOrderDiscounts;
  return d.combinesWithShippingDiscounts;
}

/** Mutual combinesWith check; a discount never combines with itself. */
export function canCombine(a: DiscountDefinition, b: DiscountDefinition): boolean {
  return a.id !== b.id && allowsClass(a, classOf(b)) && allowsClass(b, classOf(a));
}

/** Percentage clamped to 0..10000 bps. */
function bpsOf(d: DiscountDefinition): number {
  return Math.min(MAX_BPS, Math.max(0, d.percentageBps ?? 0));
}

/** Fixed amount clamped to >= 0. */
function amountOf(d: DiscountDefinition): number {
  return Math.max(0, d.amount ?? 0);
}

/** Value type, treating a missing one as a percentage. */
function valueTypeOf(d: DiscountDefinition): PricingValueType {
  return d.valueType ?? "PERCENTAGE";
}

/** Sum of a numeric projection. */
function sumOf<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((s, item) => s + pick(item), 0);
}

/** Value of `units` of a line whose current total is `total` (half-up share). */
function unitsValue(total: number, quantity: number, units: number): number {
  if (units >= quantity) return total;
  return Math.round((total * units) / quantity);
}

/** Positive quantity of a line (defensive against bad input). */
function qtyOf(l: WorkLine): number {
  return Math.max(0, l.src.quantity);
}

/** Fresh working lines, nothing discounted yet. */
function freshLines(lines: readonly DiscountCartLine[]): WorkLine[] {
  return lines.map((src) => {
    const originalTotal = src.unitPrice * src.quantity;
    return { src, originalTotal, discountedTotal: originalTotal, orderAllocated: 0 };
  });
}

// ───────────────────────── scope ─────────────────────────

/** Whether a DiscountItem row of `itemsType` with `role` matches the line. */
function itemMatches(item: DiscountItemRef, line: DiscountCartLine, itemsType: DiscountItemsType): boolean {
  if (itemsType === "COLLECTIONS") return item.collectionId != null && line.collectionIds.includes(item.collectionId);
  return (item.productId != null && item.productId === line.productId) || (item.variantId != null && item.variantId === line.variantId);
}

/** Non-gift-card lines selected by an items type and the discount's item rows for `role`. */
function selectLines(d: DiscountDefinition, lines: WorkLine[], itemsType: DiscountItemsType, role: DiscountItemRole): WorkLine[] {
  const eligible = lines.filter((l) => !l.src.isGiftCard);
  if (itemsType === "ALL") return eligible;
  const rows = d.items.filter((i) => i.role === role);
  return eligible.filter((l) => rows.some((i) => itemMatches(i, l.src, itemsType)));
}

/** Lines the discount can reduce (ORDER/SHIPPING: the whole order minus gift cards). */
function entitledLines(d: DiscountDefinition, lines: WorkLine[]): WorkLine[] {
  if (classOf(d) !== "PRODUCT") return lines.filter((l) => !l.src.isGiftCard);
  return selectLines(d, lines, d.customerGetsItemsType, "CUSTOMER_GETS");
}

/** BXGY "customer buys" lines. */
function prerequisiteLines(d: DiscountDefinition, lines: WorkLine[]): WorkLine[] {
  return selectLines(d, lines, d.customerBuysItemsType ?? "ALL", "CUSTOMER_BUYS");
}

// ───────────────────────── eligibility ─────────────────────────

/** Date window, customer selection, usage limit and once-per-customer checks. */
function accessReason(d: DiscountDefinition, ctx: Context): DiscountRejectReason | null {
  if (!isActiveAt(d, ctx.now)) return "EXPIRED_OR_SCHEDULED";
  if (d.customerSelectionType === "CUSTOMERS") {
    if (!ctx.customerId) return "CUSTOMER_REQUIRED";
    if (!d.customerIds.includes(ctx.customerId)) return "CUSTOMER_NOT_ELIGIBLE";
  }
  if (d.usageLimit !== null && d.usageCount >= d.usageLimit) return "USAGE_LIMIT_REACHED";
  if (d.appliesOncePerCustomer) {
    if (!ctx.customerId && !ctx.email) return "CUSTOMER_REQUIRED";
    if (ctx.used.has(d.id)) return "ALREADY_USED";
  }
  return null;
}

/** Free-shipping destination check (skipped until the country is known). */
function destinationReason(d: DiscountDefinition, ctx: Context): DiscountRejectReason | null {
  if (classOf(d) !== "SHIPPING" || d.destinationSelectionType !== "COUNTRIES") return null;
  const country = ctx.shippingCountryCode?.trim().toUpperCase();
  if (!country) return null;
  if (d.destinationCountryCodes.some((c) => c.trim().toUpperCase() === country)) return null;
  if (d.includeRestOfWorld && ctx.shippingCountryIsRestOfWorld) return null;
  return "DESTINATION";
}

/** Minimum subtotal / quantity over the requirement lines (inclusive boundaries). */
function minimumReason(d: DiscountDefinition, reqLines: WorkLine[]): DiscountRejectReason | null {
  if (d.minimumRequirementType === "SUBTOTAL" && sumOf(reqLines, (l) => l.discountedTotal) < (d.minimumSubtotal ?? 0)) return "MIN_SUBTOTAL";
  if (d.minimumRequirementType === "QUANTITY" && sumOf(reqLines, qtyOf) < (d.minimumQuantity ?? 0)) return "MIN_QUANTITY";
  return null;
}

/** Full eligibility check; BXGY discounts also get their reward plan. */
function checkEligibility(d: DiscountDefinition, lines: WorkLine[], ctx: Context): Eligibility {
  const access = accessReason(d, ctx) ?? destinationReason(d, ctx);
  if (access) return { ok: false, reason: access };
  const scope = entitledLines(d, lines);
  if (scope.length === 0 && classOf(d) !== "SHIPPING") return { ok: false, reason: "NO_ENTITLED_ITEMS" };
  const reqLines = d.type === "BXGY" ? prerequisiteLines(d, lines) : scope;
  const minimum = minimumReason(d, reqLines);
  if (minimum) return { ok: false, reason: minimum };
  if (d.type !== "BXGY") return { ok: true, plan: null };
  const plan = planBxgy(d, scope, reqLines);
  return plan ? { ok: true, plan } : { ok: false, reason: "BXGY_PREREQ" };
}

// ───────────────────────── buy X get Y ─────────────────────────

/** BXGY parameters normalised: prerequisite measure is units (QUANTITY) or minor units (PURCHASE_AMOUNT). */
type BxgyTerms = { byAmount: boolean; perSet: number; getQty: number; limit: number };

/** Reads the BXGY terms with safe defaults (1 unit to buy, 1 to get, no per-order limit). */
function bxgyTerms(d: DiscountDefinition): BxgyTerms {
  const byAmount = d.customerBuysValueType === "PURCHASE_AMOUNT";
  return {
    byAmount,
    perSet: byAmount ? Math.max(0, d.customerBuysAmount ?? 0) : Math.max(1, d.customerBuysQuantity ?? 1),
    getQty: Math.max(1, d.customerGetsQuantity ?? 1),
    limit: d.usesPerOrderLimit === null ? Number.POSITIVE_INFINITY : Math.max(0, d.usesPerOrderLimit),
  };
}

/**
 * Picks the cheapest `sets × getQty` entitled units. A unit that is also a prerequisite is only
 * taken while the prerequisites left over still cover `sets × perSet`. Null when not enough units.
 */
function selectRewards(sortedScope: WorkLine[], prereqIds: Set<string>, terms: BxgyTerms, measure: number, sets: number): BxgyPlan | null {
  let slack = measure - sets * terms.perSet;
  let needed = sets * terms.getQty;
  if (slack < 0) return null;
  const plan: BxgyPlan = new Map();
  for (const l of sortedScope) {
    if (needed === 0) break;
    const shared = prereqIds.has(l.src.id);
    const unitMeasure = terms.byAmount ? Math.max(0, l.src.unitPrice) : 1;
    let take = Math.min(needed, qtyOf(l));
    if (shared && unitMeasure > 0) take = Math.min(take, Math.floor(slack / unitMeasure));
    if (take <= 0) continue;
    plan.set(l.src.id, take);
    needed -= take;
    if (shared) slack -= take * unitMeasure;
  }
  return needed === 0 ? plan : null;
}

/** Largest number of sets (binary search; feasibility is monotone) and its reward plan, or null for zero sets. */
function planBxgy(d: DiscountDefinition, scope: WorkLine[], prereqs: WorkLine[]): BxgyPlan | null {
  const terms = bxgyTerms(d);
  const measure = terms.byAmount ? sumOf(prereqs, (l) => l.originalTotal) : sumOf(prereqs, qtyOf);
  if (prereqs.length === 0 || measure < terms.perSet) return null;
  const sorted = [...scope].sort((x, y) => x.src.unitPrice - y.src.unitPrice);
  const prereqIds = new Set(prereqs.map((l) => l.src.id));
  const byGets = Math.floor(sumOf(scope, qtyOf) / terms.getQty);
  const byBuys = terms.perSet > 0 ? Math.floor(measure / terms.perSet) : byGets;
  let lo = 0;
  let hi = Math.min(byGets, byBuys, terms.limit);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (selectRewards(sorted, prereqIds, terms, measure, mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? selectRewards(sorted, prereqIds, terms, measure, lo) : null;
}

// ───────────────────────── applications & allocations ─────────────────────────

/** An empty recorder; the shipping budget is the selected option's price. */
function newRecorder(ctx: Context): Recorder {
  return { applications: [], allocations: [], shippingLeft: Math.max(0, ctx.selectedShippingPrice ?? 0) };
}

/** Shopify targetSelection: restricted discounts are ENTITLED, whole-order ones ALL. */
function targetSelectionOf(d: DiscountDefinition): DiscountTargetSelection {
  const cls = classOf(d);
  if (cls === "ORDER") return "ALL";
  if (cls === "SHIPPING") return d.destinationSelectionType === "COUNTRIES" ? "ENTITLED" : "ALL";
  if (d.type === "BXGY") return "ENTITLED";
  return d.customerGetsItemsType === "ALL" ? "ALL" : "ENTITLED";
}

/** ACROSS for order discounts and fixed amounts not applied per item; EACH otherwise. */
function allocationMethodOf(d: DiscountDefinition): DiscountAllocationMethod {
  const cls = classOf(d);
  if (cls === "ORDER") return "ACROSS";
  if (cls === "SHIPPING" || d.type === "BXGY") return "EACH";
  return valueTypeOf(d) === "FIXED_AMOUNT" && !d.appliesOnEachItem ? "ACROSS" : "EACH";
}

/** Opens the application row for a candidate; free shipping is recorded as 100% off the shipping line. */
function openApplication(rec: Recorder, c: Candidate): DiscountApplicationResult {
  const d = c.discount;
  const cls = classOf(d);
  const valueType: PricingValueType = cls === "SHIPPING" ? "PERCENTAGE" : valueTypeOf(d);
  const value = cls === "SHIPPING" ? MAX_BPS : valueType === "PERCENTAGE" ? bpsOf(d) : amountOf(d);
  const app: DiscountApplicationResult = {
    index: rec.applications.length,
    type: c.code === null ? "AUTOMATIC" : "DISCOUNT_CODE",
    discountId: d.id,
    code: c.code,
    title: d.title,
    discountClass: cls,
    allocationMethod: allocationMethodOf(d),
    targetSelection: targetSelectionOf(d),
    targetType: cls === "SHIPPING" ? "SHIPPING_LINE" : "LINE_ITEM",
    valueType,
    value,
    totalAllocated: 0,
  };
  rec.applications.push(app);
  return app;
}

/** What a line can still absorb: PRODUCT up to its discounted total, ORDER up to what order discounts left. */
function roomOf(cls: DiscountClass, l: WorkLine): number {
  return cls === "PRODUCT" ? l.discountedTotal : l.discountedTotal - l.orderAllocated;
}

/** Records an allocation capped at the line's room (never below zero); PRODUCT also reduces discountedTotal. */
function allocateLine(rec: Recorder, app: DiscountApplicationResult, l: WorkLine, amount: number): void {
  const amt = Math.min(Math.max(0, amount), roomOf(app.discountClass, l));
  if (amt <= 0) return;
  if (app.discountClass === "PRODUCT") l.discountedTotal -= amt;
  else l.orderAllocated += amt;
  rec.allocations.push({ applicationIndex: app.index, target: l.src.id, amount: amt });
  app.totalAllocated += amt;
}

/** Splits min(total, Σ room) across lines proportionally to their room; parts sum exactly. */
function splitAcross(rec: Recorder, app: DiscountApplicationResult, lines: WorkLine[], total: number): void {
  const weights = lines.map((l) => roomOf(app.discountClass, l));
  const capped = Math.min(Math.max(0, total), sumOf(weights, (w) => w));
  splitProportionally(capped, weights).forEach((part, i) => allocateLine(rec, app, lines[i], part));
}

/** BASIC product discount: percentage per line, fixed per item, or fixed split across entitled lines. */
function applyBasicProduct(rec: Recorder, app: DiscountApplicationResult, d: DiscountDefinition, lines: WorkLine[]): void {
  const scope = entitledLines(d, lines);
  if (valueTypeOf(d) === "PERCENTAGE") {
    for (const l of scope) allocateLine(rec, app, l, applyBps(l.discountedTotal, bpsOf(d)));
  } else if (d.appliesOnEachItem) {
    for (const l of scope) allocateLine(rec, app, l, amountOf(d) * qtyOf(l));
  } else {
    splitAcross(rec, app, scope, amountOf(d));
  }
}

/** BXGY: discounts the planned reward units, valued on each line's current total. */
function applyBxgy(rec: Recorder, app: DiscountApplicationResult, d: DiscountDefinition, plan: BxgyPlan, lines: WorkLine[]): void {
  for (const l of lines) {
    const units = plan.get(l.src.id) ?? 0;
    if (units === 0) continue;
    const base = unitsValue(l.discountedTotal, qtyOf(l), units);
    const amt = valueTypeOf(d) === "PERCENTAGE" ? applyBps(base, bpsOf(d)) : Math.min(base, amountOf(d) * units);
    allocateLine(rec, app, l, amt);
  }
}

/** ORDER discount on the subtotal left after product and earlier order discounts, split across non-gift-card lines. */
function applyOrder(rec: Recorder, app: DiscountApplicationResult, d: DiscountDefinition, lines: WorkLine[]): void {
  const scope = lines.filter((l) => !l.src.isGiftCard);
  const remaining = sumOf(scope, (l) => roomOf("ORDER", l));
  const total = valueTypeOf(d) === "PERCENTAGE" ? applyBps(remaining, bpsOf(d)) : amountOf(d);
  splitAcross(rec, app, scope, total);
}

/** SHIPPING discount: the remaining shipping price, unless no rate is chosen or it exceeds maximumShippingPrice. */
function applyShipping(rec: Recorder, app: DiscountApplicationResult, d: DiscountDefinition, ctx: Context): void {
  const price = ctx.selectedShippingPrice;
  if (price === null || rec.shippingLeft <= 0) return;
  if (d.maximumShippingPrice !== null && price > d.maximumShippingPrice) return;
  const amt = rec.shippingLeft;
  rec.shippingLeft = 0;
  rec.allocations.push({ applicationIndex: app.index, target: SHIPPING_TARGET, amount: amt });
  app.totalAllocated += amt;
}

/** Opens and fills the application for one candidate. */
function applyCandidate(rec: Recorder, c: Candidate, lines: WorkLine[], ctx: Context): DiscountApplicationResult {
  const app = openApplication(rec, c);
  const d = c.discount;
  if (app.discountClass === "SHIPPING") applyShipping(rec, app, d, ctx);
  else if (app.discountClass === "ORDER") applyOrder(rec, app, d, lines);
  else if (d.type === "BXGY") applyBxgy(rec, app, d, c.plan ?? new Map(), lines);
  else applyBasicProduct(rec, app, d, lines);
  return app;
}

// ───────────────────────── combination set ─────────────────────────

/** Normalises the caller's context (usage history as a Set). */
function toContext(context: DiscountContext): Context {
  const { usedDiscountIds, ...rest } = context;
  return { ...rest, used: new Set<string>(usedDiscountIds) };
}

/** Entered codes in entry order: eligibility first, then mutual combinability with codes accepted earlier. */
function acceptCodes(codes: readonly EnteredDiscountCode[], lines: WorkLine[], ctx: Context, rejected: RejectedDiscountCode[]): Candidate[] {
  const accepted: Candidate[] = [];
  for (const entry of codes) {
    const d = entry.discount;
    if (!d) {
      rejected.push({ code: entry.code, discountId: null, reason: "NOT_FOUND" });
      continue;
    }
    const result = checkEligibility(d, lines, ctx);
    if (!result.ok) rejected.push({ code: entry.code, discountId: d.id, reason: result.reason });
    else if (!accepted.every((a) => canCombine(a.discount, d))) rejected.push({ code: entry.code, discountId: d.id, reason: "NOT_COMBINABLE" });
    else accepted.push({ discount: d, code: entry.code, plan: result.plan });
  }
  return accepted;
}

/** Value of a discount applied alone to the undiscounted cart. */
function estimateValue(c: Candidate, source: readonly DiscountCartLine[], ctx: Context): number {
  return applyCandidate(newRecorder(ctx), c, freshLines(source), ctx).totalAllocated;
}

/** Eligible automatic discounts ranked by estimated value (desc); ties keep the caller's order. */
function rankAutomatic(automatic: readonly DiscountDefinition[], source: readonly DiscountCartLine[], lines: WorkLine[], ctx: Context): Candidate[] {
  const ranked: { c: Candidate; value: number }[] = [];
  for (const d of automatic) {
    const result = checkEligibility(d, lines, ctx);
    if (!result.ok) continue;
    const c: Candidate = { discount: d, code: null, plan: result.plan };
    ranked.push({ c, value: estimateValue(c, source, ctx) });
  }
  return ranked.sort((a, b) => b.value - a.value).map((r) => r.c);
}

/** Adds each ranked automatic discount that combines with everything accepted so far. */
function addAutomatic(accepted: Candidate[], ranked: Candidate[]): Candidate[] {
  const all = [...accepted];
  for (const c of ranked) if (all.every((a) => canCombine(a.discount, c.discount))) all.push(c);
  return all;
}

// ───────────────────────── result ─────────────────────────

/** Public per-line result. */
function toLineResult(l: WorkLine): LineDiscountResult {
  return {
    lineId: l.src.id,
    originalTotal: l.originalTotal,
    productDiscount: l.originalTotal - l.discountedTotal,
    discountedTotal: l.discountedTotal,
    orderDiscountAllocated: l.orderAllocated,
  };
}

/** Cart-level totals. */
function totalsOf(lines: WorkLine[], rec: Recorder): DiscountTotals {
  const subtotalBeforeDiscounts = sumOf(lines, (l) => l.originalTotal);
  const productDiscountTotal = sumOf(lines, (l) => l.originalTotal - l.discountedTotal);
  const orderDiscountTotal = sumOf(lines, (l) => l.orderAllocated);
  const shippingDiscount = sumOf(rec.applications.filter((a) => a.discountClass === "SHIPPING"), (a) => a.totalAllocated);
  return {
    subtotalBeforeDiscounts,
    productDiscountTotal,
    orderDiscountTotal,
    subtotal: subtotalBeforeDiscounts - productDiscountTotal - orderDiscountTotal,
    shippingDiscount,
    totalDiscounts: productDiscountTotal + orderDiscountTotal + shippingDiscount,
  };
}

/** Evaluates entered codes and automatic discounts against a cart (PLAN.md Appendix F). */
export function evaluateDiscounts(input: EvaluateDiscountsInput): DiscountEvaluation {
  const ctx = toContext(input.context);
  const lines = freshLines(input.lines);
  const rejected: RejectedDiscountCode[] = [];
  const codes = acceptCodes(input.codes, lines, ctx, rejected);
  const accepted = addAutomatic(codes, rankAutomatic(input.automatic, input.lines, lines, ctx));
  const ordered = [...accepted].sort((a, b) => CLASS_RANK[classOf(a.discount)] - CLASS_RANK[classOf(b.discount)]);
  const rec = newRecorder(ctx);
  for (const c of ordered) applyCandidate(rec, c, lines, ctx);
  return { lines: lines.map(toLineResult), applications: rec.applications, allocations: rec.allocations, totals: totalsOf(lines, rec), rejected };
}
