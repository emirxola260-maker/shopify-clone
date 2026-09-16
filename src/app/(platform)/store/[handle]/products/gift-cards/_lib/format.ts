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

export { dateTimeLabel, longDateLabel, shortDateLabel, timeLabel, isoDate } from "@/lib/dates";

/** An expiry date (a calendar date stored at midnight UTC): "Dec 31, 2026". */
export { calendarDateLabel as expiryLabel } from "@/lib/dates";
