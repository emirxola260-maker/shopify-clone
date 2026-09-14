/**
 * Display helpers shared by every orders screen (index, order page, fulfill, refund, drafts,
 * abandoned checkouts, packing slip). Pure and deterministic: callers pass `now` and the store's
 * IANA time zone, so labels are computed once on the server and match between renders.
 */

const DAY_MS = 86_400_000;

function zoneOrUtc(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** Calendar day (days since epoch) of `date` as seen in `timeZone`. */
function calendarDay(date: Date, timeZone: string): { day: number; year: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const year = pick("year");
  return { year, day: Date.UTC(year, pick("month") - 1, pick("day")) / DAY_MS };
}

/** "3:04 pm" in the store's time zone. */
export function timeLabel(date: Date, timeZone?: string | null): string {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), hour: "numeric", minute: "2-digit" })
      .format(date)
      // ICU puts a narrow no-break space before AM/PM; \s covers it
      .replace(/\s*([AP]M)$/i, (_, meridiem: string) => ` ${meridiem.toLowerCase()}`)
  );
}

/** "September 13, 2026" in the store's time zone. */
export function dateLabel(date: Date, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "long", day: "numeric", year: "numeric" }).format(date);
}

/** Full date and time for page subtitles, cards and tooltips: "September 13, 2026 at 3:04 pm". */
export function longDateLabel(date: Date, timeZone?: string | null): string {
  return `${dateLabel(date, timeZone)} at ${timeLabel(date, timeZone)}`;
}

/**
 * Compact list date: "Today at 3:04 pm", "Yesterday at 9:12 am", "Friday at 1:30 pm",
 * "Sep 3 at 11:10 am" (this year) or "Sep 3, 2025" (older).
 */
export function listDateLabel(date: Date, now: Date, timeZone?: string | null): string {
  const zone = zoneOrUtc(timeZone);
  const then = calendarDay(date, zone);
  const today = calendarDay(now, zone);
  const daysAgo = today.day - then.day;
  const time = timeLabel(date, zone);
  if (daysAgo === 0) return `Today at ${time}`;
  if (daysAgo === 1) return `Yesterday at ${time}`;
  if (daysAgo > 1 && daysAgo < 7) return `${new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(date)} at ${time}`;
  const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" }).format(date);
  return then.year === today.year ? `${monthDay} at ${time}` : `${monthDay}, ${then.year}`;
}

/** "US" → "United States" (falls back to the upper-cased code; "" for no code). */
export function countryName(code: string | null | undefined): string {
  if (!code) return "";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

const CHANNELS: Record<string, string> = { web: "Online Store", draft_order: "Draft Orders", admin: "Admin", pos: "Point of Sale" };

/** Sales channel an order came from, by Order.sourceName ("web" → "Online Store"). */
export function channelLabel(sourceName: string): string {
  return CHANNELS[sourceName] ?? sourceName.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Cancel reasons in the order the cancel dialog offers them (values of Order.cancelReason). */
export const CANCEL_REASONS = [
  { value: "CUSTOMER", label: "Customer changed/cancelled order" },
  { value: "FRAUD", label: "Fraudulent order" },
  { value: "INVENTORY", label: "Items unavailable" },
  { value: "DECLINED", label: "Payment declined" },
  { value: "STAFF", label: "Staff error" },
  { value: "OTHER", label: "Other" },
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number]["value"];

export function cancelReasonLabel(reason: string): string {
  return CANCEL_REASONS.find((r) => r.value === reason)?.label ?? reason;
}

/** FulfillmentHold.reason → label. */
export const HOLD_REASON_LABELS: Readonly<Record<string, string>> = {
  AWAITING_PAYMENT: "Awaiting payment",
  INVENTORY_OUT_OF_STOCK: "Inventory out of stock",
  INCORRECT_ADDRESS: "Incorrect address",
  HIGH_RISK_OF_FRAUD: "High risk of fraud",
  OTHER: "Other",
};

export function holdReasonLabel(reason: string): string {
  return HOLD_REASON_LABELS[reason] ?? reason;
}

/**
 * How a fulfillment order is delivered: the rate name for shipping ("Standard"), "Pickup (In-store
 * pickup)", "Local delivery (…)" or "No delivery required". `name` is FulfillmentOrder.deliveryMethodName,
 * `fallbackTitle` the order's shipping line title.
 */
export function deliveryMethodLabel(type: "SHIPPING" | "PICK_UP" | "LOCAL" | "NONE", name: string | null, fallbackTitle: string | null = null): string {
  const label = name ?? fallbackTitle;
  switch (type) {
    case "PICK_UP":
      return label ? `Pickup (${label})` : "Pickup";
    case "LOCAL":
      return label ? `Local delivery (${label})` : "Local delivery";
    case "NONE":
      return "No delivery required";
    default:
      return label ?? "Shipping";
  }
}
