import type { EventSubjectType } from "@/generated/prisma/client";
import type { StaffResource } from "./roles";

/**
 * Activity log vocabulary, shared by the server query and the filter UI (pure, no DB):
 * subject types with their labels, where each subject lives in the admin, and date bounds.
 */

/** Every subject the activity log can show, with its label and the permission needed to open it. */
export const ACTIVITY_SUBJECTS: readonly { type: EventSubjectType; label: string; resource: StaffResource }[] = [
  { type: "ORDER", label: "Orders", resource: "orders" },
  { type: "DRAFT_ORDER", label: "Draft orders", resource: "orders" },
  { type: "PRODUCT", label: "Products", resource: "products" },
  { type: "COLLECTION", label: "Collections", resource: "products" },
  { type: "GIFT_CARD", label: "Gift cards", resource: "products" },
  { type: "TRANSFER", label: "Transfers", resource: "products" },
  { type: "CUSTOMER", label: "Customers", resource: "customers" },
  { type: "DISCOUNT", label: "Discounts", resource: "discounts" },
  { type: "PAGE", label: "Pages", resource: "content" },
  { type: "BLOG", label: "Blogs", resource: "content" },
  { type: "ARTICLE", label: "Blog posts", resource: "content" },
  { type: "THEME", label: "Themes", resource: "content" },
  { type: "LOCATION", label: "Locations", resource: "settings" },
  { type: "STORE", label: "Store and staff", resource: "settings" },
];

export function isActivitySubject(value: string | undefined): value is EventSubjectType {
  return ACTIVITY_SUBJECTS.some((s) => s.type === value);
}

export function subjectLabel(type: EventSubjectType): string {
  return ACTIVITY_SUBJECTS.find((s) => s.type === type)?.label ?? type;
}

export function subjectResource(type: EventSubjectType): StaffResource {
  return ACTIVITY_SUBJECTS.find((s) => s.type === type)?.resource ?? "settings";
}

/** Admin page of an event's subject, relative to /store/{handle}. */
export function subjectPath(type: EventSubjectType, id: string, action: string): string {
  const enc = encodeURIComponent(id);
  switch (type) {
    case "ORDER":
      return `/orders/${enc}`;
    case "DRAFT_ORDER":
      return `/orders/drafts/${enc}`;
    case "PRODUCT":
      return `/products/${enc}`;
    case "COLLECTION":
      return `/products/collections/${enc}`;
    case "GIFT_CARD":
      return `/products/gift-cards/${enc}`;
    case "TRANSFER":
      return `/products/transfers/${enc}`;
    case "CUSTOMER":
      return `/customers/${enc}`;
    case "DISCOUNT":
      return `/discounts/${enc}`;
    case "PAGE":
      return `/online-store/pages/${enc}`;
    case "BLOG":
      return `/online-store/blogs/${enc}`;
    case "ARTICLE":
      return `/online-store/blogs/articles/${enc}`;
    case "THEME":
      return `/online-store/themes/${enc}`;
    case "LOCATION":
      return `/settings/locations/${enc}`;
    case "STORE":
      return STORE_ACTION_PATHS.find(([prefix]) => action.startsWith(prefix))?.[1] ?? "/settings";
  }
}

/**
 * Where a store-level action was taken, by the prefix its `Event.action` carries.
 *
 * Every STORE subject is gated on `settings` (subjectResource above), so a member who can only
 * read customers does not see campaign_* events in the activity log even though the campaign
 * screens are theirs. Known and accepted — see the Phase 5b groundwork notes in docs/PLAN.md.
 */
const STORE_ACTION_PATHS: readonly [prefix: string, path: string][] = [
  ["staff", "/settings/users"],
  ["role", "/settings/users"],
  ["webhook", "/settings/webhooks"],
  ["token", "/settings/apps"],
  ["market", "/settings/markets"],
  ["campaign", "/marketing/campaigns"],
  ["domain", "/settings/domains"],
  ["storefront_", "/online-store/preferences"],
  ["theme", "/online-store/themes"],
  ["page_", "/online-store/pages"],
  ["blog_", "/online-store/blogs"],
  ["article_", "/online-store/blogs"],
  ["redirect", "/online-store/redirects"],
];

const DAY_MS = 86_400_000;

/** Offset of `timeZone` from UTC at `instant`, in ms. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(
    new Date(instant),
  );
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"), pick("second")) - Math.floor(instant / 1000) * 1000;
}

function validZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "2026-09-14" when it names a real calendar day, else null. */
export function parseDay(value: string | undefined | null): string | null {
  const m = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? value! : null;
}

/**
 * Start of a calendar day ("2026-09-14") in the store's time zone as a UTC instant; `endOfDay`
 * gives the start of the next day (an exclusive bound). Null for anything that isn't a date.
 */
export function zonedDayBoundary(value: string | undefined | null, timeZone: string, endOfDay = false): Date | null {
  const day = parseDay(value);
  if (!day) return null;
  const [y, mo, d] = day.split("-").map(Number);
  const utcMidnight = Date.UTC(y, mo - 1, d) + (endOfDay ? DAY_MS : 0);
  const zone = validZone(timeZone);
  const guess = utcMidnight - zoneOffset(utcMidnight, zone);
  // a DST switch between the guess and the real instant moves the offset once more
  return new Date(utcMidnight - zoneOffset(guess, zone));
}
