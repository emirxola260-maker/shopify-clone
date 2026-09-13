/**
 * Money helpers. Amounts are integers in the currency's minor unit.
 */
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export function minorUnitDigits(currency: string) {
  const c = currency.toUpperCase();
  if (ZERO_DECIMAL.has(c)) return 0;
  if (THREE_DECIMAL.has(c)) return 3;
  return 2;
}

export function formatMoney(amount: number, currency: string, locale = "en-US") {
  const digits = minorUnitDigits(currency);
  return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
    amount / 10 ** digits,
  );
}

/** "12.50" → 1250 (minor units). Rejects NaN and more decimals than the currency allows. */
export function parseMoney(input: string, currency: string): number | null {
  const digits = minorUnitDigits(currency);
  const cleaned = input.replace(/[^0-9.,-]/g, "").replace(/,/g, "");
  if (!cleaned || cleaned === "-" || cleaned === ".") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  const minor = Math.round(n * 10 ** digits);
  if (Math.abs(minor / 10 ** digits - n) > 1e-9) return null;
  return minor;
}

export function toMajor(amount: number, currency: string) {
  return amount / 10 ** minorUnitDigits(currency);
}

export function toMajorString(amount: number, currency: string) {
  return toMajor(amount, currency).toFixed(minorUnitDigits(currency));
}

/** Split `total` across `weights` proportionally so the parts sum exactly to total (largest remainder). */
export function splitProportionally(total: number, weights: number[]): number[] {
  const base = weights.reduce((a, b) => a + b, 0);
  if (base <= 0 || weights.length === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / base);
  const parts = raw.map((r) => Math.floor(r));
  let remainder = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    parts[i] += 1;
    remainder -= 1;
  }
  return parts;
}

/** round(amount × bps / 10000), half up. */
export function applyBps(amount: number, bps: number) {
  return Math.round((amount * bps) / 10000);
}
