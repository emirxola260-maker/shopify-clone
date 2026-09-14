/**
 * Display helpers for the customer screens. Pure and deterministic: callers pass the store's IANA
 * time zone (and `now` where it matters), so labels computed on the server match every render.
 */
import { countryName } from "@/lib/countries";

export type MarketingState = "NOT_SUBSCRIBED" | "PENDING" | "SUBSCRIBED" | "UNSUBSCRIBED" | "REDACTED" | "INVALID";
export type OptInLevel = "SINGLE_OPT_IN" | "CONFIRMED_OPT_IN" | "UNKNOWN";
export type CustomerState = "ENABLED" | "INVITED" | "DISABLED" | "DECLINED";

export const MARKETING_STATE_LABELS: Readonly<Record<MarketingState, string>> = {
  SUBSCRIBED: "Subscribed",
  NOT_SUBSCRIBED: "Not subscribed",
  PENDING: "Pending confirmation",
  UNSUBSCRIBED: "Unsubscribed",
  REDACTED: "Redacted",
  INVALID: "Invalid",
};

export const OPT_IN_LEVEL_LABELS: Readonly<Record<OptInLevel, string>> = {
  SINGLE_OPT_IN: "Single opt-in",
  CONFIRMED_OPT_IN: "Confirmed opt-in",
  UNKNOWN: "Unknown",
};

type NameLike = { firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null };

/** "Jane Doe", else the email, else the phone, else "Unnamed customer". */
export function customerDisplayName(c: NameLike): string {
  const name = [c.firstName, c.lastName].filter((p) => p && p.trim()).join(" ").trim();
  return name || c.email || c.phone || "Unnamed customer";
}

type AddressLike = { city?: string | null; provinceCode?: string | null; province?: string | null; countryCode?: string | null; country?: string | null };

/**
 * "Springfield IL, United States", or "London, Greater London, United Kingdom" for a region
 * without a code (parts that are missing are left out; "" when nothing is known).
 */
export function locationLabel(a: AddressLike | null | undefined): string {
  if (!a) return "";
  const city = a.city?.trim();
  const code = a.provinceCode?.trim();
  const place = code ? [city, code].filter(Boolean).join(" ") : [city, a.province?.trim()].filter(Boolean).join(", ");
  const country = a.countryCode ? countryName(a.countryCode.toUpperCase()) : (a.country ?? "");
  return [place, country].filter(Boolean).join(", ");
}

/**
 * Customer account status for the admin. Customer.state defaults to ENABLED, so whether the
 * customer actually has an account comes from the linked user.
 */
export function accountStatusLabel(c: { state: CustomerState; userId: string | null }): string {
  if (c.state === "DISABLED") return "Account disabled";
  if (c.state === "INVITED") return "Invited to create an account";
  if (c.state === "DECLINED") return "Declined the account invitation";
  return c.userId ? "Has an account" : "No account yet";
}

type FullAddress = AddressLike & { firstName?: string | null; lastName?: string | null; company?: string | null; address1?: string | null; address2?: string | null; zip?: string | null; phone?: string | null };

/** Multi-line postal address for cards. */
export function addressLines(a: FullAddress | null | undefined): string[] {
  if (!a) return [];
  return [
    [a.firstName, a.lastName].filter(Boolean).join(" "),
    a.company,
    a.address1,
    a.address2,
    [a.city, a.provinceCode ?? a.province, a.zip].filter(Boolean).join(" "),
    a.countryCode ? countryName(a.countryCode.toUpperCase()) : a.country,
    a.phone,
  ].filter((x): x is string => Boolean(x && String(x).trim()));
}

function zoneOrUtc(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "3:04 pm" in the store's time zone. */
export function timeLabel(date: Date, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), hour: "numeric", minute: "2-digit" })
    .format(date)
    .replace(/\s*([AP]M)$/i, (_, meridiem: string) => ` ${meridiem.toLowerCase()}`);
}

/** "September 13, 2026" in the store's time zone. */
export function dateLabel(date: Date, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "long", day: "numeric", year: "numeric" }).format(date);
}

/** "Sep 13, 2026" in the store's time zone. */
export function shortDateLabel(date: Date, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUtc(timeZone), month: "short", day: "numeric", year: "numeric" }).format(date);
}

/** "September 13, 2026 at 3:04 pm". */
export function longDateLabel(date: Date, timeZone?: string | null): string {
  return `${dateLabel(date, timeZone)} at ${timeLabel(date, timeZone)}`;
}

/** How long someone has been a customer: "Customer for 3 months", "Customer since today". */
export function customerForLabel(createdAt: Date, now: Date): string {
  const days = Math.floor((now.getTime() - createdAt.getTime()) / 86_400_000);
  if (days < 1) return "Customer since today";
  if (days < 30) return `Customer for ${days} day${days === 1 ? "" : "s"}`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `Customer for ${months} month${months === 1 ? "" : "s"}`;
  const years = Math.floor(days / 365.25);
  return `Customer for ${years} year${years === 1 ? "" : "s"}`;
}

/** "a, b and c" */
export function joinWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
