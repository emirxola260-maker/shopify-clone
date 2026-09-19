import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `submitProductReviewAction` (src/storefront/review-actions.ts) end to end — the storefront's one
 * anonymous write path.
 *
 * The individual gates are already proved where they live: `looksAutomated` and
 * `templateTakesReviews` in tests/unit/commerce/reviews.test.ts, `knownStoreId` and everything
 * `submitReview` does in tests/integration/reviews.test.ts. What nothing held until now is that
 * they still run **in that order**, which is the security property the action's own comment spells
 * out and the one a refactor can break without turning a single existing test red:
 *
 *  1. the bot checks first, because they cost no query — so a script cannot make the deployment
 *     spend the database, or leave a rate-limit row, by posting a filled honeypot in a loop;
 *  2. then the address window, keyed on nothing the caller sent;
 *  3. only then the store id, which is a value the browser posted — everything under it (the
 *     per-store window, whose key becomes an `ApiRateWindow` row, and the cached theme read) would
 *     otherwise be a bucket of the caller's own invention;
 *  4. then the two gates that say the store is open for this at all;
 *  5. and the reviewer comes from the session, never from the form.
 *
 * So the assertions here are mostly about what is *absent* after a refused call.
 */

/** The request, as a storefront Server Action sees it: no host (so no customer session) and an address. */
const request = vi.hoisted(() => ({ address: "203.0.113.1" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": request.address }),
  cookies: async () => ({ get: () => undefined }),
}));

/** Better Auth needs a real session store; every case here is an anonymous visitor. */
vi.mock("@/server/auth", () => ({ auth: { api: { getSession: async () => null, signOut: async () => ({ success: true }) } } }));

/** The queue is kicked after a successful write; draining it here would send the shared dev queue's mail. */
vi.mock("@/server/jobs/kick", async (importOriginal) => ({ ...(await importOriginal<object>()), kickJobs: vi.fn() }));

/**
 * `getTheme` and `isLocked` both read through `"use cache"` helpers that call `cacheLife()`, which
 * throws outside Next (tests/integration/storefront-search.test.ts:17-24 is the precedent). Both
 * stand in for themselves against the real rows: the theme is the store's published one — a store
 * with no `Theme` row gets the code defaults, whose PRODUCT template draws the reviews section with
 * "Let visitors write a review" on — and the lock is the store's own password columns, read for a
 * visitor who carries no unlock cookie.
 */
const theme = vi.hoisted(() => ({ product: undefined as unknown }));
vi.mock("@/server/storefront/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTheme: async (storeId: string) => {
    const { loadPublishedTheme } = await import("@/server/modules/theme");
    const published = await loadPublishedTheme(storeId);
    return theme.product === undefined ? published : { ...published, templates: { ...published.templates, PRODUCT: theme.product } };
  },
}));
vi.mock("@/server/storefront/lock", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLocked: async (storeId: string) => {
    const { db: database } = await import("@/server/db");
    const store = await database.store.findUnique({ where: { id: storeId }, select: { passwordEnabled: true, storefrontPassword: true } });
    return Boolean(store?.passwordEnabled && store.storefrontPassword);
  },
}));

/** Small enough to spend in a test rather than in a minute, the way analytics.test.ts shrinks the beacon's. */
vi.mock("@/lib/commerce/reviews", async (importOriginal) => ({ ...(await importOriginal<object>()), REVIEWS_PER_ADDRESS_PER_MINUTE: 2, REVIEWS_PER_STORE_PER_MINUTE: 3 }));

import { db } from "@/server/db";
import { saveProduct } from "@/server/modules/products";
import { submitProductReviewAction } from "@/storefront/review-actions";
import { kickJobs } from "@/server/jobs/kick";
import { anonKeyFromHeaders, resetRateLimitMemory, windowFor } from "@/server/api/rate-limit";
import { HONEYPOT_FIELD, REVIEWS_PER_ADDRESS_PER_MINUTE, REVIEWS_PER_STORE_PER_MINUTE } from "@/lib/commerce/reviews";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

/**
 * The three answers, copied from the action (they are module-private there on purpose). A bot must
 * not be able to tell THANKS-because-you-are-a-bot from THANKS-because-it-worked.
 */
const THANKS = "Thanks — your review appears once the store has approved it.";
const BUSY = "Too many reviews just now. Try again in a minute.";
const NOT_COLLECTING = "This store isn't taking reviews right now";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let product: { id: string };
/** A real customer of this store, so the forged reviewer field below names a row that exists. */
let customer: { id: string };
const storeId = () => ctx.store.id;

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "CONTINUE",
  tracked: false,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Reviewed Lamp",
  handle: "",
  descriptionHtml: "",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variantInput()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

beforeAll(async () => {
  ctx = await createTestStore("Review action");
  const { id } = await saveProduct(storeId(), null, productInput());
  product = await db.product.findUniqueOrThrow({ where: { id }, select: { id: true } });
  customer = await db.customer.create({ data: { storeId: storeId(), email: `known-${Date.now().toString(36)}@example.com`, state: "ENABLED" }, select: { id: true } });
  // a window outlives the minute it counted (they are swept by the hour), and the e2e suite and the
  // dev server write these same keys — so the file starts from none of its own rather than from
  // whatever the last run of this file left
  await sweepWindows();
  resetRateLimitMemory();
});

/**
 * Every row this file writes outside its own store: the rate windows, which are not store-scoped.
 *
 * Named keys, never `startsWith: "reviews"`. The dev server on :3210 and a Playwright worker write
 * review windows of their own into this same table while the suite runs, and deleting one of those
 * is how somebody else's spec passes for the wrong reason. Every address this file can post from is
 * in 203.0.113.0/24 (TEST-NET-3, which nothing real uses), so the whole block is spelled out — the
 * two cases that pick an address by attempt number would otherwise be unsweepable.
 */
const OUR_ADDRESSES = Array.from({ length: 256 }, (_, n) => `203.0.113.${n}`);
const sweepWindows = () => db.apiRateWindow.deleteMany({ where: { key: { in: [`reviews:store:${storeId()}`, ...OUR_ADDRESSES.map(addressKey)] } } });

/** A clean slate between cases: the windows are a shared minute, and every count below is per case. */
async function reset() {
  await db.review.deleteMany({ where: { storeId: storeId() } });
  await db.job.deleteMany({ where: { storeId: storeId() } });
  await sweepWindows();
  resetRateLimitMemory();
  theme.product = undefined;
  vi.mocked(kickJobs).mockClear();
}

afterEach(reset);
afterAll(async () => {
  await sweepWindows();
  await ctx.cleanup();
});

/** A submission the schema is happy with; the bot fields travel with the form and are optional. */
const submission = (over: Record<string, unknown> = {}) => ({ rating: 5, title: "Lovely", body: "Exactly as described.", authorName: "Ada", email: "ada@example.com", ...over });

/** Post the form as a visitor at `address`. The store id is an argument the browser chose, so it is one here too. */
async function act(form: Record<string, unknown>, address: string, store: unknown = storeId(), productIdArg: unknown = undefined) {
  request.address = address;
  return submitProductReviewAction(store, productIdArg ?? product.id, form);
}

const addressKey = (address: string) => anonKeyFromHeaders(new Headers({ "x-forwarded-for": address }), "reviews");

/**
 * The rows a submission from these addresses could have opened: their address windows and this
 * store's. Named rather than counted by prefix, because `ApiRateWindow` is not store-scoped — the
 * e2e suite and the dev server write review keys of their own, and a case that counted those would
 * pass or fail on what else is running.
 */
const windowsFor = (...addresses: string[]) => db.apiRateWindow.count({ where: { key: { in: [`reviews:store:${storeId()}`, ...addresses.map(addressKey)] } } });
const reviews = () => db.review.count({ where: { storeId: storeId() } });

/**
 * A rate window is a fixed minute aligned to the clock, so a case that straddles a boundary would
 * see its count restart. Retried from a clean slate rather than left to flake, the way the beacon
 * cases in tests/integration/analytics.test.ts retry.
 */
async function withinOneWindow<T>(run: (attempt: number) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await reset();
    const startedIn = windowFor(Date.now()).start.getTime();
    const result = await run(attempt);
    if (windowFor(Date.now()).start.getTime() === startedIn) return result;
  }
}

describe("a submission that looks automated", () => {
  it("is thanked like any other, and costs neither a row nor a query", async () => {
    const answers = [await act(submission({ [HONEYPOT_FIELD]: "https://buy-followers.example" }), "203.0.113.11"), await act(submission({ elapsedMs: 200 }), "203.0.113.12")];

    // the same cheerful answer a real submission gets: which check caught it is not a bot's business
    expect(answers).toEqual([
      { ok: true, data: { message: THANKS } },
      { ok: true, data: { message: THANKS } },
    ]);
    expect(await reviews()).toBe(0);
    // the point of the ordering: check (1) is above `consume()`, so neither window was ever opened
    // and a script posting this in a loop leaves nothing behind at all
    expect(await windowsFor("203.0.113.11", "203.0.113.12")).toBe(0);
    expect(kickJobs).not.toHaveBeenCalled();
  });
});

describe("the store id the form posts", () => {
  it("buys no window of its own until the database has agreed it is a store", async () => {
    const forged = crypto.randomUUID();
    const address = "203.0.113.13";
    expect(await act(submission(), address, forged)).toEqual({ ok: false, error: NOT_COLLECTING });

    // nothing is keyed on the id the caller chose…
    expect(await db.apiRateWindow.count({ where: { key: `reviews:store:${forged}` } })).toBe(0);
    // …and the one window that did open is the address one, which names no store at all
    expect(await windowsFor(address)).toBe(1);
    expect(await db.apiRateWindow.count({ where: { key: addressKey(address) } })).toBe(1);
    expect(await reviews()).toBe(0);
  });

  it("is refused before the window when it is not even a string a form could carry", async () => {
    expect(await act(submission(), "203.0.113.14", "")).toEqual({ ok: false, error: NOT_COLLECTING });
    expect(await windowsFor("203.0.113.14")).toBe(0);
  });
});

describe("a store that is not offering the form", () => {
  it("does not collect reviews when its published template draws no reviews section", async () => {
    theme.product = { sections: { main: { type: "main-product" } }, order: ["main"] };
    expect(await act(submission(), "203.0.113.15")).toEqual({ ok: false, error: NOT_COLLECTING });
    expect(await reviews()).toBe(0);
  });

  it("does not collect reviews when the section is drawn with its form switched off", async () => {
    theme.product = { sections: { reviews: { type: "product-reviews", settings: { show_form: false } } }, order: ["reviews"] };
    expect(await act(submission(), "203.0.113.16")).toEqual({ ok: false, error: NOT_COLLECTING });
    expect(await reviews()).toBe(0);
  });

  it("does not collect reviews while it is still behind its password page", async () => {
    await db.store.update({ where: { id: storeId() }, data: { passwordEnabled: true, storefrontPassword: "opensesame" } });
    try {
      expect(await act(submission(), "203.0.113.17")).toEqual({ ok: false, error: NOT_COLLECTING });
      expect(await reviews()).toBe(0);
    } finally {
      await db.store.update({ where: { id: storeId() }, data: { passwordEnabled: false, storefrontPassword: null } });
    }
  });
});

describe("a submission a person made", () => {
  it("lands PENDING with the staff notification armed in the same transaction", async () => {
    // the submission carries a reviewer of its own: a real customer of this store, so a refactor
    // that read the reviewer off the form — `{ customerId: form.customerId }` — would write that id
    // rather than fail on a foreign key. `submitReviewSchema` is a plain z.object, so both extra
    // keys are stripped today and the two assertions below are the ones that would go red.
    const forged = submission({ customerId: customer.id, verifiedPurchase: true });
    expect(await act(forged, "203.0.113.18")).toEqual({ ok: true, data: { message: THANKS } });

    const row = await db.review.findFirstOrThrow({ where: { storeId: storeId(), productId: product.id } });
    expect(row).toMatchObject({ status: "PENDING", publishedAt: null, authorName: "Ada", email: "ada@example.com", rating: 5 });
    // nothing the form posted can make a review verified: the reviewer is whoever the session says,
    // and this visitor has none
    expect(row.customerId).toBeNull();
    expect(row.verifiedPurchase).toBe(false);

    const job = await db.job.findUniqueOrThrow({ where: { uniqueKey: `staff-new-review:${row.id}` } });
    expect(job).toMatchObject({ storeId: storeId(), type: "SEND_EMAIL", status: "PENDING" });
    expect(job.payload).toEqual({ kind: "STAFF_NEW_REVIEW", reviewId: row.id });
    // the queue is kicked after the write, which is what actually sends it
    expect(kickJobs).toHaveBeenCalledTimes(1);
  });

  it("is still the form's own business to get right", async () => {
    const result = await act(submission({ rating: 9, body: "" }), "203.0.113.19");
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.fieldErrors).toMatchObject({ rating: expect.any(Array), body: expect.any(Array) });
    expect(await reviews()).toBe(0);
    // a mistake in the form is caught above the windows too
    expect(await windowsFor("203.0.113.19")).toBe(0);
  });
});

describe("the two windows", () => {
  it("stop one address after its minute's worth", async () => {
    const answers = await withinOneWindow(async (attempt) => {
      const address = `203.0.113.${20 + attempt}`;
      const out = [];
      for (let i = 0; i <= REVIEWS_PER_ADDRESS_PER_MINUTE; i++) out.push(await act(submission({ authorName: `Ada ${i}` }), address));
      return out;
    });

    expect(answers.slice(0, REVIEWS_PER_ADDRESS_PER_MINUTE)).toEqual(Array(REVIEWS_PER_ADDRESS_PER_MINUTE).fill({ ok: true, data: { message: THANKS } }));
    expect(answers.at(-1)).toEqual({ ok: false, error: BUSY });
    expect(await reviews()).toBe(REVIEWS_PER_ADDRESS_PER_MINUTE);
  });

  it("stop the whole store however many addresses ask", async () => {
    const answers = await withinOneWindow(async (attempt) => {
      const out = [];
      // one call per address, so the address window (2) never fires before the store's (3)
      for (let i = 0; i <= REVIEWS_PER_STORE_PER_MINUTE; i++) out.push(await act(submission({ authorName: `Grace ${i}` }), `203.0.113.${100 + attempt * 10 + i}`));
      return out;
    });

    expect(answers.slice(0, REVIEWS_PER_STORE_PER_MINUTE)).toEqual(Array(REVIEWS_PER_STORE_PER_MINUTE).fill({ ok: true, data: { message: THANKS } }));
    expect(answers.at(-1)).toEqual({ ok: false, error: BUSY });
    expect(await reviews()).toBe(REVIEWS_PER_STORE_PER_MINUTE);
  });
});
