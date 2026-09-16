/**
 * Display helpers for the gift card screens. Pure and deterministic: callers pass `now` and the
 * store's IANA time zone, so labels computed on the server match every render.
 */

const DAY_MS = 86_400_000;

export type GiftCardState = "active" | "deactivated" | "expired" | "empty";

export const GIFT_CARD_STATE_LABELS: Readonly<Record<GiftCardState, string>> = {
  active: "Active",
  deactivated: "Deactivated",
  expired: "Expired",
  empty: "Empty",
};

/**
 * Where a card stands, the way checkout sees it: deactivated first, then expired (the expiry date
 * is a calendar date, usable through the end of that day in UTC), then no balance left.
 */
export function giftCardState(card: { enabled: boolean; deactivatedAt: Date | null; expiresOn: Date | null; balance: number }, now: Date): GiftCardState {
  if (!card.enabled || card.deactivatedAt) return "deactivated";
  if (card.expiresOn && card.expiresOn.getTime() + DAY_MS <= now.getTime()) return "expired";
  if (card.balance <= 0) return "empty";
  return "active";
}

/** "•••• ABCD": the admin never shows more of a code than its last four characters. */
export function maskedCode(lastCharacters: string) {
  return `•••• ${lastCharacters.trim().toUpperCase()}`;
}

function zoneOrUtc(timeZone: string | null | undefined) {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "Sep 14, 2026" in the store's time zone. */
export function shortDateLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "short", day: "numeric", year: "numeric" }).format(date);
}

/** "September 14, 2026" in the store's time zone. */
export function longDateLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "long", day: "numeric", year: "numeric" }).format(date);
}

/** "3:04 pm" in the store's time zone. */
export function timeLabel(date: Date, timeZone?: string | null) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), hour: "numeric", minute: "2-digit" })
    .format(date)
    .replace(/\s*([AP]M)$/i, (_, m: string) => ` ${m.toLowerCase()}`);
}

/** "September 14, 2026 at 3:04 pm" in the store's time zone. */
export function dateTimeLabel(date: Date, timeZone?: string | null) {
  return `${longDateLabel(date, timeZone)} at ${timeLabel(date, timeZone)}`;
}

/** An expiry date (a calendar date stored at midnight UTC): "Dec 31, 2026". */
export function expiryLabel(date: Date) {
  return shortDateLabel(date, "UTC");
}

/** "2026-12-31" for a date input (calendar dates are stored at midnight UTC). */
export function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}
