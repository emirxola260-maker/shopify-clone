/**
 * Validation and normalization of storefront events sent by the beacon to POST /api/events.
 * Pure (zod only). Strings are clamped rather than rejected so a long URL never loses a page view;
 * the request as a whole is capped in bytes and in number of events.
 */
import * as z from "zod";
import { MAX_EVENTS_PER_REQUEST } from "./page-events";

/** Largest request body accepted, in bytes. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Event types a browser may send. Cart and checkout events are recorded by the server only. */
export const CLIENT_EVENT_TYPES = ["PAGE_VIEW", "PRODUCT_VIEW", "COLLECTION_VIEW", "SEARCH", "CART_VIEW"] as const;

/** Event types recorded server-side (cart and checkout), never accepted from the browser. */
export const SERVER_EVENT_TYPES = ["ADD_TO_CART", "REMOVE_FROM_CART", "CHECKOUT_STARTED", "CHECKOUT_CONTACT_INFO_SUBMITTED", "CHECKOUT_SHIPPING_INFO_SUBMITTED", "PAYMENT_INFO_SUBMITTED", "CHECKOUT_COMPLETED"] as const;
export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** Trim, drop control characters and cut to `max` characters. */
export function clampText(value: string, max: number): string {
  return value.replace(CONTROL, "").trim().slice(0, max);
}

const text = (max: number) =>
  z
    .string()
    .max(4096)
    .transform((s) => clampText(s, max))
    .optional();

export const clientEventSchema = z.object({
  type: z.enum(CLIENT_EVENT_TYPES),
  path: text(2048),
  referrer: text(2048),
  utmSource: text(128),
  utmMedium: text(128),
  utmCampaign: text(128),
  utmTerm: text(128),
  utmContent: text(128),
  productHandle: text(255),
  collectionHandle: text(255),
  searchQuery: text(256),
});

export const eventBatchSchema = z.object({
  events: z.array(clientEventSchema).min(1, "Send at least one event").max(MAX_EVENTS_PER_REQUEST, `Send at most ${MAX_EVENTS_PER_REQUEST} events per request`),
});

export type ParsedClientEvent = z.infer<typeof clientEventSchema>;

/** A storefront path without query or fragment ("/products/x"), at most 512 characters; null if not a path. */
export function normalizePath(value: string | null | undefined): string | null {
  if (!value) return null;
  const path = value.split(/[?#]/)[0];
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  return path.slice(0, 512);
}

/**
 * An external referrer as origin + path (the query string can carry personal data and is dropped).
 * Links from the store itself (same host) and non-web schemes give null, i.e. a direct visit.
 */
export function normalizeReferrer(value: string | null | undefined, ownHost: string | null): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const own = (ownHost ?? "").toLowerCase();
  if (own && url.host.toLowerCase() === own) return null;
  return `${url.protocol}//${url.host.toLowerCase()}${url.pathname}`.slice(0, 512);
}

/** "https://www.google.com/search" → "google.com"; null/unknown → null (a direct visit). */
export function referrerSource(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Two-letter country code from a trusted edge header (e.g. x-vercel-ip-country), else null. */
export function countryFromHeader(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) && v !== "XX" ? v : null;
}
