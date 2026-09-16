/**
 * Date ranges for analytics, always in the store's time zone (Store.ianaTimezone).
 *
 * Pure: no I/O and no implicit clock (callers pass `now`). A "day key" is a calendar date
 * "YYYY-MM-DD" in the store zone; calendar arithmetic on day keys is done in UTC, where there is no
 * daylight saving, and only the conversion of a day key to the instant it starts looks at the zone.
 *
 * Day boundaries are DST-safe: a day starts at the first instant whose wall-clock date (in the
 * zone) is that day, so a spring-forward day is 23 hours long, a fall-back day 25 hours, and a
 * zone that skips midnight (e.g. America/Santiago) starts the day at 01:00. Postgres buckets rows
 * the same way (`(ts AT TIME ZONE 'UTC') AT TIME ZONE zone`), so a row's bucket and the range bounds
 * computed here always agree.
 */

export type DayKey = string;

export const RANGE_PRESETS = ["today", "yesterday", "last_7_days", "last_30_days", "last_90_days", "last_12_months"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export type RangeKind = RangePreset | "custom";

export const COMPARE_MODES = ["previous_period", "previous_year", "none"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

export type Granularity = "hour" | "day" | "month";

export const PRESET_LABELS: Record<RangePreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last_7_days: "Last 7 days",
  last_30_days: "Last 30 days",
  last_90_days: "Last 90 days",
  last_12_months: "Last 12 months",
};

export const COMPARE_LABELS: Record<CompareMode, string> = {
  previous_period: "Previous period",
  previous_year: "Previous year",
  none: "No comparison",
};

/** A resolved range: inclusive calendar days in the store zone and the half-open instant interval [start, end). */
export type DateRange = {
  kind: RangeKind;
  since: DayKey;
  until: DayKey;
  start: Date;
  end: Date;
  granularity: Granularity;
  timeZone: string;
};

export type Bucket = { key: string; label: string };

/** Longest custom range accepted (two years). */
export const MAX_RANGE_DAYS = 731;
/** Ranges up to this many days are shown per day; longer ones per month. */
export const MAX_DAILY_DAYS = 92;
const MIN_DAY = "2000-01-01";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

// ───────────────────────── zones ─────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True for a zone name the runtime knows (an IANA zone such as "Europe/Istanbul" or "UTC"). */
export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The store zone, or UTC when the stored name is unusable. */
export function safeTimeZone(timeZone: string | null | undefined): string {
  return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

/** Wall-clock parts of an instant in a zone. */
export function zonedParts(instant: Date | number, timeZone: string) {
  const parts = formatter(timeZone).formatToParts(new Date(instant));
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: n("year"), month: n("month"), day: n("day"), hour: n("hour") % 24, minute: n("minute"), second: n("second") };
}

/** UTC offset of the zone at an instant, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(instant: number, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(instant / 1000) * 1000;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The calendar date of an instant in the zone. */
export function dayKeyOf(instant: Date | number, timeZone: string): DayKey {
  const p = zonedParts(instant, timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Today's date in the zone. */
export function todayKey(timeZone: string, now: Date = new Date()): DayKey {
  return dayKeyOf(now, timeZone);
}

/**
 * The first instant of a calendar day in the zone. Two offset passes find local midnight; when
 * midnight does not exist (a DST jump at 00:00) the day starts at the transition, found by a
 * binary search for the first second whose wall date is `day`.
 */
export function startOfZonedDay(day: DayKey, timeZone: string): Date {
  const [y, m, d] = parseDayKey(day);
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - zoneOffsetMs(wall, timeZone);
  t = wall - zoneOffsetMs(t, timeZone);
  if (dayKeyOf(t, timeZone) === day && dayKeyOf(t - 1000, timeZone) < day) return new Date(t);
  let lo = t - 6 * HOUR_MS;
  let hi = t + 6 * HOUR_MS;
  while (dayKeyOf(lo, timeZone) >= day) lo -= 6 * HOUR_MS;
  while (dayKeyOf(hi, timeZone) < day) hi += 6 * HOUR_MS;
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
    if (dayKeyOf(mid, timeZone) >= day) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

// ───────────────────────── calendar arithmetic ─────────────────────────

export function isDayKey(value: unknown): value is DayKey {
  if (typeof value !== "string") return false;
  const m = DAY_KEY.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

function parseDayKey(day: DayKey): [number, number, number] {
  const m = DAY_KEY.exec(day);
  if (!m) throw new RangeError(`Not a date: ${day}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function keyFromUtc(ms: number): DayKey {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(day: DayKey, n: number): DayKey {
  const [y, m, d] = parseDayKey(day);
  return keyFromUtc(Date.UTC(y, m - 1, d) + n * DAY_MS);
}

/** Same day of the month `n` months later, clamped to the month's last day (Mar 31 − 1 month = Feb 28/29). */
export function addMonths(day: DayKey, n: number): DayKey {
  const [y, m, d] = parseDayKey(day);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return keyFromUtc(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}

export function addYears(day: DayKey, n: number): DayKey {
  return addMonths(day, n * 12);
}

/** Whole days from a to b (b − a). */
export function diffDays(a: DayKey, b: DayKey): number {
  const [ya, ma, da] = parseDayKey(a);
  const [yb, mb, db] = parseDayKey(b);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / DAY_MS);
}

export function firstOfMonth(day: DayKey): DayKey {
  return `${day.slice(0, 8)}01`;
}

/** Calendar months touched by [since, until] (Jan 31 – Feb 1 touches 2). */
function monthsSpanned(since: DayKey, until: DayKey): number {
  const [ys, ms] = parseDayKey(since);
  const [yu, mu] = parseDayKey(until);
  return (yu - ys) * 12 + (mu - ms) + 1;
}

// ───────────────────────── ranges ─────────────────────────

export function granularityFor(since: DayKey, until: DayKey): Granularity {
  const days = diffDays(since, until) + 1;
  if (days <= 1) return "hour";
  return days <= MAX_DAILY_DAYS ? "day" : "month";
}

function build(kind: RangeKind, since: DayKey, until: DayKey, timeZone: string, granularity = granularityFor(since, until)): DateRange {
  return { kind, since, until, start: startOfZonedDay(since, timeZone), end: startOfZonedDay(addDays(until, 1), timeZone), granularity, timeZone };
}

/**
 * Presets end today (inclusive) in the store zone: "Last 7 days" is today and the 6 days before it.
 * "Last 12 months" is the current month and the 11 before it, per month.
 */
export function presetRange(preset: RangePreset, timeZone: string, now: Date = new Date()): DateRange {
  const today = todayKey(timeZone, now);
  switch (preset) {
    case "today":
      return build(preset, today, today, timeZone);
    case "yesterday": {
      const y = addDays(today, -1);
      return build(preset, y, y, timeZone);
    }
    case "last_7_days":
      return build(preset, addDays(today, -6), today, timeZone);
    case "last_30_days":
      return build(preset, addDays(today, -29), today, timeZone);
    case "last_90_days":
      return build(preset, addDays(today, -89), today, timeZone);
    case "last_12_months":
      return build(preset, addMonths(firstOfMonth(today), -11), today, timeZone, "month");
  }
}

export type RangeInput = { range?: string | null; since?: string | null; until?: string | null; compare?: string | null };

export type ResolvedRange = {
  range: DateRange;
  compare: CompareMode;
  comparison: DateRange | null;
  /** set when the requested custom range was unusable and the default was used instead */
  problem: string | null;
};

function isPreset(value: unknown): value is RangePreset {
  return typeof value === "string" && (RANGE_PRESETS as readonly string[]).includes(value);
}

function isCompareMode(value: unknown): value is CompareMode {
  return typeof value === "string" && (COMPARE_MODES as readonly string[]).includes(value);
}

/**
 * Turn URL parameters (?range=last_7_days or ?since=…&until=…, &compare=…) into ranges.
 * Custom ranges must be real dates, since ≤ until, at most two years long and not before 2000 or
 * more than a year ahead; anything else falls back to `fallback` with a problem message.
 */
export function resolveRange(input: RangeInput, timeZone: string, now: Date = new Date(), fallback: RangePreset = "last_30_days", defaultCompare: CompareMode = "previous_period"): ResolvedRange {
  const compare = isCompareMode(input.compare) ? input.compare : defaultCompare;
  let problem: string | null = null;
  let range: DateRange;
  const customRequested = input.range === "custom" || (!input.range && (input.since || input.until));
  if (customRequested) {
    const since = input.since ?? "";
    const until = input.until ?? input.since ?? "";
    const latest = addYears(todayKey(timeZone, now), 1);
    if (!isDayKey(since) || !isDayKey(until)) problem = "Enter valid start and end dates.";
    else if (since > until) problem = "The start date must be on or before the end date.";
    else if (since < MIN_DAY || until > latest) problem = "Choose dates between 2000 and next year.";
    else if (diffDays(since, until) + 1 > MAX_RANGE_DAYS) problem = "Choose a range of two years or less.";
    range = problem ? presetRange(fallback, timeZone, now) : build("custom", since, until, timeZone);
  } else {
    range = presetRange(isPreset(input.range) ? input.range : fallback, timeZone, now);
  }
  return { range, compare, comparison: comparisonRange(range, compare), problem };
}

/**
 * The period a range is compared with. "previous_period": the same number of days right before it
 * (per-month ranges step back by the months they span, so months line up); "previous_year": the
 * same dates one year earlier.
 */
export function comparisonRange(range: DateRange, mode: CompareMode): DateRange | null {
  if (mode === "none") return null;
  const { since, until, timeZone, granularity } = range;
  if (mode === "previous_year") return build(range.kind, addYears(since, -1), addYears(until, -1), timeZone, granularity);
  if (granularity === "month") {
    const months = monthsSpanned(since, until);
    return build(range.kind, addMonths(since, -months), addMonths(until, -months), timeZone, granularity);
  }
  const days = diffDays(since, until) + 1;
  return build(range.kind, addDays(since, -days), addDays(since, -1), timeZone, granularity);
}

// ───────────────────────── buckets ─────────────────────────

/** to_char() pattern that produces bucket keys in SQL; must match bucketKeyOf. */
export const SQL_BUCKET_FORMAT: Record<Granularity, string> = {
  hour: 'YYYY-MM-DD"T"HH24',
  day: "YYYY-MM-DD",
  month: "YYYY-MM",
};

/** Bucket key of an instant (same format as SQL_BUCKET_FORMAT). */
export function bucketKeyOf(instant: Date | number, granularity: Granularity, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  const day = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
  if (granularity === "month") return day.slice(0, 7);
  if (granularity === "day") return day;
  return `${day}T${pad(p.hour)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Sep 14", "Sep 14, 2025" (with year), "Sep 2026", "2 PM". */
export function bucketLabel(key: string, granularity: Granularity, withYear = false): string {
  if (granularity === "month") return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  if (granularity === "hour") {
    const h = Number(key.slice(11, 13));
    return h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`;
  }
  const label = `${MONTHS[Number(key.slice(5, 7)) - 1]} ${Number(key.slice(8, 10))}`;
  return withYear ? `${label}, ${key.slice(0, 4)}` : label;
}

/** Every bucket of a range, in order (hours as the zone's wall clock shows them). */
export function rangeBuckets(range: DateRange): Bucket[] {
  const { granularity, since, until, timeZone } = range;
  const withYear = since.slice(0, 4) !== until.slice(0, 4);
  if (granularity === "day") {
    const out: Bucket[] = [];
    for (let d = since; d <= until; d = addDays(d, 1)) out.push({ key: d, label: bucketLabel(d, "day", withYear) });
    return out;
  }
  if (granularity === "month") {
    const out: Bucket[] = [];
    for (let d = firstOfMonth(since); d <= until; d = addMonths(d, 1)) {
      const key = d.slice(0, 7);
      out.push({ key, label: bucketLabel(key, "month") });
    }
    return out;
  }
  // hours: step through the range in 15-minute steps (offsets can be :30 or :45) and keep each
  // wall-clock hour once; a fall-back hour appears once, a skipped hour not at all
  const seen = new Set<string>();
  const out: Bucket[] = [];
  for (let t = range.start.getTime(); t < range.end.getTime(); t += 15 * 60_000) {
    const key = bucketKeyOf(t, "hour", timeZone);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: bucketLabel(key, "hour") });
  }
  return out;
}

// ───────────────────────── labels ─────────────────────────

function dayLabel(day: DayKey, withYear: boolean) {
  return bucketLabel(day, "day", withYear);
}

/** "Sep 14, 2026" or "Sep 8–14, 2026" or "Dec 28, 2025–Jan 3, 2026". */
export function formatRangeLabel(range: Pick<DateRange, "since" | "until">): string {
  const { since, until } = range;
  if (since === until) return dayLabel(since, true);
  if (since.slice(0, 4) !== until.slice(0, 4)) return `${dayLabel(since, true)}–${dayLabel(until, true)}`;
  if (since.slice(0, 7) === until.slice(0, 7)) return `${dayLabel(since, false)}–${Number(until.slice(8, 10))}, ${until.slice(0, 4)}`;
  return `${dayLabel(since, false)}–${dayLabel(until, true)}`;
}

/** Name of the range for headings: the preset's label, or its dates. */
export function rangeTitle(range: Pick<DateRange, "kind" | "since" | "until">): string {
  return range.kind === "custom" ? formatRangeLabel(range) : PRESET_LABELS[range.kind];
}

/** URL parameters that reproduce a resolved range (for links between analytics pages). */
export function rangeSearchParams(range: Pick<DateRange, "kind" | "since" | "until">, compare?: CompareMode): URLSearchParams {
  const sp = new URLSearchParams();
  if (range.kind === "custom") {
    sp.set("since", range.since);
    sp.set("until", range.until);
  } else {
    sp.set("range", range.kind);
  }
  if (compare) sp.set("compare", compare);
  return sp;
}
