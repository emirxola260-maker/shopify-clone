import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { policyHandle } from "@/server/modules/menus";
import { verifiedDomains } from "@/server/storefront/domains";
import { isLocked } from "@/server/storefront/lock";
import { getSitemapEntries, listPolicies } from "@/server/storefront/queries";
import { canonicalHost, originFor, resolveSitemapHost, storeSitemapUrls } from "@/server/storefront/sitemap-urls";

/**
 * /sitemap.xml, one store at a time, chosen by the Host header.
 *
 * The platform host has no sitemap — its pages are the admin and the auth screens, all of which
 * robots.txt disallows — and neither does a store that is still behind its password. Path mode
 * (ROOT_DOMAIN/s/{handle}) is the local convenience and is out of scope: production storefronts
 * live on {handle}.ROOT_DOMAIN and on connected domains.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const hostHeader = (await headers()).get("host");
  const resolved = await resolveSitemapHost(hostHeader);
  if (resolved.kind !== "store") return [];
  if (await isLocked(resolved.store.id)) return [];

  const [entries, policies, domains] = await Promise.all([
    getSitemapEntries(resolved.store.id),
    listPolicies(resolved.store.id),
    verifiedDomains(resolved.store.id),
  ]);
  const origin = originFor(canonicalHost(resolved.host, domains));
  return storeSitemapUrls(origin, entries, policies.map((p) => policyHandle(p.type)));
}
