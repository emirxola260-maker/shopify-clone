import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `/robots.txt` and `/sitemap.xml` — the two root metadata routes — against the real database.
 *
 * Both are host-dependent: one deployment answers for the platform, for every {handle}.ROOT_DOMAIN
 * storefront and for every connected domain, so the only input that decides what they say is the
 * Host header. `next/headers` therefore stands in for the request and nothing else does.
 *
 * `"use cache"` is inert outside Next's compiler, but `cacheLife()`/`cacheTag()` throw outside a
 * cache scope, so stubbing exactly those two lets the real reads — `getSitemapEntries`,
 * `verifiedDomains`, `storefrontLock`, `getStoreByHandle` — run against the real database. That is
 * deliberate: a sitemap test whose catalogue read is mocked cannot prove the thing worth proving,
 * that a draft product and an unpublished page are nowhere in the file.
 */
const request = vi.hoisted(() => ({ host: "localhost:3000" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: request.host }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cacheLife: () => {},
  cacheTag: () => {},
}));

import { db } from "@/server/db";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { canonicalHost, originFor } from "@/server/storefront/sitemap-urls";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let storeId: string;
let handle: string;
/** The store's primary connected domain: what every absolute URL has to name. */
let primary: string;

const origin = () => `https://${primary}`;
const firstRule = (answer: Awaited<ReturnType<typeof robots>>) => (Array.isArray(answer.rules) ? answer.rules[0] : answer.rules);
const list = (value: string | string[] | undefined) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

beforeAll(async () => {
  ctx = await createTestStore("Sitemap store");
  storeId = ctx.store.id;
  handle = (await db.organization.findUniqueOrThrow({ where: { id: storeId }, select: { slug: true } })).slug;
  primary = `${handle}.example.com`;

  await db.product.createMany({
    data: [
      { storeId, title: "Linen tee", handle: "linen-tee", status: "ACTIVE", publishedAt: new Date() },
      { storeId, title: "Secret tee", handle: "secret-tee", status: "DRAFT" },
    ],
  });
  await db.collection.createMany({
    data: [
      { storeId, title: "Summer", handle: "summer", publishedAt: new Date() },
      { storeId, title: "Unlisted", handle: "unlisted-collection" },
      // nothing reserves "all" for a merchant, and /collections/all is already the pseudo-collection
      { storeId, title: "Everything", handle: "all", publishedAt: new Date() },
    ],
  });
  await db.page.createMany({
    data: [
      { storeId, title: "About", handle: "about", isPublished: true },
      { storeId, title: "Draft", handle: "hidden-page", isPublished: false },
    ],
  });
  const news = await db.blog.create({ data: { storeId, title: "News", handle: "news" } });
  await db.blog.create({ data: { storeId, title: "Empty", handle: "empty-blog" } });
  await db.article.createMany({
    data: [
      { storeId, blogId: news.id, title: "Hello", handle: "hello", authorName: "Owner", isPublished: true, publishedAt: new Date() },
      { storeId, blogId: news.id, title: "Draft post", handle: "draft-post", authorName: "Owner", isPublished: false },
    ],
  });
  await db.shopPolicy.createMany({
    data: [
      { storeId, type: "PRIVACY_POLICY", title: "Privacy policy", body: "<p>What we keep.</p>" },
      // an empty policy is not linked in the footer either
      { storeId, type: "REFUND_POLICY", title: "Refund policy", body: "" },
    ],
  });
  await db.domain.create({ data: { storeId, host: primary, isPrimary: true, redirectToPrimary: true, verificationStatus: "VERIFIED" } });
  request.host = `${handle}.localhost:3000`;
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("sitemap.xml", () => {
  it("names every published resource on the store's canonical domain", async () => {
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);

    expect(urls).toContain(`${origin()}/`);
    expect(urls).toContain(`${origin()}/collections`);
    expect(urls).toContain(`${origin()}/collections/all`);
    expect(urls).toContain(`${origin()}/products/linen-tee`);
    expect(urls).toContain(`${origin()}/collections/summer`);
    expect(urls).toContain(`${origin()}/pages/about`);
    expect(urls).toContain(`${origin()}/blogs/news`);
    expect(urls).toContain(`${origin()}/blogs/news/hello`);
    expect(urls).toContain(`${origin()}/policies/privacy-policy`);

    // the asking host is {handle}.localhost:3000; a sitemap that advertised it would advertise an
    // address primaryRedirect() 301s away from
    expect(urls.every((u) => u.startsWith(`${origin()}/`))).toBe(true);
    expect(new Set(urls).size).toBe(urls.length);
    expect(entries.find((e) => e.url === `${origin()}/products/linen-tee`)?.lastModified).toBeInstanceOf(Date);
  });

  it("leaves out everything a shopper cannot reach", async () => {
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.includes("secret-tee"))).toBe(false); // draft product
    expect(urls.some((u) => u.includes("hidden-page"))).toBe(false); // unpublished page
    expect(urls.some((u) => u.includes("unlisted-collection"))).toBe(false); // unpublished collection
    expect(urls.some((u) => u.includes("draft-post"))).toBe(false); // unpublished article
    expect(urls.some((u) => u.includes("empty-blog"))).toBe(false); // a blog with nothing published in it
    expect(urls.some((u) => u.includes("refund-policy"))).toBe(false); // a policy with an empty body
    expect(urls.some((u) => u.includes("/cart") || u.includes("/checkout") || u.includes("/account"))).toBe(false);
  });

  it("answers for the store on its own connected domain", async () => {
    request.host = primary;
    try {
      const urls = (await sitemap()).map((e) => e.url);
      expect(urls).toContain(`${origin()}/products/linen-tee`);
      expect((await robots()).sitemap).toBe(`${origin()}/sitemap.xml`);
    } finally {
      request.host = `${handle}.localhost:3000`;
    }
  });

  it("closes a connected domain whose verification lapsed", async () => {
    await db.domain.update({ where: { host: primary }, data: { verificationStatus: "PENDING" } });
    request.host = primary;
    try {
      expect(await sitemap()).toEqual([]);
      expect(list(firstRule(await robots()).disallow)).toEqual(["/"]);
    } finally {
      await db.domain.update({ where: { host: primary }, data: { verificationStatus: "VERIFIED" } });
      request.host = `${handle}.localhost:3000`;
    }
  });

  /**
   * The Host header is client text and Next does not escape `<loc>`, so a header that is not shaped
   * like a host must never reach an absolute URL — and a port (or any other suffix) on the primary
   * domain must not defeat the canonical rule and hand one store two canonical origins.
   */
  it("never echoes the Host header into a URL", async () => {
    for (const asked of [`${primary}:8443`, `${handle}.localhost:3210"><x>&`, `${primary.toUpperCase()}`]) {
      request.host = asked;
      const urls = (await sitemap()).map((e) => e.url);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((u) => u.startsWith(`${origin()}/`)), `${asked} produced ${urls[0]}`).toBe(true);
      expect((await robots()).sitemap).toBe(`${origin()}/sitemap.xml`);
    }
    request.host = `${handle}.localhost:3000`;
  });

  it("drops a merchant collection whose handle is already the pseudo-collection's", async () => {
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.filter((u) => u === `${origin()}/collections/all`)).toHaveLength(1);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("stays on the asking host when no domain is primary", async () => {
    await db.domain.update({ where: { host: primary }, data: { isPrimary: false } });
    try {
      const urls = (await sitemap()).map((e) => e.url);
      expect(urls).toContain(`http://${handle}.localhost:3000/`);
      expect(urls).toContain(`http://${handle}.localhost:3000/products/linen-tee`);
    } finally {
      await db.domain.update({ where: { host: primary }, data: { isPrimary: true } });
    }
  });

  it("is empty on the platform host and for a host no store answers to", async () => {
    request.host = "localhost:3000";
    expect(await sitemap()).toEqual([]);
    request.host = "nobody-lives-here.localhost:3000";
    expect(await sitemap()).toEqual([]);
    request.host = `${handle}.localhost:3000`;
  });
});

describe("robots.txt", () => {
  it("opens the storefront, closes the buyer's own pages, and names the sitemap", async () => {
    const answer = await robots();
    const rule = firstRule(answer);
    expect(list(rule.allow)).toContain("/");
    // /search is here for a different reason from the rest: it carries no noindex of its own and its
    // query string is unbounded, so it is the one storefront path a crawler could mine forever
    expect(list(rule.disallow)).toEqual(expect.arrayContaining(["/cart", "/checkout", "/account", "/password", "/search"]));
    expect(answer.sitemap).toBe(`${origin()}/sitemap.xml`);
  });

  it("closes a password-protected store completely", async () => {
    await db.store.update({ where: { id: storeId }, data: { passwordEnabled: true, storefrontPassword: "opening-soon" } });
    try {
      const answer = await robots();
      const rule = firstRule(answer);
      expect(list(rule.disallow)).toEqual(["/"]);
      expect(list(rule.allow)).toEqual([]);
      expect(answer.sitemap).toBeUndefined();
      expect(await sitemap()).toEqual([]);
    } finally {
      await db.store.update({ where: { id: storeId }, data: { passwordEnabled: false, storefrontPassword: null } });
    }
  });

  it("keeps the admin out of search on the platform host", async () => {
    request.host = "localhost:3000";
    try {
      const answer = await robots();
      const rule = firstRule(answer);
      expect(list(rule.allow)).toContain("/");
      expect(list(rule.disallow)).toEqual(expect.arrayContaining(["/store/", "/stores", "/login", "/signup", "/accept-invitation", "/theme-preview", "/api"]));
      expect(answer.sitemap).toBeUndefined();
    } finally {
      request.host = `${handle}.localhost:3000`;
    }
  });

  it("closes a host no store answers to", async () => {
    request.host = "nobody-lives-here.localhost:3000";
    try {
      const rule = firstRule(await robots());
      expect(list(rule.disallow)).toEqual(["/"]);
    } finally {
      request.host = `${handle}.localhost:3000`;
    }
  });
});

describe("canonical host", () => {
  const domains = [
    { host: "shop.example.com", isPrimary: true, redirectToPrimary: true },
    { host: "old.example.com", isPrimary: false, redirectToPrimary: false },
  ];

  it("follows the same rule primaryRedirect() enforces on visitors", () => {
    // the platform subdomain follows the primary domain
    expect(canonicalHost("demo.localhost:3210", domains)).toBe("shop.example.com");
    // the primary domain is already canonical
    expect(canonicalHost("shop.example.com", domains)).toBe("shop.example.com");
    // a connected domain that does not redirect keeps its own sitemap
    expect(canonicalHost("old.example.com", domains)).toBe("old.example.com");
    // no primary: whoever asked stays
    expect(canonicalHost("demo.localhost:3210", [])).toBe("demo.localhost:3210");
  });

  it("answers with the Domain row's host, never with the header that asked", () => {
    // a port on the primary domain would otherwise give one store two canonical origins
    expect(canonicalHost("shop.example.com:8443", domains)).toBe("shop.example.com");
    expect(canonicalHost("SHOP.example.com", domains)).toBe("shop.example.com");
    // and the same for a connected domain that keeps its own sitemap
    expect(canonicalHost("old.example.com:8443", domains)).toBe("old.example.com");
    expect(canonicalHost("old.example.com:8443", [{ host: "old.example.com", isPrimary: false, redirectToPrimary: false }])).toBe("old.example.com");
  });

  it("speaks http only to a local host", () => {
    expect(originFor("shop.example.com")).toBe("https://shop.example.com");
    expect(originFor("demo.localhost:3210")).toBe("http://demo.localhost:3210");
    expect(originFor("127.0.0.1:3210")).toBe("http://127.0.0.1:3210");
  });
});
