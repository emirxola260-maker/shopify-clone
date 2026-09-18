import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `getCollectionProducts` is `"use cache"`, which is inert outside Next's compiler — but the
 * `cacheLife()`/`cacheTag()` calls inside it throw outside a cache scope. Stubbing exactly those
 * two is what lets the wiring case below call the real function against the real database, and is
 * the same trick tests/integration/sitemap.test.ts uses.
 */
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cacheLife: () => {},
  cacheTag: () => {},
}));

/**
 * The storefront's "Best selling" sort, against the real database.
 *
 * `BEST_SELLING` is the schema default for a collection, the zod default, what the `all`
 * pseudo-collection uses and the second option the shopper sees, so what this ranking says is what
 * most storefront listings show. `getCollectionProducts` is `"use cache"` and throws outside a Next
 * request, which is why the ranking lives in its own uncached export and why the comparator is
 * exported separately: both halves of the sort are provable here, and only the page around them
 * needs a browser (tests/e2e).
 *
 * "Which orders count" is not this file's invention — it is the analytics module's orderScope
 * (src/server/modules/analytics/queries.ts): this store, `test = false`, processed inside the
 * window. The cases below pin each clause of that, because a storefront best-seller list that
 * disagrees with the admin's Top-products card is worse than no list at all.
 */

import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput } from "@/server/modules/orders/place";
import { createRefund } from "@/server/modules/orders/operations";
import { BEST_SELLING_WINDOW_DAYS, bestSellerRank, byBestSelling, getCollectionProducts } from "@/server/storefront/queries";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** a second tenant, to prove one store's sales never rank another store's catalog */
let other: Awaited<ReturnType<typeof createTestStore>>;
/** a third, whose catalog only the listing case sells into, so its order is its own */
let listing: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Best selling");
  other = await createTestStore("Best selling elsewhere");
  listing = await createTestStore("Best selling listing");
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [storeId(), other.store.id, listing.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
  await listing.cleanup();
});

// ───────────── builders ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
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

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Item",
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
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

/** A single untracked variant, so placing an order never fails on stock. */
async function makeProduct(title: string, store = storeId()) {
  const { id } = await saveProduct(store, null, product({ title }));
  const v = await db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
  return { productId: id, variant: v };
}
type Made = Awaited<ReturnType<typeof makeProduct>>;

const address = {
  firstName: "Test",
  lastName: "Buyer",
  company: null,
  address1: "1 Main St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: "United States",
  countryCode: "US",
  zip: "62701",
  phone: null,
};

/** Sells `quantity` of one product, the way checkout sells it. `paid` orders can be refunded. */
async function sell(p: Made, quantity: number, opts: { store?: string; test?: boolean; paid?: boolean } = {}) {
  const v = p.variant;
  const input: PlaceOrderInput = {
    storeId: opts.store ?? storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: `buyer-${randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines: [
      {
        key: v.id,
        variantId: v.id,
        productId: p.productId,
        title: v.product.title,
        variantTitle: null,
        sku: v.sku,
        vendor: v.product.vendor,
        imageUrl: null,
        quantity,
        unitPrice: v.price,
        discountedTotal: v.price * quantity,
        taxable: true,
        requiresShipping: true,
        weightGrams: 200,
        inventoryItemId: v.inventoryItemId,
        tracked: v.inventoryItem.tracked,
        inventoryPolicy: v.inventoryPolicy,
      },
    ],
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: opts.paid ? { kind: "paid", gatewayName: "Manual" } : { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    ...(opts.test ? { test: true } : {}),
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

const unitsOf = (rank: Map<string, number>, p: Made) => rank.get(p.productId) ?? 0;

/** A listing row as getCollectionProducts builds it: the card plus its manual position. */
const row = (p: Made | { productId: string }, over: { position?: number; createdAt?: string } = {}) => ({
  card: { id: p.productId, createdAt: over.createdAt ?? "2026-01-01T00:00:00.000Z" },
  position: over.position ?? Number.MAX_SAFE_INTEGER,
});

describe("bestSellerRank", () => {
  it("counts units per product, ignores test orders and other stores, and drops nobody from the listing", async () => {
    const [a, b, c] = await Promise.all([makeProduct("Unsold A"), makeProduct("Best B"), makeProduct("Second C")]);

    // B sells twice (two orders, so it is units and not orders that are summed), C once, A never
    await sell(b, 1);
    await sell(b, 1);
    await sell(c, 1);

    const rank = await bestSellerRank(storeId());
    expect([unitsOf(rank, b), unitsOf(rank, c), unitsOf(rank, a)]).toEqual([2, 1, 0]);
    expect(unitsOf(rank, b)).toBeGreaterThan(unitsOf(rank, c));
    expect(unitsOf(rank, c)).toBeGreaterThan(unitsOf(rank, a));
    // an unsold product is simply absent; every reader of the map reads a missing product as zero
    expect(rank.has(a.productId)).toBe(false);

    // …and "absent" must mean last, not gone: A is still in the sorted listing, at the end
    const listing = [row(a), row(b), row(c)].sort(byBestSelling(rank));
    expect(listing.map((r) => r.card.id)).toEqual([b.productId, c.productId, a.productId]);

    // a test order is not a sale — the same clause the admin's Top-products card applies
    await sell(a, 5, { test: true });
    expect(unitsOf(await bestSellerRank(storeId()), a)).toBe(0);

    // another store's sales never rank this one's catalog
    const elsewhere = await makeProduct("Elsewhere", other.store.id);
    await sell(elsewhere, 4, { store: other.store.id });
    const after = await bestSellerRank(storeId());
    expect(after.has(elsewhere.productId)).toBe(false);
    expect(unitsOf(await bestSellerRank(other.store.id), elsewhere)).toBe(4);
  });

  it("lowers a product's count when a unit is refunded", async () => {
    const p = await makeProduct("Refunded D");
    const placed = await sell(p, 3, { paid: true });
    expect(unitsOf(await bestSellerRank(storeId()), p)).toBe(3);

    const li = await db.lineItem.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await createRefund(storeId(), placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN" }], notifyCustomer: false }, null);

    // currentQuantity is the column a refund keeps honest, which is why the ranking counts it
    expect(unitsOf(await bestSellerRank(storeId()), p)).toBe(2);
  });

  it("only counts sales inside the rolling window", async () => {
    const p = await makeProduct("Stale E");
    const placed = await sell(p, 2);
    expect(unitsOf(await bestSellerRank(storeId()), p)).toBe(2);

    const dayMs = 86_400_000;
    await db.order.update({ where: { id: placed.orderId }, data: { processedAt: new Date(Date.now() - (BEST_SELLING_WINDOW_DAYS + 1) * dayMs) } });
    expect(unitsOf(await bestSellerRank(storeId()), p)).toBe(0);

    // just inside the window still counts
    await db.order.update({ where: { id: placed.orderId }, data: { processedAt: new Date(Date.now() - (BEST_SELLING_WINDOW_DAYS - 1) * dayMs) } });
    expect(unitsOf(await bestSellerRank(storeId()), p)).toBe(2);
  });
});

// ───────────── the listing that has to actually use them ─────────────

/**
 * The one line this item exists to add is `case "best-selling":` inside `getCollectionProducts`,
 * and the two halves above would stay green if it were deleted: the sort would quietly fall through
 * to position-then-newest, which is the bug that was being fixed. So the listing itself is asked.
 */
describe("getCollectionProducts", () => {
  it("really orders the whole catalog by the ranking, not by the fallback", async () => {
    const store = listing.store.id;
    // created oldest-first, so the position-then-newest fallback would put the last one first
    const first = await makeProduct("Listing first", store);
    const middle = await makeProduct("Listing middle", store);
    const last = await makeProduct("Listing last", store);
    await sell(first, 9, { store });
    await sell(middle, 4, { store });

    const best = await getCollectionProducts(store, null, { sort: "best-selling", page: 1, perPage: 50, filters: {} });
    expect(best.products.map((p) => p.id)).toEqual([first.productId, middle.productId, last.productId]);

    // and it is a different order from the arm it used to fall through to
    const fallback = await getCollectionProducts(store, null, { sort: "created-descending", page: 1, perPage: 50, filters: {} });
    expect(fallback.products.map((p) => p.id)).toEqual([last.productId, middle.productId, first.productId]);
  });
});

// ───────────── the comparator the sort switch uses ─────────────

describe("byBestSelling", () => {
  it("puts the best seller first, whatever the position-then-newest fallback would have said", () => {
    // the default arm's order is exactly this: position ascending, then newest first
    const rows = [
      row({ productId: "first-by-position" }, { position: 1, createdAt: "2026-01-01T00:00:00.000Z" }),
      row({ productId: "newest" }, { position: 2, createdAt: "2026-06-01T00:00:00.000Z" }),
      row({ productId: "best-seller" }, { position: 3, createdAt: "2025-01-01T00:00:00.000Z" }),
    ];
    const rank = new Map([
      ["best-seller", 7],
      ["newest", 1],
    ]);

    expect([...rows].sort(byBestSelling(rank)).map((r) => r.card.id)).toEqual(["best-seller", "newest", "first-by-position"]);
    // and it really is a different order from the fallback, not the same list by luck
    expect([...rows].sort((a, b) => a.position - b.position || b.card.createdAt.localeCompare(a.card.createdAt)).map((r) => r.card.id)).toEqual([
      "first-by-position",
      "newest",
      "best-seller",
    ]);
  });

  it("breaks ties on manual position, then on newest", () => {
    const rows = [
      row({ productId: "tied-old" }, { position: 5, createdAt: "2025-01-01T00:00:00.000Z" }),
      row({ productId: "tied-new" }, { position: 5, createdAt: "2026-01-01T00:00:00.000Z" }),
      row({ productId: "tied-front" }, { position: 2, createdAt: "2024-01-01T00:00:00.000Z" }),
    ];
    const rank = new Map([
      ["tied-old", 3],
      ["tied-new", 3],
      ["tied-front", 3],
    ]);
    expect([...rows].sort(byBestSelling(rank)).map((r) => r.card.id)).toEqual(["tied-front", "tied-new", "tied-old"]);
  });
});
