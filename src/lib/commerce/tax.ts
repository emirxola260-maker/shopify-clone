/**
 * Tax engine (docs/PLAN.md Appendix H). Pure module: no I/O, no clock, no randomness.
 *
 * Money is integer minor units; rates are parts-per-million (1_000_000 = 100%).
 *
 * Decisions where the spec is silent (a Shopify merchant's expectation, recorded here):
 * - Several rate rows for one destination are non-compounded. With tax-inclusive prices the price
 *   holds `base × (1 + Σr)`, so each row's share is `round(P × r / (1_000_000 + Σr))`; with a single
 *   row this is exactly the spec's `round(P × r / (1_000_000 + r))`.
 * - Province rows REPLACE country rows (they are not added on top): a province that needs a federal
 *   and a provincial tax lists both rows itself.
 * - Overrides are resolved per collection: each collection of the line uses its most specific override
 *   for the destination, (country, province) before (country, null), so a province row refines the same
 *   collection's country row. Across the line's collections the LOWEST of those rates wins (deterministic
 *   and in the customer's favour), so a province override on "books" never hides a cheaper country-wide
 *   override on "sale" for a book on sale: the two rows are unrelated rules, not a refinement. Shipping
 *   overrides are one group. Unverified: Shopify's help center does not say (checked 2026-09-13).
 *   A country-level override still beats province rate rows, as the spec orders it.
 * - An override yields one tax line with `taxRateId = null`, titled after the destination's regular
 *   rows ("GST + PST"), or "Tax" when the destination has no rows. It applies even without rows.
 * - An override with `isShipping = true` is a shipping override only; one with neither a collection nor
 *   `isShipping` matches nothing.
 * - Every applied rate produces a tax line, even when its price is 0 (0% override, fully discounted
 *   line, free shipping), so the stored lines document which rate applied; display may hide zeros.
 * - Country/province codes compare trimmed and case-insensitively; an empty province means "none",
 *   and an address without a country counts as no address (no tax).
 * - Tax-exempt customers, non-taxable lines and gift cards pay the listed price: with tax-inclusive
 *   prices nothing is deducted, they just carry no tax line (spec: totalPrice = subtotal + shipping).
 * - Shipping is taxed only when `taxShipping` is on, shipping overrides included.
 * - Invalid money (negative, fractional, unsafe) or rates throw RangeError: they indicate a bug upstream.
 *   Sums (totalTax, aggregated groups, the grand total) are checked too, so precision is never lost silently.
 * - Every override that competes for a line (each collection's most specific level) is validated before
 *   the lowest is picked, so a bad rate row throws no matter where it sits in the input (NaN would
 *   otherwise win or lose depending on order). The result never depends on the order of override rows.
 * - Region codes missing at runtime (undefined from JSON or an untyped caller) count as "none", like null.
 * - A -0 amount is taxed as 0; no -0 ever appears in a tax price or an aggregated total.
 * - With tax-inclusive prices the tax extracted from one amount never exceeds that amount. Per-line half-up
 *   rounding of several rows can only overshoot with extreme stacked rates (three or more rows of about
 *   100% each); the excess is then trimmed from the last rows, in input order. Realistic rates never hit it.
 */

// ---------------------------------------------------------------- types

/** Destination used for tax: the pickup location, else shipping, else billing, else store address. */
export interface TaxAddress {
  countryCode: string;
  provinceCode: string | null;
}

/** A store TaxRate row (country-level when provinceCode is null). */
export interface TaxRateInput {
  id: string;
  countryCode: string;
  provinceCode: string | null;
  title: string;
  ratePpm: number;
}

/** A store TaxOverride row: a collection or shipping taxed at a different rate in a region. */
export interface TaxOverrideInput {
  collectionId: string | null;
  isShipping: boolean;
  countryCode: string;
  provinceCode: string | null;
  ratePpm: number;
}

/** A cart/order line; `amount` is already net of every line-level discount (PRODUCT and ORDER class). */
export interface TaxLineInput {
  lineId: string;
  amount: number;
  taxable: boolean;
  isGiftCard: boolean;
  collectionIds: readonly string[];
}

/** The selected shipping line; `amount` is after SHIPPING-class discounts. */
export interface TaxShippingInput {
  amount: number;
}

/** Everything computeTax needs. Pass rates ordered by `position` to control tax-line order. */
export interface ComputeTaxInput {
  taxesIncluded: boolean;
  taxShipping: boolean;
  taxExempt: boolean;
  address: TaxAddress | null;
  rates: readonly TaxRateInput[];
  overrides: readonly TaxOverrideInput[];
  lines: readonly TaxLineInput[];
  shipping: TaxShippingInput | null;
}

/** A rate chosen for a line or for shipping; `taxRateId` is null when it comes from an override. */
export interface AppliedRate {
  title: string;
  ratePpm: number;
  taxRateId: string | null;
}

/** One tax line; `lineId = null` means the shipping line. */
export interface ComputedTaxLine {
  lineId: string | null;
  title: string;
  ratePpm: number;
  price: number;
  taxRateId: string | null;
}

/** Result of computeTax. `taxAddedToTotal` is what the tax adds to subtotal + shipping. */
export interface ComputeTaxResult {
  taxLines: ComputedTaxLine[];
  totalTax: number;
  /** 0 when prices include tax (it is already inside them), otherwise totalTax. */
  taxAddedToTotal: number;
  taxesIncluded: boolean;
}

/** Tax lines summed by (title, rate) for display, e.g. "GST 5%". */
export interface AggregatedTaxLine {
  title: string;
  ratePpm: number;
  price: number;
}

/** Inputs of the grand-total rule. */
export interface TotalPriceInput {
  subtotal: number;
  shipping: number;
  totalTax: number;
  taxesIncluded: boolean;
}

// ---------------------------------------------------------------- arithmetic

const PPM = 1_000_000;
const FALLBACK_TITLE = "Tax";

/** Throws unless `value` is a non-negative safe integer. */
function assertNonNegativeInt(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${what} must be a non-negative integer, got ${value}`);
  }
}

/** Sum of money amounts; throws unless the total is a safe integer (so precision is never lost). */
function sumMoney(values: readonly number[], what: string): number {
  const total = values.reduce((acc, v) => acc + v, 0);
  if (!Number.isSafeInteger(total)) throw new RangeError(`${what} is not a safe integer, got ${total}`);
  return total;
}

/** round(numerator / denominator) half up, exact for any size (both non-negative, denominator > 0). */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const two = BigInt(2);
  return (numerator * two + denominator) / (denominator * two);
}

/**
 * Tax on one amount at one rate, half-up in minor units.
 * Exclusive: round(P × r / 1_000_000). Inclusive: round(P × r / (1_000_000 + R)), where R is the
 * combined rate of all non-compounded rows on the same amount (defaults to r).
 */
export function taxForAmount(amount: number, ratePpm: number, taxesIncluded: boolean, combinedRatePpm = ratePpm): number {
  assertNonNegativeInt(amount, "amount");
  assertNonNegativeInt(ratePpm, "ratePpm");
  assertNonNegativeInt(combinedRatePpm, "combinedRatePpm");
  if (combinedRatePpm < ratePpm) throw new RangeError("combinedRatePpm must be at least ratePpm");
  const divisor = taxesIncluded ? PPM + combinedRatePpm : PPM;
  const tax = Number(divideHalfUp(BigInt(amount) * BigInt(ratePpm), BigInt(divisor)));
  if (!Number.isSafeInteger(tax)) throw new RangeError(`tax on ${amount} exceeds the safe integer range`);
  return tax;
}

// ---------------------------------------------------------------- rate lookup

/** Trimmed upper-case region code; empty, null or missing (undefined from untyped callers) means "none". */
function normCode(code: string | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  const c = code.trim().toUpperCase();
  return c === "" ? null : c;
}

/** Regular rate rows for a destination: its province rows, else its country rows. */
function destinationRates(address: TaxAddress, rates: readonly TaxRateInput[]): TaxRateInput[] {
  const country = normCode(address.countryCode);
  const province = normCode(address.provinceCode);
  if (country === null) return [];
  const inCountry = rates.filter((r) => normCode(r.countryCode) === country);
  const provinceRows = province === null ? [] : inCountry.filter((r) => normCode(r.provinceCode) === province);
  return provinceRows.length > 0 ? provinceRows : inCountry.filter((r) => normCode(r.provinceCode) === null);
}

/** Overrides in the destination's country that sit at its province or at country level (no province). */
function overridesAtDestination(candidates: readonly TaxOverrideInput[], country: string, province: string | null): TaxOverrideInput[] {
  return candidates.filter((o) => {
    const p = normCode(o.provinceCode);
    return normCode(o.countryCode) === country && (p === null || p === province);
  });
}

/** One group's (a collection's, or shipping's) most specific rows: its province level, else its country level. */
function mostSpecific(group: readonly TaxOverrideInput[], province: string | null): TaxOverrideInput[] {
  const provinceLevel = province === null ? [] : group.filter((o) => normCode(o.provinceCode) === province);
  return provinceLevel.length > 0 ? provinceLevel : [...group];
}

/** Rows grouped by key, groups in order of first appearance. */
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return [...groups.values()];
}

/**
 * The winning override among candidates of one kind: each group (by `groupOf`) uses its most specific
 * level for the address, then the lowest rate across groups wins. Every competing row is validated first.
 */
function pickOverride(
  candidates: readonly TaxOverrideInput[],
  address: TaxAddress,
  groupOf: (o: TaxOverrideInput) => string,
): TaxOverrideInput | null {
  const country = normCode(address.countryCode);
  if (country === null) return null;
  const province = normCode(address.provinceCode);
  const groups = groupBy(overridesAtDestination(candidates, country, province), groupOf);
  const competing = groups.flatMap((g) => mostSpecific(g, province));
  for (const o of competing) assertNonNegativeInt(o.ratePpm, "override ratePpm");
  return competing.reduce<TaxOverrideInput | null>((best, o) => (best === null || o.ratePpm < best.ratePpm ? o : best), null);
}

/** Title of an override line: the destination's distinct row titles joined, else "Tax". */
function overrideTitle(baseRates: readonly TaxRateInput[]): string {
  const titles = [...new Set(baseRates.map((r) => r.title))];
  return titles.length > 0 ? titles.join(" + ") : FALLBACK_TITLE;
}

/** The override (if any) or the destination rows, as applied rates. */
function applyOverrideOrRates(override: TaxOverrideInput | null, baseRates: TaxRateInput[]): AppliedRate[] {
  if (override !== null) return [{ title: overrideTitle(baseRates), ratePpm: override.ratePpm, taxRateId: null }];
  return baseRates.map((r) => ({ title: r.title, ratePpm: r.ratePpm, taxRateId: r.id }));
}

/** Rates for a product line: collection override ?? province rows ?? country rows. */
export function resolveLineRates(
  address: TaxAddress,
  collectionIds: readonly string[],
  rates: readonly TaxRateInput[],
  overrides: readonly TaxOverrideInput[],
): AppliedRate[] {
  const inLineCollections = overrides.filter(
    (o) => !o.isShipping && o.collectionId !== null && collectionIds.includes(o.collectionId),
  );
  const override = pickOverride(inLineCollections, address, (o) => o.collectionId ?? "");
  return applyOverrideOrRates(override, destinationRates(address, rates));
}

/** Rates for the shipping line: shipping override ?? province rows ?? country rows. */
export function resolveShippingRates(
  address: TaxAddress,
  rates: readonly TaxRateInput[],
  overrides: readonly TaxOverrideInput[],
): AppliedRate[] {
  const shippingOverrides = overrides.filter((o) => o.isShipping);
  const override = pickOverride(shippingOverrides, address, () => "shipping");
  return applyOverrideOrRates(override, destinationRates(address, rates));
}

// ---------------------------------------------------------------- tax address

/** Candidate addresses for picking the tax destination. */
export interface TaxAddressSources {
  isPickup: boolean;
  pickupAddress: TaxAddress | null;
  shippingAddress: TaxAddress | null;
  billingAddress: TaxAddress | null;
  storeAddress: TaxAddress | null;
}

/** An address counts only when it names a country. */
function usable(address: TaxAddress | null): TaxAddress | null {
  return address !== null && normCode(address.countryCode) !== null ? address : null;
}

/**
 * Tax destination: pickup ? pickup location : shipping ?? billing ?? store; null when none is usable.
 * A pickup location without an address falls back to the store address (the customer collects there).
 */
export function pickTaxAddress(sources: TaxAddressSources): TaxAddress | null {
  const store = usable(sources.storeAddress);
  if (sources.isPickup) return usable(sources.pickupAddress) ?? store;
  return usable(sources.shippingAddress) ?? usable(sources.billingAddress) ?? store;
}

// ---------------------------------------------------------------- computation

/** Trims the last prices so they sum to at most `amount` (tax included in a price cannot exceed it). */
function capToAmount(prices: readonly number[], amount: number): number[] {
  let left = amount;
  return prices.map((p) => {
    // keep p itself when it fits (Math.min(0, -0) would return -0 for an amount of -0)
    const kept = p > left ? left : p;
    left -= kept;
    return kept;
  });
}

/** One tax line per applied rate on `amount`, non-compounded. */
function taxLinesFor(lineId: string | null, amount: number, applied: readonly AppliedRate[], taxesIncluded: boolean): ComputedTaxLine[] {
  const combined = applied.reduce((acc, r) => acc + r.ratePpm, 0);
  const raw = applied.map((r) => taxForAmount(amount, r.ratePpm, taxesIncluded, combined));
  const prices = taxesIncluded ? capToAmount(raw, amount) : raw;
  return applied.map((r, i) => ({ lineId, title: r.title, ratePpm: r.ratePpm, price: prices[i], taxRateId: r.taxRateId }));
}

/** Throws RangeError when any line or shipping amount is not valid money. */
function validateAmounts(input: ComputeTaxInput): void {
  for (const l of input.lines) assertNonNegativeInt(l.amount, `amount of line ${l.lineId}`);
  if (input.shipping !== null) assertNonNegativeInt(input.shipping.amount, "shipping amount");
}

/** Builds the result object from tax lines. */
function toResult(taxLines: ComputedTaxLine[], taxesIncluded: boolean): ComputeTaxResult {
  const totalTax = sumMoney(taxLines.map((t) => t.price), "totalTax");
  return { taxLines, totalTax, taxAddedToTotal: taxesIncluded ? 0 : totalTax, taxesIncluded };
}

/** Computes per-line and shipping tax lines for a cart or order (Appendix H). */
export function computeTax(input: ComputeTaxInput): ComputeTaxResult {
  validateAmounts(input);
  const { taxesIncluded } = input;
  const address = usable(input.address);
  if (address === null || input.taxExempt) return toResult([], taxesIncluded);

  const taxLines: ComputedTaxLine[] = [];
  for (const l of input.lines) {
    if (!l.taxable || l.isGiftCard) continue;
    const applied = resolveLineRates(address, l.collectionIds, input.rates, input.overrides);
    taxLines.push(...taxLinesFor(l.lineId, l.amount, applied, taxesIncluded));
  }
  if (input.taxShipping && input.shipping !== null) {
    const applied = resolveShippingRates(address, input.rates, input.overrides);
    taxLines.push(...taxLinesFor(null, input.shipping.amount, applied, taxesIncluded));
  }
  return toResult(taxLines, taxesIncluded);
}

/** Grand total: tax is already inside tax-inclusive prices, otherwise it is added. */
export function computeTotalPrice({ subtotal, shipping, totalTax, taxesIncluded }: TotalPriceInput): number {
  assertNonNegativeInt(subtotal, "subtotal");
  assertNonNegativeInt(shipping, "shipping");
  assertNonNegativeInt(totalTax, "totalTax");
  return sumMoney([subtotal, shipping, taxesIncluded ? 0 : totalTax], "totalPrice");
}

/** Sums tax lines by (title, ratePpm) in order of first appearance, for display; every price is validated. */
export function aggregateTaxLines(taxLines: readonly ComputedTaxLine[]): AggregatedTaxLine[] {
  const groups = new Map<string, AggregatedTaxLine>();
  for (const t of taxLines) {
    assertNonNegativeInt(t.price, `price of tax line "${t.title}"`);
    assertNonNegativeInt(t.ratePpm, `ratePpm of tax line "${t.title}"`);
    const key = JSON.stringify([t.title, t.ratePpm]);
    const group = groups.get(key) ?? { title: t.title, ratePpm: t.ratePpm, price: 0 };
    group.price = sumMoney([group.price, t.price], `tax for ${t.title}`);
    groups.set(key, group);
  }
  return [...groups.values()];
}
