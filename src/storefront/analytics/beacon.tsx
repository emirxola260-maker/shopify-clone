"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { EVENTS_ENDPOINT, pageEvents, type ClientEvent } from "@/lib/analytics/page-events";

/**
 * Sends one batch of events per page view to the store's own /api/events (same origin, so the
 * visitor and session cookies stay first-party). Nothing identifying is read here: the server
 * derives the visitor, the session, the device and the country.
 */
export function AnalyticsBeacon({ base }: { base: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const sent = useRef<string | null>(null);

  useEffect(() => {
    const query = search.toString();
    const key = `${pathname}?${query}`;
    // React runs effects twice in development; a page view is sent once
    if (sent.current === key) return;
    sent.current = key;
    // the storefront can be served under /s/{handle}: events carry the path the shopper sees
    const path = base && pathname.startsWith(base) ? pathname.slice(base.length) || "/" : pathname;
    const referrer = typeof document === "undefined" ? null : document.referrer || null;
    const events: ClientEvent[] = pageEvents(path, query, referrer);
    const body = JSON.stringify({ events });
    try {
      if (navigator.sendBeacon?.(EVENTS_ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    } catch {
      // fall through to fetch
    }
    void fetch(EVENTS_ENDPOINT, { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true, credentials: "same-origin" }).catch(() => {});
  }, [pathname, search, base]);

  return null;
}
