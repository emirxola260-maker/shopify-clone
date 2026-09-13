/**
 * Date and reference formatting shared by the orders index and the abandoned-checkout pages.
 * Pure and deterministic: callers pass `now` and the store's IANA time zone, so the labels
 * are computed once on the server and never differ between server and client renders.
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

/** "3:04 pm" */
function clock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
    .format(date)
    // ICU puts a narrow no-break space before AM/PM; \s covers it
    .replace(/\s*([AP]M)$/i, (_, meridiem: string) => ` ${meridiem.toLowerCase()}`);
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
  const time = clock(date, zone);
  if (daysAgo === 0) return `Today at ${time}`;
  if (daysAgo === 1) return `Yesterday at ${time}`;
  if (daysAgo > 1 && daysAgo < 7) return `${new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(date)} at ${time}`;
  const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" }).format(date);
  return then.year === today.year ? `${monthDay} at ${time}` : `${monthDay}, ${then.year}`;
}

/** Full date for tooltips and page subtitles: "September 13, 2026 at 3:04 pm". */
export function longDateLabel(date: Date, timeZone?: string | null): string {
  const zone = zoneOrUtc(timeZone);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "long", day: "numeric", year: "numeric" }).format(date);
  return `${day} at ${clock(date, zone)}`;
}

/** Short, human-friendly checkout reference from a cart id (the random tail of the UUID). */
export function checkoutRef(cartId: string): string {
  return `#${cartId.replace(/-/g, "").slice(-8).toUpperCase()}`;
}

export type RecoveryStatus = { label: "Not sent" | "Scheduled" | "Sent" | "Recovered"; tone: "success" | "info" | "neutral" | "warning" };

/** Recovery email status shown for an abandoned checkout. */
export function recoveryStatus(checkout: { recoveryEmailState: string; recoveredAt: Date | null }): RecoveryStatus {
  if (checkout.recoveredAt) return { label: "Recovered", tone: "success" };
  if (checkout.recoveryEmailState === "SENT") return { label: "Sent", tone: "neutral" };
  if (checkout.recoveryEmailState === "SCHEDULED") return { label: "Scheduled", tone: "info" };
  return { label: "Not sent", tone: "warning" };
}

/** "US" → "United States" (falls back to the code). */
export function regionName(countryCode: string | null | undefined): string | null {
  if (!countryCode) return null;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(countryCode.toUpperCase()) ?? countryCode;
  } catch {
    return countryCode;
  }
}
