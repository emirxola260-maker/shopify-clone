import { minorUnitDigits } from "@/lib/money";
import { FILE_TYPE_OPTIONS, regexError, type ValidationMap, type ValidationName } from "./validations";

/**
 * Metafield type registry. Every value is stored as a string (Metafield.value, Metaobject.fields);
 * each type says how that string looks, how to parse it into a typed value and back, which
 * validations apply and which editor the admin shows. Pure: the admin runs the same checks
 * for inline errors that the services enforce.
 *
 *   parse(raw)       raw editor/API string → typed value, or null when the format is wrong
 *   serialize(value) typed value → canonical stored string
 *   validate(value, validations, ctx) → readable error, or null
 */

export const BASE_TYPE_NAMES = [
  "single_line_text_field",
  "multi_line_text_field",
  "rich_text_field",
  "number_integer",
  "number_decimal",
  "boolean",
  "date",
  "date_time",
  "url",
  "color",
  "json",
  "money",
  "weight",
  "volume",
  "dimension",
  "rating",
  "product_reference",
  "variant_reference",
  "collection_reference",
  "customer_reference",
  "page_reference",
  "file_reference",
  "metaobject_reference",
] as const;

export type BaseTypeName = (typeof BASE_TYPE_NAMES)[number];

export type Category = "text" | "number" | "date" | "measurement" | "reference" | "other";

export const CATEGORIES: { value: Category; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date and time" },
  { value: "measurement", label: "Measurement" },
  { value: "reference", label: "Reference" },
  { value: "other", label: "Other" },
];

export type EditorKind =
  | "text"
  | "textarea"
  | "richtext"
  | "integer"
  | "decimal"
  | "boolean"
  | "date"
  | "datetime"
  | "url"
  | "color"
  | "json"
  | "money"
  | "measurement"
  | "rating"
  | "reference";

export const REFERENCE_TARGETS = ["product", "variant", "collection", "customer", "page", "file", "metaobject"] as const;
export type ReferenceTarget = (typeof REFERENCE_TARGETS)[number];
export type MeasurementKind = "weight" | "volume" | "dimension";

export type ValueContext = {
  /** Store currency: money values must use it. */
  currency?: string;
};

export type Money = { amount: string; currency_code: string };
export type Measurement = { value: number; unit: string };
export type Rating = { value: string; scale_min: string; scale_max: string };

export type TypeSpec<T> = {
  name: BaseTypeName;
  label: string;
  /** Plural, lower case, for list types ("products"). */
  plural?: string;
  /** One line shown in the type picker. */
  description: string;
  category: Category;
  /** How the stored string looks. */
  format: string;
  editor: EditorKind;
  /** Can be used as list.<name>. */
  listable: boolean;
  /** Validations a definition of this type may set (lists add listMin/listMax). */
  validations: readonly ValidationName[];
  reference?: ReferenceTarget;
  measurement?: MeasurementKind;
  parse(raw: string): T | null;
  serialize(value: T): string;
  validate(value: T, validations: ValidationMap, ctx: ValueContext): string | null;
  /** Value shown to the storefront (JSON friendly). Defaults to the parsed value. */
  toJson?(value: T): unknown;
  /** How one item is written inside a list's JSON array. Defaults to the canonical string. */
  toListItem?(value: T): string | number;
  /** Fill in parts the definition decides (a rating's scale) before validating. */
  prepare?(value: T, validations: ValidationMap): T;
  /** Readable format error. */
  formatError: string;
};

// ───────────── limits ─────────────

export const LIMITS = {
  singleLine: 5_000,
  multiLine: 65_535,
  richText: 100_000,
  json: 65_536,
  url: 2_048,
  listItems: 128,
  decimalIntegerDigits: 13,
  decimalFractionDigits: 9,
  measurementMax: 1_000_000_000,
} as const;

// ───────────── helpers ─────────────

const chars = (s: string) => [...s].length;

function lengthCheck(value: string, v: ValidationMap): string | null {
  const len = chars(value);
  if (v.min != null && len < Number(v.min)) return `Must be at least ${v.min} characters`;
  if (v.max != null && len > Number(v.max)) return `Must be at most ${v.max} characters`;
  return null;
}

function regexCheck(value: string, v: ValidationMap): string | null {
  if (!v.regex || regexError(v.regex)) return null;
  return new RegExp(`^(?:${v.regex})$`).test(value) ? null : "Doesn't match the required format";
}

/** Parse a JSON array of strings (choices, file types). */
export function parseStringArray(raw: string | undefined): string[] | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/** "0012.500" → "12.5", "-0" → "0"; null when not a plain decimal within range. */
export function canonicalDecimal(raw: string, maxFractionDigits: number = LIMITS.decimalFractionDigits): string | null {
  // no thousands separators: "12,5" is ambiguous between locales
  const s = raw.trim();
  if (!DECIMAL_RE.test(s)) return null;
  const negative = s.startsWith("-");
  const unsigned = s.replace(/^[+-]/, "");
  const [intRaw, fracRaw = ""] = unsigned.split(".");
  const int = intRaw.replace(/^0+(?=\d)/, "") || "0";
  const frac = fracRaw.replace(/0+$/, "");
  if (int.length > LIMITS.decimalIntegerDigits || frac.length > maxFractionDigits) return null;
  const body = frac ? `${int}.${frac}` : int;
  return negative && body !== "0" ? `-${body}` : body;
}

const fractionDigits = (canonical: string) => (canonical.includes(".") ? canonical.split(".")[1].length : 0);

/** "12.5" with 2 digits → "12.50" (string math, no float rounding). */
function padFraction(canonical: string, digits: number): string {
  if (digits === 0) return canonical;
  const [int, frac = ""] = canonical.split(".");
  return `${int}.${frac.padEnd(digits, "0")}`;
}

function numberRange(n: number, v: ValidationMap): string | null {
  if (v.min != null && n < Number(v.min)) return `Must be at least ${v.min}`;
  if (v.max != null && n > Number(v.max)) return `Must be at most ${v.max}`;
  return null;
}

function isRealDate(y: number, m: number, d: number) {
  if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(2000, m - 1, d));
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** "2026-09-14" (a real calendar date) or null. */
export function canonicalDate(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isRealDate(y, mo, d) ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * "2026-09-14T10:30", "2026-09-14 10:30:15", "2026-09-14T10:30:00Z", "…+02:00" → "2026-09-14T10:30:00".
 * A value with an offset is converted to UTC; one without is kept as written.
 */
export function canonicalDateTime(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0));
  if (!isRealDate(y, mo, d) || h > 23 || mi > 59 || s > 59) return null;
  const zone = m[7];
  if (!zone || zone.toUpperCase() === "Z") return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${pad(s)}`;
  const sign = zone.startsWith("-") ? -1 : 1;
  const digits = zone.slice(1).replace(":", "");
  const offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  const base = new Date(Date.UTC(2000, mo - 1, d, h, mi, s));
  base.setUTCFullYear(y);
  const utc = new Date(base.getTime() - offsetMinutes * 60_000);
  const year = utc.getUTCFullYear();
  if (year < 1 || year > 9999) return null;
  return `${pad(year, 4)}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}T${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}:${pad(utc.getUTCSeconds())}`;
}

function jsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const REFERENCE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// ───────────── measurement units ─────────────

export const MEASUREMENT_UNITS: Record<MeasurementKind, { value: string; label: string; factor: number }[]> = {
  weight: [
    { value: "g", label: "g", factor: 1 },
    { value: "kg", label: "kg", factor: 1000 },
    { value: "oz", label: "oz", factor: 28.349523125 },
    { value: "lb", label: "lb", factor: 453.59237 },
  ],
  volume: [
    { value: "ml", label: "ml", factor: 1 },
    { value: "cl", label: "cl", factor: 10 },
    { value: "l", label: "l", factor: 1000 },
    { value: "m3", label: "m³", factor: 1_000_000 },
    { value: "fl_oz", label: "fl oz", factor: 29.5735295625 },
    { value: "pt", label: "pt", factor: 473.176473 },
    { value: "qt", label: "qt", factor: 946.352946 },
    { value: "gal", label: "gal", factor: 3785.411784 },
  ],
  dimension: [
    { value: "mm", label: "mm", factor: 1 },
    { value: "cm", label: "cm", factor: 10 },
    { value: "m", label: "m", factor: 1000 },
    { value: "in", label: "in", factor: 25.4 },
    { value: "ft", label: "ft", factor: 304.8 },
    { value: "yd", label: "yd", factor: 914.4 },
  ],
};

// ───────────── type specs ─────────────

function define<T>(spec: TypeSpec<T>): TypeSpec<T> {
  return spec;
}

const textSpec = (name: "single_line_text_field" | "multi_line_text_field") =>
  define<string>({
    name,
    label: name === "single_line_text_field" ? "Single line text" : "Multi-line text",
    plural: "single line texts",
    description: name === "single_line_text_field" ? "A short text such as a material or a code" : "Paragraphs of plain text",
    category: "text",
    format: "The text itself",
    editor: name === "single_line_text_field" ? "text" : "textarea",
    listable: name === "single_line_text_field",
    validations: name === "single_line_text_field" ? ["min", "max", "regex", "choices"] : ["min", "max", "regex"],
    formatError: name === "single_line_text_field" ? "Enter a single line of text" : "Enter some text",
    parse(raw) {
      const value = raw.trim();
      if (!value) return null;
      if (name === "single_line_text_field") return /[\r\n]/.test(value) || chars(value) > LIMITS.singleLine ? null : value;
      return chars(value) > LIMITS.multiLine ? null : value.replace(/\r\n?/g, "\n");
    },
    serialize: (value) => value,
    validate(value, v) {
      const choices = name === "single_line_text_field" ? parseStringArray(v.choices) : null;
      if (choices && choices.length && !choices.includes(value)) return "Choose one of the preset values";
      return lengthCheck(value, v) ?? regexCheck(value, v);
    },
  });

const referenceSpec = (name: BaseTypeName, target: ReferenceTarget, label: string, plural: string, description: string, validations: readonly ValidationName[] = []) =>
  define<string>({
    name,
    label,
    plural,
    description,
    category: "reference",
    format: "The id of the referenced item",
    editor: "reference",
    listable: true,
    validations,
    reference: target,
    formatError: `Choose a ${label.toLowerCase()}`,
    parse(raw) {
      const id = raw.trim();
      return REFERENCE_ID.test(id) ? id : null;
    },
    serialize: (id) => id,
    // existence, store scope, file kind and metaobject definition are checked by the service
    validate: () => null,
  });

const measurementSpec = (kind: MeasurementKind, label: string, description: string) =>
  define<Measurement>({
    name: kind,
    label,
    description,
    category: "measurement",
    format: `JSON: {"value": 2.5, "unit": "${MEASUREMENT_UNITS[kind][1].value}"}`,
    editor: "measurement",
    listable: false,
    validations: [],
    measurement: kind,
    formatError: `Enter a ${label.toLowerCase()} with a unit`,
    parse(raw) {
      const obj = jsonObject(raw);
      if (!obj) return null;
      const n = typeof obj.value === "number" ? obj.value : typeof obj.value === "string" && obj.value.trim() !== "" ? Number(obj.value) : NaN;
      const unit = typeof obj.unit === "string" ? obj.unit : "";
      if (!Number.isFinite(n) || !MEASUREMENT_UNITS[kind].some((u) => u.value === unit)) return null;
      return { value: n, unit };
    },
    serialize: (m) => JSON.stringify({ value: m.value, unit: m.unit }),
    validate(m) {
      if (m.value < 0) return "Can't be negative";
      if (m.value > LIMITS.measurementMax) return "Is too large";
      return null;
    },
  });

export const TYPES = {
  single_line_text_field: textSpec("single_line_text_field"),
  multi_line_text_field: textSpec("multi_line_text_field"),
  rich_text_field: define<string>({
    name: "rich_text_field",
    label: "Rich text",
    description: "Formatted text with headings, lists and links",
    category: "text",
    format: "HTML (sanitized when saved)",
    editor: "richtext",
    listable: false,
    validations: [],
    formatError: "Enter some text",
    parse(raw) {
      const value = raw.trim();
      return value && value.length <= LIMITS.richText ? value : null;
    },
    serialize: (value) => value,
    validate: () => null,
  }),
  number_integer: define<number>({
    name: "number_integer",
    label: "Integer",
    plural: "integers",
    description: "A whole number such as a quantity",
    category: "number",
    format: 'Digits, e.g. "42"',
    editor: "integer",
    listable: true,
    validations: ["min", "max"],
    formatError: "Enter a whole number",
    parse(raw) {
      const s = raw.trim();
      if (!/^[+-]?\d{1,16}$/.test(s)) return null;
      const n = Number(s);
      return Number.isSafeInteger(n) ? (Object.is(n, -0) ? 0 : n) : null;
    },
    serialize: (n) => String(n),
    validate: (n, v) => numberRange(n, v),
    toListItem: (n) => n,
  }),
  number_decimal: define<string>({
    name: "number_decimal",
    label: "Decimal",
    plural: "decimals",
    description: "A number with decimals such as a percentage",
    category: "number",
    format: 'A decimal number, e.g. "12.5"',
    editor: "decimal",
    listable: true,
    validations: ["min", "max", "maxPrecision"],
    formatError: "Enter a number",
    parse: (raw) => canonicalDecimal(raw),
    serialize: (s) => s,
    validate(s, v) {
      if (v.maxPrecision != null && fractionDigits(s) > Number(v.maxPrecision)) {
        const p = Number(v.maxPrecision);
        return p === 0 ? "Must be a whole number" : `Use at most ${p} decimal place${p === 1 ? "" : "s"}`;
      }
      return numberRange(Number(s), v);
    },
    toJson: (s) => Number(s),
  }),
  boolean: define<boolean>({
    name: "boolean",
    label: "True or false",
    description: "A yes/no switch",
    category: "other",
    format: '"true" or "false"',
    editor: "boolean",
    listable: false,
    validations: [],
    formatError: "Choose true or false",
    parse(raw) {
      const s = raw.trim().toLowerCase();
      return s === "true" ? true : s === "false" ? false : null;
    },
    serialize: (b) => (b ? "true" : "false"),
    validate: () => null,
  }),
  date: define<string>({
    name: "date",
    label: "Date",
    plural: "dates",
    description: "A calendar day",
    category: "date",
    format: 'ISO 8601 date, e.g. "2026-09-14"',
    editor: "date",
    listable: true,
    validations: ["min", "max"],
    formatError: "Enter a date as YYYY-MM-DD",
    parse: (raw) => canonicalDate(raw),
    serialize: (s) => s,
    validate(s, v) {
      if (v.min && s < v.min) return `Must be on or after ${v.min}`;
      if (v.max && s > v.max) return `Must be on or before ${v.max}`;
      return null;
    },
  }),
  date_time: define<string>({
    name: "date_time",
    label: "Date and time",
    plural: "dates and times",
    description: "A day and a time of day",
    category: "date",
    format: 'ISO 8601 date and time (UTC), e.g. "2026-09-14T10:30:00"',
    editor: "datetime",
    listable: true,
    validations: ["min", "max"],
    formatError: "Enter a date and time",
    parse: (raw) => canonicalDateTime(raw),
    serialize: (s) => s,
    validate(s, v) {
      const min = v.min ? canonicalDateTime(v.min) : null;
      const max = v.max ? canonicalDateTime(v.max) : null;
      if (min && s < min) return `Must be on or after ${min.replace("T", " ").slice(0, 16)}`;
      if (max && s > max) return `Must be on or before ${max.replace("T", " ").slice(0, 16)}`;
      return null;
    },
  }),
  url: define<string>({
    name: "url",
    label: "URL",
    plural: "URLs",
    description: "A web address starting with http:// or https://",
    category: "other",
    format: 'An absolute http or https URL, e.g. "https://example.com/care"',
    editor: "url",
    listable: true,
    validations: [],
    formatError: "Enter a URL that starts with http:// or https://",
    parse(raw) {
      const s = raw.trim();
      if (!s || s.length > LIMITS.url || /\s/.test(s)) return null;
      try {
        const u = new URL(s);
        return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? s : null;
      } catch {
        return null;
      }
    },
    serialize: (s) => s,
    validate: () => null,
  }),
  color: define<string>({
    name: "color",
    label: "Color",
    plural: "colors",
    description: "A color as a hex code",
    category: "other",
    format: 'Hex code, e.g. "#1a2b3c"',
    editor: "color",
    listable: true,
    validations: [],
    formatError: "Enter a color as #rrggbb",
    parse(raw) {
      const s = raw.trim();
      return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
    },
    serialize: (s) => s,
    validate: () => null,
  }),
  json: define<unknown>({
    name: "json",
    label: "JSON",
    description: "Structured data for themes",
    category: "other",
    format: `Valid JSON, at most ${LIMITS.json / 1024} KB`,
    editor: "json",
    listable: false,
    validations: [],
    formatError: "Enter valid JSON",
    parse(raw) {
      const s = raw.trim();
      if (!s || s.length > LIMITS.json) return null;
      try {
        return JSON.parse(s) as unknown;
      } catch {
        return null;
      }
    },
    serialize: (value) => JSON.stringify(value),
    validate: (value) => (JSON.stringify(value).length > LIMITS.json ? `Must be at most ${LIMITS.json / 1024} KB` : null),
  }),
  money: define<Money>({
    name: "money",
    label: "Money",
    description: "An amount in the store currency",
    category: "other",
    format: 'JSON: {"amount": "12.50", "currency_code": "USD"}',
    editor: "money",
    listable: false,
    validations: ["min", "max"],
    formatError: "Enter an amount",
    parse(raw) {
      const obj = jsonObject(raw);
      if (!obj) return null;
      const currency = typeof obj.currency_code === "string" ? obj.currency_code.trim().toUpperCase() : "";
      if (!/^[A-Z]{3}$/.test(currency)) return null;
      const amountRaw = typeof obj.amount === "number" ? String(obj.amount) : typeof obj.amount === "string" ? obj.amount : "";
      const digits = minorUnitDigits(currency);
      const canonical = canonicalDecimal(amountRaw, digits);
      if (canonical == null) return null;
      return { amount: padFraction(canonical, digits), currency_code: currency };
    },
    serialize: (m) => JSON.stringify({ amount: m.amount, currency_code: m.currency_code }),
    validate(m, v, ctx) {
      if (ctx.currency && m.currency_code !== ctx.currency.toUpperCase()) return `Use the store currency (${ctx.currency.toUpperCase()})`;
      return numberRange(Number(m.amount), v);
    },
    toJson: (m) => ({ amount: m.amount, currency_code: m.currency_code }),
  }),
  weight: measurementSpec("weight", "Weight", "A weight such as a shipping weight"),
  volume: measurementSpec("volume", "Volume", "A volume such as a bottle size"),
  dimension: measurementSpec("dimension", "Dimension", "A length, width or height"),
  rating: define<Rating>({
    name: "rating",
    label: "Rating",
    description: "A score on a scale you choose",
    category: "other",
    format: 'JSON: {"value": "4.5", "scale_min": "1", "scale_max": "5"}',
    editor: "rating",
    listable: false,
    validations: ["scaleMin", "scaleMax"],
    formatError: "Enter a rating",
    parse(raw) {
      const obj = jsonObject(raw);
      if (!obj) return null;
      const str = (x: unknown) => (typeof x === "number" ? String(x) : typeof x === "string" ? x : "");
      const value = canonicalDecimal(str(obj.value));
      if (value == null) return null;
      const scaleMin = obj.scale_min == null ? "" : canonicalDecimal(str(obj.scale_min));
      const scaleMax = obj.scale_max == null ? "" : canonicalDecimal(str(obj.scale_max));
      if (scaleMin == null || scaleMax == null) return null;
      return { value, scale_min: scaleMin, scale_max: scaleMax };
    },
    serialize: (r) => JSON.stringify({ value: r.value, scale_min: r.scale_min, scale_max: r.scale_max }),
    prepare: (r, v) => ({ ...r, scale_min: v.scaleMin ?? r.scale_min, scale_max: v.scaleMax ?? r.scale_max }),
    validate(r) {
      if (r.scale_min === "" || r.scale_max === "") return "A rating needs a scale";
      const [value, min, max] = [Number(r.value), Number(r.scale_min), Number(r.scale_max)];
      if (min >= max) return "The scale's minimum must be below its maximum";
      if (value < min || value > max) return `Must be between ${r.scale_min} and ${r.scale_max}`;
      return null;
    },
    toJson: (r) => ({ value: Number(r.value), scale_min: Number(r.scale_min), scale_max: Number(r.scale_max) }),
  }),
  product_reference: referenceSpec("product_reference", "product", "Product", "products", "Links to a product"),
  variant_reference: referenceSpec("variant_reference", "variant", "Product variant", "product variants", "Links to one variant of a product"),
  collection_reference: referenceSpec("collection_reference", "collection", "Collection", "collections", "Links to a collection"),
  customer_reference: referenceSpec("customer_reference", "customer", "Customer", "customers", "Links to a customer"),
  page_reference: referenceSpec("page_reference", "page", "Page", "pages", "Links to an online store page"),
  file_reference: referenceSpec("file_reference", "file", "File", "files", "An image or video from Files", ["fileTypes"]),
  metaobject_reference: referenceSpec("metaobject_reference", "metaobject", "Metaobject", "metaobjects", "Links to an entry of a metaobject definition", ["metaobjectDefinitionId"]),
} satisfies Record<BaseTypeName, { name: BaseTypeName; label: string }>;

// the registry is heterogeneous; callers go through the typed helpers below
type AnySpec = TypeSpec<unknown>;
const spec = (name: BaseTypeName) => TYPES[name] as unknown as AnySpec;

// ───────────── resolved types (single or list) ─────────────

export const LIST_PREFIX = "list.";

export type ResolvedType = { name: string; base: BaseTypeName; list: boolean; spec: AnySpec };

const BASE_SET = new Set<string>(BASE_TYPE_NAMES);
export const isBaseTypeName = (name: string): name is BaseTypeName => BASE_SET.has(name);

/** "list.product_reference" → { base: "product_reference", list: true }; null for unknown names. */
export function resolveType(name: string): ResolvedType | null {
  const list = name.startsWith(LIST_PREFIX);
  const base = list ? name.slice(LIST_PREFIX.length) : name;
  if (!isBaseTypeName(base)) return null;
  const s = spec(base);
  if (list && !s.listable) return null;
  return { name, base, list, spec: s };
}

export const isValidTypeName = (name: string) => resolveType(name) !== null;

export function typeLabel(name: string): string {
  const t = resolveType(name);
  if (!t) return name;
  return t.list ? `List of ${t.spec.plural ?? t.spec.label.toLowerCase()}` : t.spec.label;
}

/** Every type a definition can use, grouped by category for the type picker. */
export function typeOptions(): { category: Category; label: string; types: { base: BaseTypeName; label: string; description: string; listable: boolean }[] }[] {
  return CATEGORIES.map((c) => ({
    category: c.value,
    label: c.label,
    types: BASE_TYPE_NAMES.map((n) => spec(n))
      .filter((s) => s.category === c.value)
      .map((s) => ({ base: s.name, label: s.label, description: s.description, listable: s.listable })),
  })).filter((g) => g.types.length > 0);
}

export function allowedValidations(typeName: string): ValidationName[] {
  const t = resolveType(typeName);
  if (!t) return [];
  return t.list ? [...t.spec.validations, "listMin", "listMax"] : [...t.spec.validations];
}

export const referenceTarget = (typeName: string): ReferenceTarget | null => resolveType(typeName)?.spec.reference ?? null;

// ───────────── values ─────────────

export type NormalizeResult = { ok: true; value: string } | { ok: false; error: string };

function normalizeSingle(t: AnySpec, raw: string, v: ValidationMap, ctx: ValueContext): NormalizeResult {
  let value = t.parse(raw);
  if (value === null) return { ok: false, error: t.formatError };
  if (t.prepare) value = t.prepare(value, v);
  const error = t.validate(value, v, ctx);
  return error ? { ok: false, error } : { ok: true, value: t.serialize(value) };
}

/** A list's stored JSON array → the raw strings of its items (null when it isn't an array of scalars). */
export function listItems(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const items: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string") items.push(item);
      else if (typeof item === "number" && Number.isFinite(item)) items.push(String(item));
      else return null;
    }
    return items;
  } catch {
    return null;
  }
}

/**
 * Check a raw value (editor/API string) against its type and the definition's validations and
 * return the canonical string to store. Empty values are the caller's business (they clear).
 */
export function normalizeValue(typeName: string, raw: string, validations: ValidationMap = {}, ctx: ValueContext = {}): NormalizeResult {
  const t = resolveType(typeName);
  if (!t) return { ok: false, error: "Unknown type" };
  if (!t.list) return normalizeSingle(t.spec, raw, validations, ctx);

  const items = listItems(raw.trim() || "[]");
  if (!items) return { ok: false, error: "Enter a list of values" };
  if (items.length > LIMITS.listItems) return { ok: false, error: `A list can have at most ${LIMITS.listItems} items` };
  if (validations.listMin != null && items.length < Number(validations.listMin)) return { ok: false, error: `Add at least ${validations.listMin} item${validations.listMin === "1" ? "" : "s"}` };
  if (validations.listMax != null && items.length > Number(validations.listMax)) return { ok: false, error: `Add at most ${validations.listMax} item${validations.listMax === "1" ? "" : "s"}` };
  const out: (string | number)[] = [];
  for (let i = 0; i < items.length; i++) {
    let value = t.spec.parse(items[i]);
    if (value === null) return { ok: false, error: `Item ${i + 1}: ${t.spec.formatError}` };
    if (t.spec.prepare) value = t.spec.prepare(value, validations);
    const error = t.spec.validate(value, validations, ctx);
    if (error) return { ok: false, error: `Item ${i + 1}: ${error}` };
    out.push(t.spec.toListItem ? t.spec.toListItem(value) : t.spec.serialize(value));
  }
  return { ok: true, value: JSON.stringify(out) };
}

/** Readable error for a raw value, or null when it can be stored. */
export function validateValue(typeName: string, raw: string, validations: ValidationMap = {}, ctx: ValueContext = {}): string | null {
  const result = normalizeValue(typeName, raw, validations, ctx);
  return result.ok ? null : result.error;
}

/** Whether a raw editor value means "no value" (clears the metafield). */
export function isEmptyValue(typeName: string, raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  const t = resolveType(typeName);
  if (t?.list) return s === "[]";
  return false;
}

/** Stored string → typed, JSON-friendly value for themes; null when the stored value is malformed. */
export function readValue(typeName: string, stored: string): unknown {
  const t = resolveType(typeName);
  if (!t) return null;
  const one = (raw: string) => {
    const value = t.spec.parse(raw);
    if (value === null) return null;
    return t.spec.toJson ? t.spec.toJson(value) : value;
  };
  if (!t.list) return one(stored);
  const items = listItems(stored);
  if (!items) return null;
  return items.map(one).filter((x) => x !== null);
}

/** Ids in a reference value (single or list); empty for other types or malformed values. */
export function referenceIds(typeName: string, stored: string): string[] {
  const t = resolveType(typeName);
  if (!t?.spec.reference) return [];
  const raws = t.list ? (listItems(stored) ?? []) : [stored];
  return raws.map((r) => t.spec.parse(r)).filter((x): x is string => typeof x === "string");
}

// ───────────── definition validations ─────────────

/**
 * Check a definition's validations for its type. Returns errors keyed by validation name
 * (empty when fine). The metaobject definition's existence is checked by the service.
 */
export function checkValidations(typeName: string, v: ValidationMap): Partial<Record<ValidationName, string>> {
  const errors: Partial<Record<ValidationName, string>> = {};
  const t = resolveType(typeName);
  if (!t) return errors;
  const allowed = new Set(allowedValidations(typeName));
  for (const name of Object.keys(v) as ValidationName[]) {
    if (v[name] != null && !allowed.has(name)) errors[name] = "This validation doesn't apply to this type";
  }
  const base = t.base;
  const nonNegativeInt = (s: string | undefined) => s == null || (/^\d{1,9}$/.test(s) && Number(s) >= 0);

  // min / max
  if (allowed.has("min") || allowed.has("max")) {
    const cat = t.spec.category;
    const bound = (s: string): number | string | null => {
      if (base === "single_line_text_field" || base === "multi_line_text_field") return /^\d{1,9}$/.test(s) ? Number(s) : null;
      if (base === "number_integer") return TYPES.number_integer.parse(s);
      if (base === "number_decimal" || base === "money") {
        const d = canonicalDecimal(s);
        return d == null ? null : Number(d);
      }
      if (base === "date") return canonicalDate(s);
      if (base === "date_time") return canonicalDateTime(s);
      return cat === "number" ? Number(s) : s;
    };
    const what = base === "date" ? "a date" : base === "date_time" ? "a date and time" : base.startsWith("number") || base === "money" ? "a number" : "a whole number of characters";
    const min = v.min != null ? bound(v.min) : undefined;
    const max = v.max != null ? bound(v.max) : undefined;
    if (min === null) errors.min = `Enter ${what}`;
    if (max === null) errors.max = `Enter ${what}`;
    if (min != null && max != null && min > max) errors.max = "Must be greater than or equal to the minimum";
  }
  if (v.regex != null) {
    const e = regexError(v.regex);
    if (e) errors.regex = e;
  }
  if (v.choices != null) {
    const choices = parseStringArray(v.choices);
    if (!choices || choices.length === 0) errors.choices = "Add at least one choice";
    else if (choices.length > 128) errors.choices = "Add at most 128 choices";
    else if (choices.some((c) => !c.trim() || /[\r\n]/.test(c) || chars(c) > 255)) errors.choices = "Choices must be single lines of up to 255 characters";
    else if (new Set(choices).size !== choices.length) errors.choices = "Choices must be unique";
  }
  if (v.maxPrecision != null && !(/^\d$/.test(v.maxPrecision) && Number(v.maxPrecision) <= LIMITS.decimalFractionDigits)) errors.maxPrecision = "Enter a number of decimal places from 0 to 9";
  if (v.fileTypes != null) {
    const kinds = parseStringArray(v.fileTypes);
    const known = new Set<string>(FILE_TYPE_OPTIONS.map((o) => o.value));
    if (!kinds || kinds.length === 0 || kinds.some((k) => !known.has(k))) errors.fileTypes = "Choose at least one file type";
  }
  if (base === "metaobject_reference" && !v.metaobjectDefinitionId) errors.metaobjectDefinitionId = "Choose a metaobject definition";
  if (!nonNegativeInt(v.listMin) || (v.listMin != null && Number(v.listMin) > LIMITS.listItems)) errors.listMin = `Enter a number from 0 to ${LIMITS.listItems}`;
  if (!nonNegativeInt(v.listMax) || (v.listMax != null && (Number(v.listMax) < 1 || Number(v.listMax) > LIMITS.listItems))) errors.listMax = `Enter a number from 1 to ${LIMITS.listItems}`;
  if (!errors.listMin && !errors.listMax && v.listMin != null && v.listMax != null && Number(v.listMin) > Number(v.listMax)) errors.listMax = "Must be greater than or equal to the minimum";
  if (base === "rating") {
    const min = v.scaleMin != null ? canonicalDecimal(v.scaleMin) : null;
    const max = v.scaleMax != null ? canonicalDecimal(v.scaleMax) : null;
    if (min == null) errors.scaleMin = "Enter the lowest rating";
    if (max == null) errors.scaleMax = "Enter the highest rating";
    if (min != null && max != null && Number(min) >= Number(max)) errors.scaleMax = "Must be greater than the lowest rating";
  }
  return errors;
}

/** Canonical form of validations (trimmed, decimals/dates normalized) so equal settings compare equal. */
export function normalizeValidations(typeName: string, v: ValidationMap): ValidationMap {
  const t = resolveType(typeName);
  const out: ValidationMap = {};
  for (const [name, raw] of Object.entries(v) as [ValidationName, string][]) {
    const value = raw.trim();
    if (!value) continue;
    if ((name === "min" || name === "max") && t) {
      if (t.base === "date") out[name] = canonicalDate(value) ?? value;
      else if (t.base === "date_time") out[name] = canonicalDateTime(value) ?? value;
      else if (t.base === "number_decimal" || t.base === "money") out[name] = canonicalDecimal(value) ?? value;
      else out[name] = value;
    } else if (name === "scaleMin" || name === "scaleMax") out[name] = canonicalDecimal(value) ?? value;
    else out[name] = name === "regex" || name === "choices" || name === "fileTypes" ? raw : value;
  }
  return out;
}

/** Label of a validation for the definition form, worded for the type. */
export function validationLabel(typeName: string, name: ValidationName): string {
  const base = resolveType(typeName)?.base;
  const isText = base === "single_line_text_field" || base === "multi_line_text_field";
  const isDate = base === "date" || base === "date_time";
  switch (name) {
    case "min":
      return isText ? "Minimum length" : isDate ? "Earliest" : "Minimum value";
    case "max":
      return isText ? "Maximum length" : isDate ? "Latest" : "Maximum value";
    case "regex":
      return "Regular expression";
    case "choices":
      return "Preset choices";
    case "maxPrecision":
      return "Maximum decimal places";
    case "fileTypes":
      return "Accepted file types";
    case "metaobjectDefinitionId":
      return "Metaobject definition";
    case "listMin":
      return "Minimum items";
    case "listMax":
      return "Maximum items";
    case "scaleMin":
      return "Lowest rating";
    case "scaleMax":
      return "Highest rating";
  }
}
