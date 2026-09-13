/**
 * Pure helpers shared by the shipping settings pages (server and client):
 * country display names, the zone "countries" text format, and rate condition summaries.
 */
import { formatMoney } from "@/lib/money";

export type ConditionField = "TOTAL_PRICE" | "TOTAL_WEIGHT";
export type ConditionOperator = "GREATER_THAN_OR_EQUAL_TO" | "LESS_THAN_OR_EQUAL_TO";
export type RateCondition = { field: ConditionField; operator: ConditionOperator; value: number };
export type ZoneCountry = { countryCode: string | null; restOfWorld: boolean; provinceCodes: string[] };

export type RateView = { id: string; name: string; description: string | null; price: number; active: boolean; conditions: RateCondition[] };
export type ZoneView = { id: string; name: string; countries: ZoneCountry[]; rates: RateView[] };
export type LocationView = { id: string; name: string; isActive: boolean; address: string };
export type GroupView = { id: string; locations: LocationView[]; zones: ZoneView[] };
export type ProfileProduct = { id: string; title: string; imageUrl: string | null; variantIds: string[]; assigned: number; total: number; profileName: string | null };

/**
 * Upper bounds for rate prices / price conditions (minor units) and weight conditions (grams).
 * The columns are 32-bit integers, so anything larger would fail in the database.
 */
export const MAX_RATE_AMOUNT = 1_000_000_000;
export const MAX_WEIGHT_GRAMS = 1_000_000_000;

/** ISO 3166-1 alpha-2 codes (plus XK, Kosovo) accepted as shipping destinations. */
const ISO_CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ " +
  "DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT " +
  "JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ " +
  "OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
  "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW";
const COUNTRIES = new Set(ISO_CODES.split(" "));

export function isCountryCode(code: string) {
  return COUNTRIES.has(code.toUpperCase());
}

let regionNames: Intl.DisplayNames | null = null;
export function countryName(code: string) {
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** "United States (CA, NY)", "Germany", "Rest of world". */
export function describeZoneCountry(c: ZoneCountry) {
  if (c.restOfWorld) return "Rest of world";
  if (!c.countryCode) return "Unknown";
  const name = countryName(c.countryCode);
  return c.provinceCodes.length ? `${name} (${c.provinceCodes.join(", ")})` : name;
}

/** Zone summary line, truncated after `max` entries. */
export function describeZoneCountries(countries: ZoneCountry[], max = 6) {
  const sorted = [...countries].sort((a, b) => Number(a.restOfWorld) - Number(b.restOfWorld) || describeZoneCountry(a).localeCompare(describeZoneCountry(b)));
  const labels = sorted.map(describeZoneCountry);
  if (labels.length <= max) return labels.join(", ");
  return `${labels.slice(0, max).join(", ")} and ${labels.length - max} more`;
}

/**
 * Parse the zone countries text. Countries are separated by commas; a country followed by a
 * colon lists its states/provinces ("US:CA,NY"), which run to the end of the line (or a ";").
 *   "DE, FR, US:CA,NY"   → DE, FR, US (CA, NY)
 *   "US:CA,NY\nCA:ON"    → US (CA, NY), CA (ON)
 * A country listed on its own (no provinces) covers the whole country.
 */
export function parseCountriesText(text: string): { countries: ZoneCountry[]; errors: string[] } {
  const entries = new Map<string, Set<string> | null>(); // null = the whole country
  const errors: string[] = [];
  const INVALID = "!";
  const validCountry = (code: string) => {
    if (/^[A-Z]{2}$/.test(code) && isCountryCode(code)) return true;
    errors.push(`"${code}" isn't a valid 2-letter country code`);
    return false;
  };
  const addProvince = (code: string, province: string) => {
    if (!/^[A-Z0-9-]{1,10}$/.test(province)) return void errors.push(`"${province}" isn't a valid state or province code`);
    const prev = entries.get(code);
    if (prev === null) return; // the whole country is already covered
    entries.set(code, new Set([...(prev ?? []), province]));
  };

  for (const segment of text.split(/[\n;]+/)) {
    let current: string | null = null; // country collecting provinces until the end of the segment
    for (const raw of segment.split(",")) {
      const token = raw.trim().toUpperCase();
      if (!token) continue;
      const colon = token.indexOf(":");
      if (colon >= 0) {
        const code = token.slice(0, colon).trim();
        const province = token.slice(colon + 1).trim();
        if (!validCountry(code)) {
          current = INVALID;
          continue;
        }
        current = code;
        if (!entries.has(code)) entries.set(code, new Set());
        if (province) addProvince(code, province);
      } else if (current) {
        if (current !== INVALID) addProvince(current, token);
      } else if (validCountry(token)) {
        entries.set(token, null);
      }
    }
  }

  const countries: ZoneCountry[] = [...entries.entries()].map(([code, set]) => ({ countryCode: code, restOfWorld: false, provinceCodes: set ? [...set] : [] }));
  return { countries, errors: [...new Set(errors)] };
}

/** Inverse of parseCountriesText: whole countries on the first line, one line per country with provinces. */
export function countriesToText(countries: ZoneCountry[]) {
  const whole = countries.filter((c) => !c.restOfWorld && c.countryCode && c.provinceCodes.length === 0).map((c) => c.countryCode);
  const partial = countries.filter((c) => !c.restOfWorld && c.countryCode && c.provinceCodes.length > 0).map((c) => `${c.countryCode}:${c.provinceCodes.join(",")}`);
  return [whole.join(", "), ...partial].filter(Boolean).join("\n");
}

/** Merge duplicate countries (whole country wins over a province list) and drop invalid entries. */
export function normalizeZoneCountries(countries: ZoneCountry[]): ZoneCountry[] {
  if (countries.some((c) => c.restOfWorld)) return [{ countryCode: null, restOfWorld: true, provinceCodes: [] }];
  const merged = new Map<string, Set<string> | null>();
  for (const c of countries) {
    if (!c.countryCode) continue;
    const code = c.countryCode.toUpperCase();
    const prev = merged.get(code);
    if (c.provinceCodes.length === 0 || prev === null) merged.set(code, null);
    else merged.set(code, new Set([...(prev ?? []), ...c.provinceCodes.map((p) => p.toUpperCase())]));
  }
  return [...merged.entries()].map(([code, set]) => ({ countryCode: code, restOfWorld: false, provinceCodes: set ? [...set] : [] }));
}

export function formatRatePrice(price: number, currency: string) {
  return price === 0 ? "Free" : formatMoney(price, currency);
}

/** Grams shown as kg when that stays exact to 10 g ("0–2 kg", "1.25 kg"), else as grams ("20,001 g"). */
function weightRange(min: number | null, max: number | null) {
  const values = [min, max].filter((v): v is number => v != null);
  const useKg = Math.max(...values) >= 1000 && values.every((g) => g % 10 === 0);
  const unit = useKg ? "kg" : "g";
  const fmt = (g: number) => (useKg ? String(g / 1000) : g.toLocaleString("en-US"));
  if (min != null && max != null) return `${fmt(min)}–${fmt(max)} ${unit}`;
  if (min != null) return `${fmt(min)} ${unit} and up`;
  return `Up to ${fmt(max!)} ${unit}`;
}

function priceRange(min: number | null, max: number | null, currency: string) {
  if (min != null && max != null) return `${formatMoney(min, currency)}–${formatMoney(max, currency)}`;
  if (min != null) return `${formatMoney(min, currency)} and up`;
  return `Up to ${formatMoney(max!, currency)}`;
}

/** Min/max bounds of a rate's conditions on one field. */
export function conditionBounds(conditions: RateCondition[], field: ConditionField) {
  const min = conditions.find((c) => c.field === field && c.operator === "GREATER_THAN_OR_EQUAL_TO")?.value ?? null;
  const max = conditions.find((c) => c.field === field && c.operator === "LESS_THAN_OR_EQUAL_TO")?.value ?? null;
  return { min, max };
}

/**
 * Checks shared by the rate dialog and saveRateAction: amounts the database can store and
 * min <= max for each condition field. Returns the first problem and the form field it belongs to.
 */
export function rateProblem(rate: { price: number; conditions: RateCondition[] }, currency: string): { field: "price" | "conditions"; message: string } | null {
  if (rate.price > MAX_RATE_AMOUNT) return { field: "price", message: `Enter a price of ${formatMoney(MAX_RATE_AMOUNT, currency)} or less` };
  if (rate.conditions.some((c) => c.field === "TOTAL_PRICE" && c.value > MAX_RATE_AMOUNT)) {
    return { field: "conditions", message: `Enter order prices of ${formatMoney(MAX_RATE_AMOUNT, currency)} or less` };
  }
  if (rate.conditions.some((c) => c.field === "TOTAL_WEIGHT" && c.value > MAX_WEIGHT_GRAMS)) {
    return { field: "conditions", message: `Enter weights of ${MAX_WEIGHT_GRAMS.toLocaleString("en-US")} g or less` };
  }
  for (const field of ["TOTAL_PRICE", "TOTAL_WEIGHT"] as const) {
    const { min, max } = conditionBounds(rate.conditions, field);
    if (min != null && max != null && min > max) return { field: "conditions", message: "The minimum can't be more than the maximum" };
  }
  return null;
}

/** "$0.00–$49.99", "0–2 kg", "$50.00 and up"; null when the rate always applies. */
export function describeConditions(conditions: RateCondition[], currency: string) {
  const parts: string[] = [];
  const price = conditionBounds(conditions, "TOTAL_PRICE");
  if (price.min != null || price.max != null) parts.push(priceRange(price.min, price.max, currency));
  const weight = conditionBounds(conditions, "TOTAL_WEIGHT");
  if (weight.min != null || weight.max != null) parts.push(weightRange(weight.min, weight.max));
  return parts.length ? parts.join(" · ") : null;
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
