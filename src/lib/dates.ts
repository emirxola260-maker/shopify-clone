/**
 * Dates and times as the admin shows them: always in the store's IANA time zone, so a label
 * rendered on the server reads the same for every staff member. Pure and framework-free.
 */

function zoneOrUtc(timeZone: string | null | undefined) {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "Sep 14, 2026" */
export function shortDateLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "short", day: "numeric", year: "numeric" }).format(date);
}

/** "September 14, 2026" */
export function longDateLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "long", day: "numeric", year: "numeric" }).format(date);
}

/** "3:04 pm" */
export function timeLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), hour: "numeric", minute: "2-digit" })
    .format(date)
    .replace(/\s*([AP]M)$/i, (_, m: string) => ` ${m.toLowerCase()}`);
}

/** "September 14, 2026 at 3:04 pm" */
export function dateTimeLabel(date: Date, timeZone?: string | null) {
  return `${longDateLabel(date, timeZone)} at ${timeLabel(date, timeZone)}`;
}

/** A calendar date stored at midnight UTC (an expiry, a birthday): "Dec 31, 2026". */
export function calendarDateLabel(date: Date) {
  return shortDateLabel(date, "UTC");
}

/** "2026-12-31" for a date input (calendar dates are stored at midnight UTC). */
export function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}
