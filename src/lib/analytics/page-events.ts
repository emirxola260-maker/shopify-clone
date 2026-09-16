/**
 * What a storefront page view means for analytics, derived from its URL. Pure and dependency-free
 * so the storefront beacon can ship it to the browser. The server resolves handles to ids.
 */

export const ANALYTICS_COOKIES = { visitor: "_sc_v", session: "_sc_s" } as const;
/** first-party visitor cookie: one year */
export const VISITOR_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
/** session cookie: 30 minutes, renewed by every event */
export const SESSION_MAX_AGE_SECONDS = 30 * 60;
export const EVENTS_ENDPOINT = "/api/events";
export const MAX_EVENTS_PER_REQUEST = 20;

/** Visitor and session ids: random, URL-safe, 16–64 characters. */
export const ANALYTICS_ID = /^[A-Za-z0-9_-]{16,64}$/;

export function isAnalyticsId(value: unknown): value is string {
  return typeof value === "string" && ANALYTICS_ID.test(value);
}

export type ClientEventType = "PAGE_VIEW" | "PRODUCT_VIEW" | "COLLECTION_VIEW" | "SEARCH" | "CART_VIEW";

export type ClientEvent = {
  type: ClientEventType;
  path?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  productHandle?: string;
  collectionHandle?: string;
  searchQuery?: string;
};

const UTM_KEYS = [
  ["utm_source", "utmSource"],
  ["utm_medium", "utmMedium"],
  ["utm_campaign", "utmCampaign"],
  ["utm_term", "utmTerm"],
  ["utm_content", "utmContent"],
] as const;

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The events for one page view: always PAGE_VIEW (with UTM parameters from the query string), plus
 * PRODUCT_VIEW on /products/{handle}, COLLECTION_VIEW on /collections/{handle}, SEARCH on /search
 * with a query, CART_VIEW on /cart. `pathname` is the storefront path without its link prefix.
 */
export function pageEvents(pathname: string, search: string, referrer: string | null): ClientEvent[] {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const view: ClientEvent = { type: "PAGE_VIEW", path: pathname || "/" };
  if (referrer) view.referrer = referrer;
  for (const [param, key] of UTM_KEYS) {
    const value = params.get(param)?.trim();
    if (value) view[key] = value;
  }
  const events: ClientEvent[] = [view];
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "products" && segments.length === 2) events.push({ type: "PRODUCT_VIEW", path: view.path, productHandle: decodeSegment(segments[1]) });
  else if (segments[0] === "collections" && segments.length === 2) events.push({ type: "COLLECTION_VIEW", path: view.path, collectionHandle: decodeSegment(segments[1]) });
  else if (segments[0] === "search" && segments.length === 1) {
    const q = params.get("q")?.trim();
    if (q) events.push({ type: "SEARCH", path: view.path, searchQuery: q });
  } else if (segments[0] === "cart" && segments.length === 1) events.push({ type: "CART_VIEW", path: view.path });
  return events;
}

/** A random id for the visitor/session cookies (crypto.randomUUID where available). */
export function newAnalyticsId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
