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

// ───────────── a wall clock in a store's zone ─────────────

/**
 * How far ahead of UTC a zone is at one instant, in milliseconds. `Intl` is the only time-zone
 * database in the runtime, so the offset is read by asking it what the wall clock says there and
 * comparing that with UTC.
 */
function zoneOffsetMs(instant: Date, timeZone: string | null | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zoneOrUtc(timeZone),
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  // the instant truncated to the second, because the parts above have no milliseconds in them
  return wall - Math.floor(instant.getTime() / 1000) * 1000;
}

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/**
 * What a `datetime-local` value means when the field promises a *particular* zone rather than the
 * browser's: "2026-03-10T09:00" typed under "times are in the store's zone" is 09:00 there, whoever
 * typed it and wherever they were sitting.
 *
 * `new Date("2026-03-10T09:00")` would read it in the browser's zone instead, which is right for a
 * field labelled with the browser's zone (the discounts form does exactly that) and wrong for one
 * labelled with the store's.
 *
 * Two passes: the first guess subtracts the zone's offset at the wall-clock instant, which is only
 * the wrong offset across a daylight-saving change, and the second subtracts the offset at that
 * guess. The two edge cases resolve rather than fail — a local time that does not exist (inside the
 * spring-forward gap) lands an hour before the clocks jump, and one that happens twice lands on the
 * first of them. Both are an hour out at most, on two nights a year, for a scheduled send whose own
 * dialog says it goes out within ten minutes of the time chosen.
 */
export function zonedInputToIso(value: string, timeZone: string | null | undefined): string | null {
  const m = LOCAL_INPUT.exec(value.trim());
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(wall)) return null;
  const once = wall - zoneOffsetMs(new Date(wall), timeZone);
  const instant = wall - zoneOffsetMs(new Date(once), timeZone);
  return Number.isNaN(instant) ? null : new Date(instant).toISOString();
}

/** The way back: an instant as the "YYYY-MM-DDTHH:mm" a `datetime-local` input shows in `timeZone`. */
export function isoToZonedInput(value: string | Date | null | undefined, timeZone: string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() + zoneOffsetMs(date, timeZone)).toISOString().slice(0, 16);
}
