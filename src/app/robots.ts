import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { verifiedDomains } from "@/server/storefront/domains";
import { isLocked } from "@/server/storefront/lock";
import { canonicalHost, originFor, resolveSitemapHost } from "@/server/storefront/sitemap-urls";

/**
 * /robots.txt, for every host this one deployment answers on.
 *
 * It reads the Host header, so it is a request-time metadata route rather than a static file; the
 * proxy matcher (src/proxy.ts) excludes /robots.txt, so it is reached unrewritten on the platform
 * host, on {handle}.ROOT_DOMAIN and on a connected domain alike.
 */

/** The admin, the auth screens, the theme preview and the API: none of it belongs in an index. */
const PLATFORM_DISALLOW = ["/store/", "/stores", "/login", "/signup", "/forgot-password", "/reset-password", "/accept-invitation", "/theme-preview", "/api"];

/**
 * The buyer's own pages, each of which already carries `robots: { index: false }` in its metadata —
 * plus /search, which does not and is the one path with an unbounded query-string space: the header
 * form GETs it from every page, so a crawler that followed it would index a result set per query.
 */
const STORE_DISALLOW = ["/cart", "/checkout", "/checkouts/recover", "/account", "/orders/", "/invoices/", "/password", "/search", "/unsubscribe/"];

/** Nothing to index: a store that is not open yet, or a host no store answers to. */
const closed: MetadataRoute.Robots = { rules: { userAgent: "*", disallow: "/" } };

export default async function robots(): Promise<MetadataRoute.Robots> {
  const hostHeader = (await headers()).get("host");
  const resolved = await resolveSitemapHost(hostHeader);

  if (resolved.kind === "platform") return { rules: { userAgent: "*", allow: "/", disallow: PLATFORM_DISALLOW } };
  if (resolved.kind === "unknown") return closed;
  // a password page is all a locked store serves, and the layout already tells the crawler so
  if (await isLocked(resolved.store.id)) return closed;

  const origin = originFor(canonicalHost(resolved.host, await verifiedDomains(resolved.store.id)));
  return {
    rules: { userAgent: "*", allow: "/", disallow: STORE_DISALLOW },
    sitemap: `${origin}/sitemap.xml`,
  };
}
