import { NextResponse } from "next/server";
import { db } from "@/server/db";
import { classifyHost } from "@/lib/hosts";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";
import { MAX_BODY_BYTES, countryFromHeader, eventBatchSchema, normalizePath, normalizeReferrer } from "@/lib/analytics/events";
import { ANALYTICS_COOKIES, SESSION_MAX_AGE_SECONDS, VISITOR_MAX_AGE_SECONDS, isAnalyticsId, newAnalyticsId } from "@/lib/analytics/page-events";
import { deviceTypeFromUserAgent, isBotUserAgent } from "@/lib/analytics/user-agent";
import { anonKeyFromHeaders, consume, EVENTS_LIMIT_PER_MINUTE } from "@/server/api/rate-limit";

/**
 * The storefront beacon posts here (same origin as the store, so the first-party cookies below
 * belong to that store alone). The store comes from the Host header — never from the body — so a
 * page can only write events for the store it is served from; the platform host is refused.
 *
 * Kept deliberately small: no IP is stored, the country comes only from a trusted edge header, and
 * bots are dropped. Answers are always 204 with the cookies set, so the browser never retries.
 */

async function storeForHost(host: string | null) {
  const kind = classifyHost(host);
  if (kind.kind === "store-subdomain") return getStoreByHandle(kind.handle);
  if (kind.kind === "custom-domain") return (await getStoreByDomain(kind.host))?.store ?? null;
  return null;
}

const noContent = (cookies: { name: string; value: string; maxAge: number }[] = []) => {
  const res = new NextResponse(null, { status: 204 });
  // only the server reads these: the beacon never needs them, so keep them out of reach of scripts
  for (const c of cookies) res.cookies.set(c.name, c.value, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: c.maxAge });
  return res;
};

export async function POST(request: Request) {
  const host = request.headers.get("host");
  const store = await storeForHost(host);
  if (!store) return new NextResponse(null, { status: 404 });

  const userAgent = request.headers.get("user-agent") ?? "";
  if (isBotUserAgent(userAgent)) return noContent();

  // The one unauthenticated write in the app: a body cap and an event cap bound what a single
  // request can insert, and this bounds how many requests. Namespaced per store because without a
  // trusted proxy in front, anonKeyFromHeaders gives every caller the same "unknown" key, and one
  // noisy visitor must not be able to spend another store's window. Refusal is still 204 with no
  // body — the beacon is fire-and-forget, and an error would only make the browser retry.
  const { allowed } = await consume(anonKeyFromHeaders(request.headers, `events:${store.id}`), EVENTS_LIMIT_PER_MINUTE);
  if (!allowed) return noContent();

  const raw = await request.text();
  if (!raw || Buffer.byteLength(raw) > MAX_BODY_BYTES) return noContent();
  let parsed;
  try {
    parsed = eventBatchSchema.safeParse(JSON.parse(raw));
  } catch {
    return noContent();
  }
  if (!parsed.success) return noContent();

  // the visitor and session ids live in first-party cookies; a missing or malformed one starts anew
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookieValue = (name: string) => {
    for (const part of cookieHeader.split(";")) {
      const at = part.indexOf("=");
      if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return undefined;
  };
  const existingVisitor = cookieValue(ANALYTICS_COOKIES.visitor);
  const existingSession = cookieValue(ANALYTICS_COOKIES.session);
  const visitorId = isAnalyticsId(existingVisitor) ? existingVisitor : newAnalyticsId();
  const sessionId = isAnalyticsId(existingSession) ? existingSession : newAnalyticsId();

  const cartId = cookieValue(`cart_${store.id}`) ?? null;
  const deviceType = deviceTypeFromUserAgent(userAgent);
  const countryCode = countryFromHeader(request.headers.get("x-vercel-ip-country"));
  const occurredAt = new Date();

  const [handles, collections] = await Promise.all([
    (async () => {
      const wanted = [...new Set(parsed.data.events.map((e) => e.productHandle).filter((h): h is string => Boolean(h)))];
      if (!wanted.length) return new Map<string, { id: string }>();
      const rows = await db.product.findMany({ where: { storeId: store.id, handle: { in: wanted } }, select: { id: true, handle: true } });
      return new Map(rows.map((r) => [r.handle, { id: r.id }]));
    })(),
    (async () => {
      const wanted = [...new Set(parsed.data.events.map((e) => e.collectionHandle).filter((h): h is string => Boolean(h)))];
      if (!wanted.length) return new Map<string, { id: string }>();
      const rows = await db.collection.findMany({ where: { storeId: store.id, handle: { in: wanted } }, select: { id: true, handle: true } });
      return new Map(rows.map((r) => [r.handle, { id: r.id }]));
    })(),
  ]);

  const data = parsed.data.events.map((e) => ({
    storeId: store.id,
    type: e.type,
    occurredAt,
    visitorId,
    sessionId,
    cartId,
    path: normalizePath(e.path),
    referrer: normalizeReferrer(e.referrer, host),
    utmSource: e.utmSource ?? null,
    utmMedium: e.utmMedium ?? null,
    utmCampaign: e.utmCampaign ?? null,
    utmTerm: e.utmTerm ?? null,
    utmContent: e.utmContent ?? null,
    productId: e.productHandle ? (handles.get(e.productHandle)?.id ?? null) : null,
    collectionId: e.collectionHandle ? (collections.get(e.collectionHandle)?.id ?? null) : null,
    searchQuery: e.searchQuery ?? null,
    countryCode,
    deviceType,
    userAgent: userAgent.slice(0, 512) || null,
  }));

  // a cart cookie of a cart that was deleted must not fail the whole batch
  await db.storefrontEvent.createMany({ data }).catch(async () => {
    await db.storefrontEvent.createMany({ data: data.map((d) => ({ ...d, cartId: null })) }).catch(() => {});
  });

  return noContent([
    { name: ANALYTICS_COOKIES.visitor, value: visitorId, maxAge: VISITOR_MAX_AGE_SECONDS },
    { name: ANALYTICS_COOKIES.session, value: sessionId, maxAge: SESSION_MAX_AGE_SECONDS },
  ]);
}
