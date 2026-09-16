import { formatMoney, parseMoney } from "@/lib/money";
import { MEASUREMENT_UNITS, readValue, resolveType, type Measurement, type Money, type Rating } from "./types";

/**
 * Short, human-readable rendering of a stored value for read-only places (unstructured values,
 * entry tables). References render as their ids here; screens that can resolve them pass labels.
 */
export function displayValue(typeName: string, stored: string, labels: Record<string, string> = {}): string {
  const t = resolveType(typeName);
  if (!t) return stored;
  const one = (value: unknown): string => {
    if (value == null) return "";
    switch (t.base) {
      case "boolean":
        return value ? "True" : "False";
      case "money": {
        const m = value as Money;
        const minor = parseMoney(m.amount, m.currency_code);
        return minor == null ? `${m.amount} ${m.currency_code}` : formatMoney(minor, m.currency_code);
      }
      case "weight":
      case "volume":
      case "dimension": {
        const m = value as Measurement;
        const unit = MEASUREMENT_UNITS[t.base].find((u) => u.value === m.unit)?.label ?? m.unit;
        return `${m.value} ${unit}`;
      }
      case "rating": {
        const r = value as { value: number; scale_max: number } & Partial<Rating>;
        return `${r.value} / ${r.scale_max}`;
      }
      case "json":
        return JSON.stringify(value);
      case "rich_text_field":
        return String(value)
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      case "date_time":
        return String(value).replace("T", " ").slice(0, 16);
      default:
        if (t.spec.reference) return labels[String(value)] ?? String(value);
        return String(value);
    }
  };
  const parsed = readValue(typeName, stored);
  if (parsed === null) return stored;
  if (t.list) return (parsed as unknown[]).map(one).join(", ");
  return one(parsed);
}
