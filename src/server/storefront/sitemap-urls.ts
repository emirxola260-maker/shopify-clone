import "server-only";
import type { MetadataRoute } from "next";
import { classifyHost, requireRootDomain } from "@/lib/hosts";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";

/**
 * What `src/app/robots.ts` and `src/app/sitemap.ts` share.
 *
 * One deployment answers for the platform, for every {handle}.ROOT_DOMAIN storefront and for every
 * connected domain, so both routes start from the Host header and branch on what it is. The reads
 * that follow (`getStoreByHandle`, `getSitemapEntries`, `verifiedDomains`, `isLocked`) are all
 * `"use cache"`; the *deciding* — which host to name, which URLs a sitemap holds — is plain
 * functions here, so tests/integration/sitemap.test.ts can call them with no request at all.
 */

export type SitemapRow = { handle: string; updatedAt: Date };

/** The shape `getSitemapEntries()` returns; article handles arrive as `{blog}/{article}`. */
export type SitemapEntries = {
  products: SitemapRow[];
  collections: SitemapRow[];
  pages: SitemapRow[];
  blogs: SitemapRow[];
  articles: SitemapRow[];
};

export type SitemapDomain = { host: string; isPrimary: boolean; redirectToPrimary: boolean };

export type SitemapHost =
  | { kind: "platform" }
  | { kind: "store"; store: { id: string }; host: string }
  /** a subdomain or connected domain no store answers to */
  | { kind: "unknown" };

/**
 * A hostname and an optional port, and nothing else. The Host header is client text: `classifyHost`
 * only ever looks at `split(":")[0]`, so everything after the first colon — quotes, angle brackets,
 * an ampersand — used to ride along into `<loc>`, where Next does not escape it, and a Host of
 * `demo.localhost:3210"><x>&` produced a sitemap no XML parser accepts.
 */
const HOST_SHAPE = /^[a-z0-9.-]+(:\d{1,5})?$/;

/** The asking host when it is shaped like a host at all; otherwise the one we resolved it to. */
function askedOrResolved(hostHeader: string | null, resolved: string): string {
  const asked = (hostHeader ?? "").trim().toLowerCase();
  // the asking host is kept only for its port, which is what makes {handle}.localhost:3210 work
  return HOST_SHAPE.test(asked) && asked.split(":")[0] === resolved.split(":")[0] ? asked : resolved;
}

/** Which store — if any — a Host header belongs to. */
export async function resolveSitemapHost(hostHeader: string | null): Promise<SitemapHost> {
  const classified = classifyHost(hostHeader);
  if (classified.kind === "platform") return { kind: "platform" };
  if (classified.kind === "store-subdomain") {
    const store = await getStoreByHandle(classified.handle);
    // rebuilt from what was matched, never echoed: `{handle}.{root}`, plus the asking port if any
    const host = askedOrResolved(hostHeader, `${classified.handle}.${requireRootDomain()}`);
    return store ? { kind: "store", store, host } : { kind: "unknown" };
  }
  const found = await getStoreByDomain(classified.host);
  // the Domain row's own host, which is the value primaryRedirect() compares against
  return found ? { kind: "store", store: found.store, host: askedOrResolved(hostHeader, classified.host) } : { kind: "unknown" };
}

/**
 * The host a store's absolute URLs must name, which is not always the host that asked: once a
 * merchant makes a domain primary, `primaryRedirect()` sends visitors there, and a sitemap that
 * advertised the other address would advertise a 301. This mirrors that function's rule exactly —
 * a connected domain that does not redirect decides for itself; the platform subdomain follows.
 */
export function canonicalHost(askingHost: string, domains: SitemapDomain[]): string {
  // whenever the asking host *is* a connected domain, the Domain row decides — its own `host`, not
  // the header, so a port or any other suffix on the request cannot ride into the canonical URL
  const here = domains.find((d) => d.host === askingHost.toLowerCase().split(":")[0]);
  const primary = domains.find((d) => d.isPrimary);
  if (!primary) return here?.host ?? askingHost;
  if (here?.isPrimary) return here.host;
  return (here ? here.redirectToPrimary : primary.redirectToPrimary) ? primary.host : (here?.host ?? askingHost);
}

/** http only where a browser would reach the store over loopback; https everywhere else. */
export function originFor(host: string): string {
  const name = host.toLowerCase().split(":")[0];
  const local = name === "localhost" || name.endsWith(".localhost") || name.startsWith("127.");
  return `${local ? "http" : "https"}://${host}`;
}

/**
 * Every storefront URL worth crawling, as `sitemap.xml` wants them.
 *
 * Blogs are the one judgement call: `getSitemapEntries` selects every Blog row, because a blog has
 * no published flag of its own, while it filters articles by `isPublished`. A blog whose posts are
 * all drafts renders an empty listing, so it is left out here — a blog is in the sitemap when it
 * has something published in it.
 *
 * A merchant collection whose handle is literally "all" is dropped for a different reason: nothing
 * reserves that handle, `/collections/all` is already emitted for the pseudo-collection, and
 * `getCollectionByHandle` short-circuits on it — so listing the merchant's own would advertise the
 * same URL twice and point both at a page that is not theirs.
 */
export function storeSitemapUrls(origin: string, entries: SitemapEntries, policyHandles: string[]): MetadataRoute.Sitemap {
  const base = origin.replace(/\/+$/, "");
  const url = (path: string) => `${base}${path}`;
  const newest = [...entries.products, ...entries.collections, ...entries.pages, ...entries.articles]
    .map((r) => r.updatedAt)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const blogsWithPosts = new Set(entries.articles.map((a) => a.handle.split("/")[0]));

  return [
    { url: url("/"), lastModified: newest, changeFrequency: "daily" as const, priority: 1 },
    { url: url("/collections"), changeFrequency: "weekly" as const, priority: 0.6 },
    { url: url("/collections/all"), changeFrequency: "daily" as const, priority: 0.6 },
    ...entries.products.map((p) => ({ url: url(`/products/${p.handle}`), lastModified: p.updatedAt, changeFrequency: "weekly" as const, priority: 0.8 })),
    ...entries.collections
      .filter((c) => c.handle !== "all")
      .map((c) => ({ url: url(`/collections/${c.handle}`), lastModified: c.updatedAt, changeFrequency: "weekly" as const, priority: 0.7 })),
    ...entries.pages.map((p) => ({ url: url(`/pages/${p.handle}`), lastModified: p.updatedAt, changeFrequency: "monthly" as const, priority: 0.5 })),
    ...entries.blogs
      .filter((b) => blogsWithPosts.has(b.handle))
      .map((b) => ({ url: url(`/blogs/${b.handle}`), lastModified: b.updatedAt, changeFrequency: "weekly" as const, priority: 0.5 })),
    ...entries.articles.map((a) => ({ url: url(`/blogs/${a.handle}`), lastModified: a.updatedAt, changeFrequency: "monthly" as const, priority: 0.6 })),
    ...policyHandles.map((h) => ({ url: url(`/policies/${h}`), changeFrequency: "yearly" as const, priority: 0.3 })),
  ];
}
