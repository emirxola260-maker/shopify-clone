/**
 * Shipping rate resolution — docs/PLAN.md Appendix G.
 *
 * Turns routed shippable lines + delivery profiles into the delivery options a customer can pick.
 * Pure: plain data in, plain data out; no database, clock, randomness or I/O.
 * Money is integer minor units, weights are integer grams.
 *
 * Hierarchy: profile → location group (locations sharing rates) → zone (countries/provinces or
 * rest of world) → method definition (flat price + optional TOTAL_PRICE / TOTAL_WEIGHT conditions).
 *
 * Choices made where the spec is silent (a merchant's expectation, written down):
 * - Rest of world only covers countries that no zone of the location group names. A country listed
 *   with a province subset does NOT fall back to rest of world for its other provinces — that is how
 *   a merchant says "we don't ship to Hawaii".
 * - A line whose profile id is unknown uses the default profile (same as a line with no profile).
 * - A condition with no criteria value never holds (the rate is hidden rather than given away).
 * - Same-name rates that qualify together in one zone (e.g. weight tiers meeting at a boundary)
 *   collapse to the cheapest, so the customer never sees two "Standard" options.
 * - Names match case-insensitively with trimmed/collapsed whitespace; the first set's spelling is shown.
 * - Combining several rate sets: a name picked for one set must be picked by every set that offers
 *   it (same-name rates merge by summing); names only some sets offer are combined as a Cartesian
 *   product with titles joined by " + ". This is independent of input order. If overlapping names
 *   make that impossible (a cycle like {X,Y} {Y,Z} {Z,X}), every combination is priced instead.
 *   Combinations that offer the same set of names keep only the cheapest.
 * - Rate sets are combined in a canonical order (default profile first, then profile id, then
 *   location id) so handles stay stable and a stored selection re-validates.
 * - Unshippable addresses and missing addresses still list local pickup, which needs no address.
 * - CHOICE (review fix; the spec's `subtotal = Σ lines…` sits inside the per-profile loop but reads the
 *   location's `lines`, so it is ambiguous): TOTAL_PRICE conditions compare against the subtotal of EVERY
 *   shippable line in the cart, because Shopify documents that price-based rates "apply to the total price
 *   of the cart" (a $60 cart meets "free over $50" even if $30 of it is in another profile).
 *   TOTAL_WEIGHT conditions stay per (profile, location) pair: each profile's parcel is weighed on its own,
 *   which is also how Shopify evaluates weight-based rates.
 * - Sums (weight, subtotal, combined price) must stay safe integers; otherwise a RangeError is thrown rather
 *   than comparing rounded floats against a boundary.
 */
import type { DeliveryMethodType } from "@/lib/commerce/routing";

export type { DeliveryMethodType };

/** What a condition measures. */
export type DeliveryConditionField = "TOTAL_PRICE" | "TOTAL_WEIGHT";

/** How a condition compares (both inclusive). */
export type DeliveryConditionOperator = "GREATER_THAN_OR_EQUAL_TO" | "LESS_THAN_OR_EQUAL_TO";

/** A rate condition. TOTAL_PRICE reads criteriaAmount (minor units); TOTAL_WEIGHT reads criteriaWeightGrams. */
export interface DeliveryConditionInput {
  field: DeliveryConditionField;
  operator: DeliveryConditionOperator;
  criteriaAmount?: number | null;
  criteriaWeightGrams?: number | null;
}

/** A shipping rate (DeliveryMethodDefinition). */
export interface DeliveryMethodDefinitionInput {
  id: string;
  name: string;
  description?: string | null;
  active: boolean;
  /** Flat price in minor units. */
  price: number;
  position: number;
  conditions: readonly DeliveryConditionInput[];
}

/** One country (optionally a province subset) or the rest-of-world marker. */
export interface DeliveryZoneCountryInput {
  /** null when restOfWorld. */
  countryCode: string | null;
  restOfWorld: boolean;
  /** Empty = the whole country. */
  provinceCodes: readonly string[];
}

/** The zone fields matchZone needs. */
export interface MatchableZone {
  id: string;
  position?: number;
  countries: readonly DeliveryZoneCountryInput[];
}

/** A shipping zone with its rates. */
export interface DeliveryZoneInput extends MatchableZone {
  name?: string;
  methodDefinitions: readonly DeliveryMethodDefinitionInput[];
}

/** Locations sharing the same zones and rates within a profile. */
export interface DeliveryLocationGroupInput {
  id: string;
  locationIds: readonly string[];
  zones: readonly DeliveryZoneInput[];
}

/** A delivery profile; exactly one should be the default (general) profile. */
export interface DeliveryProfileInput {
  id: string;
  isDefault: boolean;
  locationGroups: readonly DeliveryLocationGroupInput[];
}

/** Where the order ships to. */
export interface DeliveryDestination {
  countryCode: string;
  provinceCode: string | null;
}

/**
 * A routed line that requires shipping. Routing can split one cart line over locations, and such a line
 * arrives here once per part: each carries the units shipping from that location and that part's share of
 * the money (the caller prorates — see pricing.ts), because `cartSubtotal` sums `discountedTotal` over
 * every entry to decide price-based rate conditions and must see the cart exactly once.
 */
export interface ShippableLineInput {
  /** Location the line (or this part of it) ships from (routeLines output). */
  locationId: string;
  /** null = the default profile. */
  deliveryProfileId: string | null;
  /** Total after product and order discounts, before tax (minor units), for the units in this entry. */
  discountedTotal: number;
  /** Units shipping from this location. */
  quantity: number;
  /** Weight of ONE unit in grams. */
  weightGrams: number;
}

/** A location that may offer local pickup; `canSupplyAll` is computed by the caller (see routing.canSupplyAll). */
export interface PickupLocationInput {
  id: string;
  name: string;
  isActive: boolean;
  localPickupEnabled: boolean;
  canSupplyAll: boolean;
  /** DeliveryLocalPickupTime value, passed through for display. */
  pickupTime?: string | null;
  instructions?: string | null;
  /** The location's address, passed through for display (spec: pickup options carry the address). */
  address?: PickupAddress | null;
}

/** Address of a pickup location (the Location address fields). */
export interface PickupAddress {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  provinceCode?: string | null;
  zip?: string | null;
  countryCode: string;
  phone?: string | null;
}

/** One selectable delivery option. */
export interface DeliveryOption {
  /** Method definition ids joined by "+", "pickup:<locationId>", or "none". */
  handle: string;
  type: DeliveryMethodType;
  title: string;
  description: string | null;
  /** Minor units, before SHIPPING-class discounts. */
  price: number;
  pickupLocationId?: string;
  pickupTime?: string | null;
  /** Set on PICK_UP options: where the customer collects the order (null when not given). */
  pickupAddress?: PickupAddress | null;
}

/** Outcome of resolveDeliveryOptions. */
export interface DeliveryOptionsResult {
  /** Sorted by price, then title. */
  options: DeliveryOption[];
  /** Some profile/location pair has no rate for the destination; only pickup options are listed. */
  unshippable: boolean;
  /** Shipping needs an address that was not given; only pickup options are listed. */
  needsAddress: boolean;
}

/** Input for resolveDeliveryOptions. */
export interface ResolveDeliveryOptionsInput {
  /** null until the customer enters a shipping address. */
  destination: DeliveryDestination | null;
  /** Routed lines that require shipping; empty = nothing to ship. */
  lines: readonly ShippableLineInput[];
  profiles: readonly DeliveryProfileInput[];
  pickupLocations?: readonly PickupLocationInput[];
}

/** A qualifying rate from one rate set, ready to be combined. */
export interface RateCandidate {
  id: string;
  name: string;
  description: string | null;
  price: number;
}

/** Handle of the option used when nothing requires shipping. */
export const NONE_HANDLE = "none";

/** Joins ids/names inside internal composite keys; cannot appear in real ids or names. */
const KEY_SEPARATOR = "\u0000";

const NONE_OPTION: DeliveryOption = {
  handle: NONE_HANDLE,
  type: "NONE",
  title: "No shipping required",
  description: null,
  price: 0,
};

/** Handle of the local pickup option at a location. */
export function pickupHandle(locationId: string): string {
  return `pickup:${locationId}`;
}

/** Resolve every delivery option for the routed lines and destination. */
export function resolveDeliveryOptions(input: ResolveDeliveryOptionsInput): DeliveryOptionsResult {
  input.lines.forEach(assertValidLine);
  if (input.lines.length === 0) return { options: [{ ...NONE_OPTION }], unshippable: false, needsAddress: false };

  const pickups = pickupOptions(input.pickupLocations ?? []);
  const destination = normalizeDestination(input.destination);
  if (!destination) return { options: sortOptions(pickups), unshippable: false, needsAddress: true };

  const sets = rateSets(input.lines, input.profiles, destination, cartSubtotal(input.lines));
  if (sets.some((s) => s.length === 0)) return { options: sortOptions(pickups), unshippable: true, needsAddress: false };

  return { options: sortOptions([...combineRateSets(sets), ...pickups]), unshippable: false, needsAddress: false };
}

/** Pick the zone for a destination: exact country+province > whole country > rest of world. */
export function matchZone<Z extends MatchableZone>(zones: readonly Z[], destination: DeliveryDestination): Z | null {
  return matchZoneEntry(zones, destination)?.zone ?? null;
}

/**
 * Did the destination land in the store's catch-all zone rather than in one that names it?
 *
 * This is the question a "free shipping to these countries, and the rest of the world too" discount
 * asks, so it is answered by `matchZone` itself rather than re-derived: the flag is true exactly when
 * the match came from the last branch — no zone names the country and some zone is rest of world.
 * A country a zone names only for some of its provinces is therefore NOT rest of world for the
 * others (the merchant said "we don't ship to Hawaii", not "ship to Hawaii at the overseas rate"),
 * and neither is a destination no zone covers at all.
 *
 * Only the default profile is consulted: the destination belongs to the cart, not to one line's
 * profile, and the general profile is the one every store has. Within it a country a location group
 * names is named for the whole cart, so a group that matches it by name wins over one that falls
 * through to rest of world.
 */
export function destinationIsRestOfWorld(profiles: readonly DeliveryProfileInput[], destination: DeliveryDestination | null): boolean {
  const to = normalizeDestination(destination);
  const profile = defaultProfile(profiles);
  if (!to || !profile) return false;
  const matches = profile.locationGroups.map((g) => matchZoneEntry(g.zones, to));
  if (matches.some((m) => m && !m.restOfWorld)) return false;
  return matches.some((m) => m?.restOfWorld === true);
}

/**
 * The two fields the "where does this store ship at all" rule reads. A `Pick<>` of the zone country
 * shape above rather than a second vocabulary, so any caller holding `DeliveryZoneCountryInput` rows —
 * the checkout context's profiles, or a settings screen reading `DeliveryZoneCountry` straight from the
 * database — passes them structurally.
 */
export type ShippingCountryRule = Pick<DeliveryZoneCountryInput, "countryCode" | "restOfWorld">;

/**
 * Does the store ship everywhere? True when it has no zone country rows at all (a store that has not
 * drawn a map yet offers every country rather than none) or when any row is the rest-of-world marker.
 *
 * Takes a FLAT list of rows across every profile, location group and zone, which is why "no zones" and
 * "zones that name no country" are the same answer here: the caller's own empty-union fallback already
 * gave both of them every country.
 *
 * This is the shipping-country rule for the whole app. `shippingCountries` in checkout asks it for the
 * country list on the address form; the admin asks it before warning that a market names a country the
 * store does not ship to. Two copies of it would be two answers to one money-adjacent question.
 */
export function shipsEverywhere(rows: readonly ShippingCountryRule[]): boolean {
  return rows.length === 0 || rows.some((r) => r.restOfWorld);
}

/**
 * The union of the country codes those rows name, rest-of-world rows and nulls dropped.
 *
 * The marker is dropped by reading `restOfWorld`, not by trusting that its `countryCode` is null: the
 * schema holds the two fields independently, so only the two write sites in `@/server/modules/shipping`
 * keep them consistent, and a caller that asks for codes without asking `shipsEverywhere` first should
 * not inherit that discipline. Checkout cannot tell the difference either way — a marker row answers
 * `shipsEverywhere` before the union is ever built.
 *
 * Deliberately unnormalized: it returns the codes as stored, because both callers compare against
 * `COUNTRIES` codes written the same way, and folding case here would quietly differ from what
 * `matchZone` does with the same rows. An empty set means "these zones name no country", which the
 * callers read as everywhere — never as nowhere.
 */
export function shippingCountryCodes(rows: readonly ShippingCountryRule[]): Set<string> {
  return new Set(rows.flatMap((r) => (!r.restOfWorld && r.countryCode ? [r.countryCode] : [])));
}

/** A matched zone with how it was reached (`restOfWorld`: no zone names the country). */
interface ZoneMatch<Z extends MatchableZone> {
  zone: Z;
  restOfWorld: boolean;
}

/** matchZone's whole answer: exact country+province > whole country > rest of world. */
function matchZoneEntry<Z extends MatchableZone>(zones: readonly Z[], destination: DeliveryDestination): ZoneMatch<Z> | null {
  const country = normalizeCode(destination.countryCode);
  const province = normalizeCode(destination.provinceCode);
  if (!country) return null;
  const ordered = [...zones].sort(compareZones);

  const exact = province ? ordered.find((z) => z.countries.some((c) => listsProvince(c, country, province))) : undefined;
  if (exact) return { zone: exact, restOfWorld: false };
  const whole = ordered.find((z) => z.countries.some((c) => isCountry(c, country) && c.provinceCodes.length === 0));
  if (whole) return { zone: whole, restOfWorld: false };
  if (zones.some((z) => z.countries.some((c) => isCountry(c, country)))) return null;
  const rest = ordered.find((z) => z.countries.some((c) => c.restOfWorld));
  return rest ? { zone: rest, restOfWorld: true } : null;
}

/** Combine one rate set per profile/location pair into shipping options (sorted; empty if any set is empty). */
export function combineRateSets(sets: readonly (readonly RateCandidate[])[]): DeliveryOption[] {
  sets.forEach((set) => set.forEach((rate) => assertNonNegativeInteger(rate.price, `price of rate ${rate.id}`)));
  if (sets.length === 0 || sets.some((s) => s.length === 0)) return [];
  const keyed = sets.map(dedupeByName);
  const coherent = enumerateSelections(keyed, true);
  const selections = coherent.length > 0 ? coherent : enumerateSelections(keyed, false);
  return keepCheapestPerNameSet(selections);
}

/** Find a previously selected handle in a fresh option list; null when it is no longer offered. */
export function revalidateDeliveryOption(
  handle: string | null | undefined,
  options: readonly DeliveryOption[],
): DeliveryOption | null {
  if (!handle) return null;
  return options.find((o) => o.handle === handle) ?? null;
}

// ---------- rate sets ----------

/** Lines of one (profile, location) pair with their parcel weight. */
interface Pair {
  profile: DeliveryProfileInput | undefined;
  locationId: string;
  weightGrams: number;
}

/** What conditions are measured against: the cart subtotal (TOTAL_PRICE) and the pair's weight (TOTAL_WEIGHT). */
interface ConditionTotals {
  subtotal: number;
  weightGrams: number;
}

/** One rate set per (profile, location) pair, in canonical order. */
function rateSets(
  lines: readonly ShippableLineInput[],
  profiles: readonly DeliveryProfileInput[],
  destination: DeliveryDestination,
  subtotal: number,
): RateCandidate[][] {
  return groupIntoPairs(lines, profiles)
    .sort(comparePairs)
    .map((pair) => ratesForPair(pair, destination, { subtotal, weightGrams: pair.weightGrams }));
}

/** Σ discountedTotal over every shippable line (after product+order discounts, before tax). */
function cartSubtotal(lines: readonly ShippableLineInput[]): number {
  return lines.reduce((sum, l) => safeSum(sum, l.discountedTotal, "cart subtotal"), 0);
}

/** Group lines by resolved profile and location, summing weight (quantity × unit weight). */
function groupIntoPairs(lines: readonly ShippableLineInput[], profiles: readonly DeliveryProfileInput[]): Pair[] {
  const pairs = new Map<string, Pair>();
  for (const l of lines) {
    const profile = resolveProfile(profiles, l.deliveryProfileId);
    const key = `${profile?.id ?? ""}${KEY_SEPARATOR}${l.locationId}`;
    const pair = pairs.get(key) ?? { profile, locationId: l.locationId, weightGrams: 0 };
    pair.weightGrams = safeSum(pair.weightGrams, safeProduct(l.quantity, l.weightGrams, "line weight"), "weight");
    pairs.set(key, pair);
  }
  return [...pairs.values()];
}

/** Qualifying rates for a pair: its location group → matched zone → active rates whose conditions hold. */
function ratesForPair(pair: Pair, destination: DeliveryDestination, totals: ConditionTotals): RateCandidate[] {
  const group = pair.profile?.locationGroups
    .filter((g) => g.locationIds.includes(pair.locationId))
    .sort((a, b) => compareText(a.id, b.id))[0];
  const zone = group ? matchZone(group.zones, destination) : null;
  if (!zone) return [];
  return [...zone.methodDefinitions]
    .sort((a, b) => a.position - b.position || compareText(a.id, b.id))
    .filter((m) => m.active && m.conditions.every((c) => conditionHolds(c, totals)))
    .map(toCandidate);
}

/** The line's profile, falling back to the default profile. */
function resolveProfile(profiles: readonly DeliveryProfileInput[], id: string | null): DeliveryProfileInput | undefined {
  const own = id === null ? undefined : profiles.find((p) => p.id === id);
  return own ?? defaultProfile(profiles);
}

/** The general profile (lowest id if a store somehow has two). */
function defaultProfile(profiles: readonly DeliveryProfileInput[]): DeliveryProfileInput | undefined {
  return [...profiles].filter((p) => p.isDefault).sort((a, b) => compareText(a.id, b.id))[0];
}

/** Does a condition hold for the cart subtotal / pair weight? Missing criteria never hold. */
function conditionHolds(c: DeliveryConditionInput, totals: ConditionTotals): boolean {
  const byPrice = c.field === "TOTAL_PRICE";
  const actual = byPrice ? totals.subtotal : totals.weightGrams;
  const criteria = byPrice ? c.criteriaAmount : c.criteriaWeightGrams;
  if (criteria === null || criteria === undefined) return false;
  assertInteger(criteria, byPrice ? "criteriaAmount" : "criteriaWeightGrams");
  if (c.operator === "GREATER_THAN_OR_EQUAL_TO") return actual >= criteria;
  if (c.operator === "LESS_THAN_OR_EQUAL_TO") return actual <= criteria;
  return false;
}

/** Method definition → combinable candidate. */
function toCandidate(m: DeliveryMethodDefinitionInput): RateCandidate {
  assertNonNegativeInteger(m.price, `price of rate ${m.id}`);
  return { id: m.id, name: m.name, description: m.description ?? null, price: m.price };
}

// ---------- combining ----------

/** A candidate with its normalized name. */
interface KeyedRate extends RateCandidate {
  key: string;
}

/** Keep the cheapest rate per name within one set (first wins on a price tie). */
function dedupeByName(set: readonly RateCandidate[]): KeyedRate[] {
  const best = new Map<string, KeyedRate>();
  for (const rate of set) {
    const key = nameKey(rate.name);
    const current = best.get(key);
    if (!current || rate.price < current.price) best.set(key, { ...rate, key });
  }
  return [...best.values()];
}

/** Every choice of one rate per set; with `coherent`, a name chosen anywhere must be chosen by every set offering it. */
function enumerateSelections(sets: readonly KeyedRate[][], coherent: boolean): KeyedRate[][] {
  const offered = sets.map((s) => new Set(s.map((r) => r.key)));
  const fits = (rate: KeyedRate, i: number, chosen: KeyedRate[]) =>
    chosen.every((prev, j) => prev.key === rate.key || (!offered[i].has(prev.key) && !offered[j].has(rate.key)));
  const out: KeyedRate[][] = [];
  const walk = (i: number, chosen: KeyedRate[]): void => {
    if (i === sets.length) {
      out.push(chosen);
      return;
    }
    for (const rate of sets[i]) if (!coherent || fits(rate, i, chosen)) walk(i + 1, [...chosen, rate]);
  };
  walk(0, []);
  return out;
}

/** One rate per set → one SHIPPING option (summed price, distinct names/descriptions joined). */
function selectionToOption(selection: readonly KeyedRate[]): DeliveryOption {
  const titles = new Map<string, string>();
  for (const rate of selection) if (!titles.has(rate.key)) titles.set(rate.key, displayName(rate.name));
  const descriptions = [...new Set(selection.map((r) => r.description?.trim() ?? "").filter(Boolean))];
  return {
    handle: selection.map((r) => r.id).join("+"),
    type: "SHIPPING",
    title: [...titles.values()].join(" + "),
    description: descriptions.length > 0 ? descriptions.join(" + ") : null,
    price: selection.reduce((sum, r) => safeSum(sum, r.price, "combined shipping price"), 0),
  };
}

/** Build sorted options, dropping any that offer the same set of names as a cheaper one. */
function keepCheapestPerNameSet(selections: readonly KeyedRate[][]): DeliveryOption[] {
  const nameSets = new Map<DeliveryOption, string>();
  for (const selection of selections) {
    const names = [...new Set(selection.map((r) => r.key))].sort();
    nameSets.set(selectionToOption(selection), names.join(KEY_SEPARATOR));
  }
  const seen = new Set<string>();
  return sortOptions([...nameSets.keys()]).filter((o) => {
    const key = nameSets.get(o)!;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------- pickup, sorting, helpers ----------

/** Local pickup options for active, pickup-enabled locations that can supply every line. */
function pickupOptions(locations: readonly PickupLocationInput[]): DeliveryOption[] {
  return locations
    .filter((l) => l.isActive && l.localPickupEnabled && l.canSupplyAll)
    .map((l) => ({
      handle: pickupHandle(l.id),
      type: "PICK_UP" as const,
      title: l.name,
      description: l.instructions ?? null,
      price: 0,
      pickupLocationId: l.id,
      pickupTime: l.pickupTime ?? null,
      pickupAddress: l.address ?? null,
    }));
}

/** Sort by price, then title (case-insensitive, then exact), then handle. Returns a new array. */
function sortOptions(options: readonly DeliveryOption[]): DeliveryOption[] {
  return [...options].sort(
    (a, b) =>
      a.price - b.price ||
      compareText(a.title.toLowerCase(), b.title.toLowerCase()) ||
      compareText(a.title, b.title) ||
      compareText(a.handle, b.handle),
  );
}

/** Zones by position (missing = 0), then id. */
function compareZones(a: MatchableZone, b: MatchableZone): number {
  return (a.position ?? 0) - (b.position ?? 0) || compareText(a.id, b.id);
}

/** Pairs: default profile first, then profile id, then location id. */
function comparePairs(a: Pair, b: Pair): number {
  return (
    Number(b.profile?.isDefault ?? false) - Number(a.profile?.isDefault ?? false) ||
    compareText(a.profile?.id ?? "", b.profile?.id ?? "") ||
    compareText(a.locationId, b.locationId)
  );
}

/** Is this entry the given (normalized) country? */
function isCountry(entry: DeliveryZoneCountryInput, country: string): boolean {
  return !entry.restOfWorld && entry.countryCode !== null && normalizeCode(entry.countryCode) === country;
}

/** Does this entry list the given province of the given country? */
function listsProvince(entry: DeliveryZoneCountryInput, country: string, province: string): boolean {
  return isCountry(entry, country) && entry.provinceCodes.some((p) => normalizeCode(p) === province);
}

/** Uppercase, trimmed code; empty → null. */
function normalizeCode(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase() ?? "";
  return c === "" ? null : c;
}

/** Destination with normalized codes; null when there is no usable country. */
function normalizeDestination(d: DeliveryDestination | null): DeliveryDestination | null {
  const countryCode = normalizeCode(d?.countryCode);
  return countryCode ? { countryCode, provinceCode: normalizeCode(d?.provinceCode) } : null;
}

/** Name used to match rates across sets. */
function nameKey(name: string): string {
  return displayName(name).toLowerCase();
}

/** Trimmed name with collapsed whitespace. */
function displayName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Locale-independent string comparison. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Money, quantities and weights must be non-negative integers. */
function assertValidLine(l: ShippableLineInput): void {
  assertNonNegativeInteger(l.discountedTotal, "discountedTotal");
  assertNonNegativeInteger(l.quantity, "quantity");
  assertNonNegativeInteger(l.weightGrams, "weightGrams");
}

/** Throw unless `value` is a safe integer >= 0. */
function assertNonNegativeInteger(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`shipping: ${what} must be a non-negative integer, got ${value}`);
  }
}

/** a + b, throwing when the result is no longer a safe integer. */
function safeSum(a: number, b: number, what: string): number {
  const total = a + b;
  if (!Number.isSafeInteger(total)) throw new RangeError(`shipping: ${what} exceeds the safe integer range`);
  return total;
}

/** a × b, throwing when the result is no longer a safe integer. */
function safeProduct(a: number, b: number, what: string): number {
  const total = a * b;
  if (!Number.isSafeInteger(total)) throw new RangeError(`shipping: ${what} exceeds the safe integer range`);
  return total;
}

/** Throw unless `value` is a safe integer. */
function assertInteger(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`shipping: ${what} must be an integer, got ${value}`);
}
