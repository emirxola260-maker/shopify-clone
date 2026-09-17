import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `/api/storefront/search`, the storefront header's predictive search (docs/PLAN.md Appendix O
 * gave it the market pass; the gate below is Appendix N's property held on the one storefront
 * endpoint that has no token).
 *
 * It is public, takes no bearer and has no `StorefrontContext`, so the password page has to be
 * checked here or a closed store's published catalogue — titles, handles, market prices — is
 * readable by anyone holding its store id, which every page of that store ships in its payload,
 * the password page included.
 *
 * The two `"use cache"` reads it makes stand in for themselves, counted: what the locked case is
 * really about is that neither of them is reached.
 */
const reads = vi.hoisted(() => ({ search: 0, market: 0 }));
vi.mock("@/server/storefront/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  predictiveSearch: async () => {
    reads.search++;
    return { products: [{ id: "p1", title: "Hidden Tee", handle: "hidden-tee", price: 2500, image: null }], collections: [{ title: "Hidden", handle: "hidden" }] };
  },
}));
vi.mock("@/server/storefront/market", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  storefrontMarket: async () => {
    reads.market++;
    return { id: "m1", name: "Europe", priceAdjustmentBps: 2000, shopCurrency: "USD", displayCurrency: "EUR", displayRate: "1.085" };
  },
}));

import { db } from "@/server/db";
import * as searchRoute from "@/app/api/storefront/search/route";
import { anonKey, windowFor, resetRateLimitMemory, STOREFRONT_LIMIT_PER_MINUTE } from "@/server/api/rate-limit";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Search gate");
});
afterAll(async () => {
  await db.apiRateWindow.deleteMany({ where: { key: { startsWith: "anon:" } } });
  await ctx.cleanup();
});
afterEach(() => {
  reads.search = 0;
  reads.market = 0;
});

let addresses = 0;
/** Its own address each time, so one case's calls never spend another's rate window. */
const ask = (storeId: string, q = "tee") =>
  new Request(`http://localhost:3210/api/storefront/search?store=${encodeURIComponent(storeId)}&q=${encodeURIComponent(q)}`, {
    headers: { "x-forwarded-for": `198.51.100.${addresses++ % 250}-search` },
  });

type Answer = { products: { title: string; price: number }[]; collections: { handle: string }[] };
const answer = async (request: Request) => {
  const response = await searchRoute.GET(request);
  return { status: response.status, body: (await response.json()) as Answer };
};

const lock = (on: boolean) => db.store.update({ where: { id: ctx.store.id }, data: { passwordEnabled: on, storefrontPassword: on ? "opensesame" : null } });

describe("predictive search", () => {
  it("answers an open store's catalogue in the request's market", async () => {
    const { status, body } = await answer(ask(ctx.store.id));
    expect(status).toBe(200);
    // the dropdown's prices go through the same money() as the page's, so they are market money
    expect(body.products).toEqual([{ id: "p1", title: "Hidden Tee", handle: "hidden-tee", price: 3000, image: null }]);
    expect(body.collections).toEqual([{ title: "Hidden", handle: "hidden" }]);
    expect([reads.search, reads.market]).toEqual([1, 1]);
  });

  it("answers nothing for a store whose password page is on, without reading the catalogue", async () => {
    await lock(true);
    try {
      const { status, body } = await answer(ask(ctx.store.id));
      expect(status).toBe(200);
      expect(body).toEqual({ products: [], collections: [] });
      // and the store id is not a key to anything: the gate short-circuits before either read
      expect([reads.search, reads.market]).toEqual([0, 0]);
    } finally {
      await lock(false);
    }
  });

  it("answers nothing for a store id that is not a store", async () => {
    const { body } = await answer(ask(crypto.randomUUID()));
    expect(body).toEqual({ products: [], collections: [] });
    expect(reads.search).toBe(0);
  });

  it("counts against the anonymous window, so a two-letter search can't be walked", async () => {
    resetRateLimitMemory();
    const request = ask(ctx.store.id, "te");
    const key = anonKey(request);
    const { start } = windowFor(Date.now());
    // stand in for a minute's worth of calls already made from this address
    await db.apiRateWindow.upsert({
      where: { key_windowStart: { key, windowStart: start } },
      create: { key, windowStart: start, count: STOREFRONT_LIMIT_PER_MINUTE },
      update: { count: STOREFRONT_LIMIT_PER_MINUTE },
    });
    const response = await searchRoute.GET(request);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await response.json()).toEqual({ products: [], collections: [] });
    expect(reads.search).toBe(0);
    await db.apiRateWindow.deleteMany({ where: { key } });
  });
});
