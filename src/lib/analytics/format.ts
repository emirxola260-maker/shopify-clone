/**
 * Display formats for analytics values, shared by the dashboard, reports, CSV export and tests.
 */
import { formatMoney, toMajorString } from "@/lib/money";

export type ValueFormat = "money" | "count" | "percent" | "text";

const countFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percentFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const changeFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 1234 → "1,234" */
export function formatCount(value: number): string {
  return countFormat.format(value);
}

/** 2.9411 → "2.94%", 50 → "50%" */
export function formatPercent(value: number): string {
  return `${percentFormat.format(value)}%`;
}

/** Signed relative change: 12.4 → "↑ 12%", -3 → "↓ 3%", null → "—". */
export function formatChange(value: number | null): string {
  if (value === null) return "—";
  const rounded = Math.round(value);
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "↑" : "↓"} ${changeFormat.format(Math.abs(rounded))}%`;
}

export function formatValue(value: number | string | null | undefined, format: ValueFormat, currency: string): string {
  if (value === null || value === undefined) return "—";
  if (format === "text" || typeof value === "string") return String(value);
  if (format === "money") return formatMoney(value, currency);
  if (format === "percent") return formatPercent(value);
  return formatCount(value);
}

/** CSV value: money in major units ("12.50"), percent with two decimals, counts as integers. */
export function csvValue(value: number | string | null | undefined, format: ValueFormat, currency: string): string | number | null {
  if (value === null || value === undefined) return null;
  if (format === "text" || typeof value === "string") return String(value);
  if (format === "money") return toMajorString(value, currency);
  if (format === "percent") return value.toFixed(2);
  return value;
}
