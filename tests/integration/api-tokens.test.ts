import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Access tokens and the two HTTP APIs against the real database (docs/PLAN.md Appendix N).
 *
 * The route handlers are imported and called with plain Requests, which is possible precisely
 * because nothing in the transport touches next/server. The storefront *catalog* endpoints are
 * absent on purpose: they read through "use cache" helpers, which throw under Vitest, so they are
 * covered over HTTP in tests/e2e/api-tokens.spec.ts. The cart half is uncached and lives here.
 */

import { db } from "@/server/db";
import { authenticateToken, hashToken, issueToken, listTokens, revokeToken, rotateToken, touchLastUsed, TOKEN_SHAPE, type TokenActor } from "@/server/modules/api-tokens";
import { builtInPermissions } from "@/server/modules/staff/roles";
import { consume, resetRateLimitMemory, sweepRateWindows, windowFor } from "@/server/api/rate-limit";
import { listProducts, saveProduct } from "@/server/modules/products";
import { listActivity } from "@/server/modules/staff/activity";
import { setInventoryAvailable } from "@/server/modules/inventory";
import { saveCollection } from "@/server/modules/collections";
import { placeOrder, type PlaceOrderInput } from "@/server/modules/orders/place";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { collectionInputSchema, type CollectionInput } from "@/lib/schemas/collection";
import { COLLECTION_DOCUMENT_PRODUCT_LIMIT } from "@/server/api/documents";
import { createTestStore } from "../support/fixtures";

import * as productsRoute from "@/app/api/admin/[version]/products/route";
import * as productRoute from "@/app/api/admin/[version]/products/[id]/route";
import * as collectionsRoute from "@/app/api/admin/[version]/collections/route";
import * as collectionRoute from "@/app/api/admin/[version]/collections/[id]/route";
import * as customersRoute from "@/app/api/admin/[version]/customers/route";
import * as customerRoute from "@/app/api/admin/[version]/customers/[id]/route";
import * as ordersRoute from "@/app/api/admin/[version]/orders/route";
import * as orderRoute from "@/app/api/admin/[version]/orders/[id]/route";
import * as locationsRoute from "@/app/api/admin/[version]/locations/route";
import * as inventoryRoute from "@/app/api/admin/[version]/inventory-levels/route";
import * as cartRoute from "@/app/api/storefront/[version]/cart/route";
import * as cartItemRoute from "@/app/api/storefront/[version]/cart/[id]/route";
import * as cartLinesRoute from "@/app/api/storefront/[version]/cart/[id]/lines/route";
import * as cartLineRoute from "@/app/api/storefront/[version]/cart/[id]/lines/[lineId]/route";

const V = "2026-09";
const run = Date.now().toString(36);

type Ctx<P> = { params: Promise<P> };
const ctx = <P extends object>(params: P): Ctx<P> => ({ params: Promise.resolve(params) });

/** Every failed call is given its own address, so one case's 401s never spend another's window. */
let ipCounter = 0;
function request(path: string, init: { token?: string | null; method?: string; body?: unknown; host?: string } = {}) {
  const headers = new Headers({ "x-forwarded-for": `198.51.100.${ipCounter++ % 255}-${run}` });
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  if (init.host) headers.set("host", init.host);
  return new Request(`http://${init.host ?? "localhost:3210"}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

type Envelope = { data?: unknown; page?: { page: number; pageSize: number; total: number; hasNextPage: boolean }; error?: { type: string; message: string; fields?: Record<string, string[]> } };
const read = async (response: Response) => ({ status: response.status, headers: response.headers, body: (await response.json()) as Envelope });

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "DENY",
  tracked: true,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "API Tee",
  handle: "",
  descriptionHtml: "<p>Soft</p>",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "Shirts",
  tags: ["api"],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

/** createTestStore() makes no user and no member, so the token's creator has to be built here. */
async function makeMember(organizationId: string, name: string): Promise<TokenActor> {
  const id = randomUUID();
  await db.user.create({ data: { id, name, email: `${id}@example.com`, updatedAt: new Date() } });
  await db.member.create({ data: { id: randomUUID(), organizationId, userId: id, role: "owner", createdAt: new Date() } });
  return { id, name, permissions: builtInPermissions("owner") };
}

let a: Awaited<ReturnType<typeof createTestStore>>;
let b: Awaited<ReturnType<typeof createTestStore>>;
let ownerA: TokenActor;
let ownerB: TokenActor;
/** A full-scope Admin token for store A, and its storefront twin. */
let adminToken: string;
let storefrontToken: string;
let productA: { id: string; handle: string };
let productB: { id: string; handle: string };

const storeA = () => a.store.id;
const storeB = () => b.store.id;

beforeAll(async () => {
  a = await createTestStore("API store A");
  b = await createTestStore("API store B");
  ownerA = await makeMember(storeA(), "Ada Owner");
  ownerB = await makeMember(storeB(), "Bee Owner");

  const admin = await issueToken(storeA(), { name: "Full access", kind: "ADMIN", scopes: ["products:write", "orders:write", "customers:write"], expiresOn: null }, ownerA);
  adminToken = admin.token;
  storefrontToken = (await issueToken(storeA(), { name: "Headless", kind: "STOREFRONT", scopes: [], expiresOn: null }, ownerA)).token;

  productA = await saveProduct(storeA(), null, product({ title: "Store A Tee" }), ownerA.id);
  productB = await saveProduct(storeB(), null, product({ title: "Store B Tee" }), ownerB.id);
  await setInventoryAvailable(storeA(), { inventoryItemId: await itemOf(productA.id), locationId: a.location.id, available: 5 });
  await setInventoryAvailable(storeB(), { inventoryItemId: await itemOf(productB.id), locationId: b.location.id, available: 5 });
});

afterAll(async () => {
  await a.cleanup();
  await b.cleanup();
  await db.user.deleteMany({ where: { id: { in: [ownerA.id, ownerB.id] } } });
});

async function itemOf(productId: string) {
  const v = await db.productVariant.findFirstOrThrow({ where: { productId }, select: { inventoryItemId: true } });
  return v.inventoryItemId;
}

async function firstVariantId(productId: string) {
  const v = await db.productVariant.findFirstOrThrow({ where: { productId }, select: { id: true } });
  return v.id;
}

const collection = (over: Partial<CollectionInput> = {}): CollectionInput => ({
  title: "API collection",
  handle: "",
  descriptionHtml: "",
  imageFileId: null,
  sortOrder: "MANUAL",
  templateSuffix: null,
  seoTitle: null,
  seoDescription: null,
  published: true,
  type: "CUSTOM",
  appliedDisjunctively: false,
  rules: [],
  productIds: [],
  ...over,
});

/**
 * Bare products for the membership cases: a collection's document only ever names product ids, and
 * saveCollection checks nothing about a product but that the store owns it — so 260 rows written in
 * one statement stand in for 260 products the slow way.
 */
async function makeBareProducts(storeId: string, count: number, prefix: string) {
  const ids = Array.from({ length: count }, () => randomUUID());
  await db.product.createMany({
    data: ids.map((id, i) => ({ id, storeId, title: `${prefix} ${i}`, handle: `${prefix}-${i}`, status: "ACTIVE" as const })),
  });
  return ids;
}

const orderAddress = {
  firstName: "Ada",
  lastName: "Buyer",
  company: null,
  address1: "1 Market St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: null,
  countryCode: "US",
  zip: "62701",
  phone: null,
};

/** An order of store A, placed the way checkout places one, so /orders/{id} has something to read. */
async function placeTestOrder(): Promise<string> {
  const v = await db.productVariant.findFirstOrThrow({
    where: { productId: productA.id },
    include: { product: { select: { id: true, title: true, vendor: true } }, inventoryItem: { select: { id: true, tracked: true } } },
  });
  const input: PlaceOrderInput = {
    storeId: storeA(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: `order-${randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: orderAddress,
    billingAddress: orderAddress,
    lines: [
      {
        key: v.id,
        variantId: v.id,
        productId: v.product.id,
        title: v.product.title,
        variantTitle: null,
        sku: v.sku,
        vendor: v.product.vendor,
        imageUrl: null,
        quantity: 1,
        unitPrice: v.price,
        discountedTotal: v.price,
        taxable: true,
        requiresShipping: true,
        weightGrams: 200,
        inventoryItemId: v.inventoryItem.id,
        tracked: v.inventoryItem.tracked,
        inventoryPolicy: v.inventoryPolicy,
      },
    ],
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
  };
  const { orderId } = await db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
  return orderId;
}

// ───────────────────────── the token itself ─────────────────────────

describe("issuing a token", () => {
  it("shows the secret exactly once and keeps only its hash", async () => {
    const { token, row } = await issueToken(storeA(), { name: `Once ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    expect(token).toMatch(TOKEN_SHAPE);
    expect(row.masked).toBe(`shca_…${token.slice(-4)}`);

    const stored = await db.accessToken.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored.createdByUserId).toBe(ownerA.id);

    const listed = await listTokens(storeA());
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed.find((t) => t.id === row.id)).toMatchObject({ name: `Once ${run}`, status: "ACTIVE", createdByName: "Ada Owner", scopeSummary: "Products: View" });
  });

  it("refuses a second live token with the same name, and frees the name once it is revoked", async () => {
    const name = `Twice ${run}`;
    const first = await issueToken(storeA(), { name, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    await expect(issueToken(storeA(), { name, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA)).rejects.toThrow(/already called/);
    // the same name on the other API is a different token entirely
    await expect(issueToken(storeA(), { name, kind: "STOREFRONT", scopes: [], expiresOn: null }, ownerA)).resolves.toBeTruthy();
    await revokeToken(storeA(), first.row.id, ownerA);
    await expect(issueToken(storeA(), { name, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA)).resolves.toBeTruthy();
  });

  it("never lets an issuer grant more than they hold", async () => {
    const limited: TokenActor = { ...ownerA, permissions: builtInPermissions("limited") };
    await expect(issueToken(storeA(), { name: `Escalate ${run}`, kind: "ADMIN", scopes: ["products:write"], expiresOn: null }, limited)).rejects.toThrow(/can't grant more than you have: products:write/);
    await expect(issueToken(storeA(), { name: `Escalate ok ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, limited)).resolves.toBeTruthy();
  });

  it("keeps a storefront token scope-free and an admin token from being scope-free", async () => {
    const { row } = await issueToken(storeA(), { name: `Public ${run}`, kind: "STOREFRONT", scopes: ["products:read"], expiresOn: null }, ownerA);
    expect(row.scopes).toEqual([]);
    await expect(issueToken(storeA(), { name: `Empty ${run}`, kind: "ADMIN", scopes: [], expiresOn: null }, ownerA)).rejects.toThrow(/at least one thing/);
  });

  it("writes an activity row the log can point at Settings › Apps and API", async () => {
    // Scoped to this token's own two events, by the name every token message quotes. A window on the
    // wall clock cannot do this job: the four tests above issue and revoke tokens for the same store
    // inside the same second, so any slack wide enough to cover clock skew sweeps them in too.
    const name = `Evented ${run}`;
    const { row } = await issueToken(storeA(), { name, kind: "ADMIN", scopes: ["orders:read"], expiresOn: null }, ownerA);
    await rotateToken(storeA(), row.id, ownerA);
    // uuid(7) ids are time-ordered, so they break a tie between two events stamped the same millisecond
    const events = await db.event.findMany({ where: { storeId: storeA(), subjectType: "STORE", message: { contains: `“${name}”` } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    expect(events.map((e) => e.action)).toEqual(["token_created", "token_rotated"]);
    for (const event of events) {
      expect(event.action.startsWith("token")).toBe(true);
      expect(event.subjectId).toBe(storeA());
      expect(event.userId).toBe(ownerA.id);
      expect(event.attributeToUser).toBe(true);
      expect(event.message).toContain("Ada Owner");
    }
  });
});

describe("authenticating a token", () => {
  it("accepts a live one and refuses junk, an unknown one, a revoked one and an expired one", async () => {
    expect(await authenticateToken(adminToken)).toMatchObject({ storeId: storeA(), kind: "ADMIN" });
    expect(await authenticateToken("not-a-token")).toBe(null);
    expect(await authenticateToken(`shca_${"a".repeat(40)}`)).toBe(null);

    const revoked = await issueToken(storeA(), { name: `Revoked ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    await revokeToken(storeA(), revoked.row.id, ownerA);
    expect((await authenticateToken(revoked.token))?.revokedAt).toBeInstanceOf(Date);

    const expiring = await issueToken(storeA(), { name: `Expiring ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    await db.accessToken.update({ where: { id: expiring.row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const row = await authenticateToken(expiring.token);
    expect(row!.expiresAt!.getTime()).toBeLessThan(Date.now());
    expect((await listTokens(storeA())).find((t) => t.id === expiring.row.id)?.status).toBe("EXPIRED");
  });

  it("moves lastUsedAt on first use and leaves it alone for the rest of the minute", async () => {
    const { row } = await issueToken(storeA(), { name: `Stamped ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    expect(await touchLastUsed(row.id)).toBe(true);
    const first = await db.accessToken.findUniqueOrThrow({ where: { id: row.id }, select: { lastUsedAt: true } });
    expect(first.lastUsedAt).toBeInstanceOf(Date);

    expect(await touchLastUsed(row.id)).toBe(false);
    expect((await db.accessToken.findUniqueOrThrow({ where: { id: row.id }, select: { lastUsedAt: true } })).lastUsedAt?.getTime()).toBe(first.lastUsedAt!.getTime());

    // once the stamp is older than the throttle, the next use moves it again
    await db.accessToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date(Date.now() - 120_000) } });
    expect(await touchLastUsed(row.id)).toBe(true);
  });
});

describe("rotating a token", () => {
  it("revokes the old secret and issues a new one under the same name, in one transaction", async () => {
    const name = `Rotate ${run}`;
    const first = await issueToken(storeA(), { name, kind: "ADMIN", scopes: ["products:write"], expiresOn: null }, ownerA);
    const second = await rotateToken(storeA(), first.row.id, ownerA);

    expect(second.token).not.toBe(first.token);
    expect(second.row.name).toBe(name);
    expect(second.row.scopes).toEqual(first.row.scopes);
    expect((await authenticateToken(first.token))?.revokedAt).toBeInstanceOf(Date);
    expect((await authenticateToken(second.token))?.revokedAt).toBe(null);
    // the partial unique index on live names would refuse this if the two halves were separate writes
    expect(await db.accessToken.count({ where: { storeId: storeA(), kind: "ADMIN", name, revokedAt: null } })).toBe(1);

    await expect(rotateToken(storeA(), first.row.id, ownerA)).rejects.toThrow(/already been revoked/);
  });

  it("belongs to its store: another store's token is simply not found", async () => {
    const { row } = await issueToken(storeA(), { name: `Tenant ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    await expect(rotateToken(storeB(), row.id, ownerB)).rejects.toThrow(/not found/);
    await expect(revokeToken(storeB(), row.id, ownerB)).rejects.toThrow(/not found/);
    expect((await listTokens(storeB())).some((t) => t.id === row.id)).toBe(false);
  });
});

// ───────────────────────── the rate limiter ─────────────────────────

describe("the rate window", () => {
  it("counts up to the limit, refuses the next one, and starts again in the following window", async () => {
    resetRateLimitMemory();
    const key = `test:${randomUUID()}`;
    const first = await consume(key, 3);
    expect(first).toMatchObject({ allowed: true, limit: 3, remaining: 2 });
    expect(first.resetAt.getTime()).toBe(windowFor(Date.now()).resetAt.getTime());
    expect((await consume(key, 3)).remaining).toBe(1);
    expect((await consume(key, 3)).remaining).toBe(0);

    const over = await consume(key, 3);
    expect(over.allowed).toBe(false);
    expect(over.remaining).toBe(0);
    expect(over.retryAfterSeconds).toBeGreaterThan(0);

    // the next window is a different row entirely, so the counter is back at zero
    const next = windowFor(Date.now()).resetAt;
    await db.apiRateWindow.create({ data: { key, windowStart: next, count: 0 } });
    expect((await db.apiRateWindow.findUniqueOrThrow({ where: { key_windowStart: { key, windowStart: next } } })).count).toBe(0);
    await db.apiRateWindow.deleteMany({ where: { key } });
  });

  it("increments atomically, so a burst of concurrent calls never collides", async () => {
    resetRateLimitMemory();
    const key = `burst:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 12 }, () => consume(key, 50)));
    expect(new Set(results.map((r) => r.remaining)).size).toBe(12);
    expect(Math.min(...results.map((r) => r.remaining))).toBe(50 - 12);
    await db.apiRateWindow.deleteMany({ where: { key } });
  });

  it("sweeps windows nobody can still be counting in", async () => {
    const key = `stale:${randomUUID()}`;
    await db.apiRateWindow.create({ data: { key, windowStart: new Date(Date.now() - 7_200_000), count: 9 } });
    await sweepRateWindows();
    expect(await db.apiRateWindow.count({ where: { key } })).toBe(0);
  });
});

// ───────────────────────── the Admin API over its own handlers ─────────────────────────

describe("the Admin API", () => {
  it("lists the token's own products, with the page envelope and the rate headers", async () => {
    const response = await productsRoute.GET(request(`/api/admin/${V}/products?pageSize=2`, { token: adminToken }), ctx({ version: V }));
    const { status, headers, body } = await read(response);
    expect(status).toBe(200);
    expect(headers.get("X-RateLimit-Limit")).toBe("120");
    expect(Number(headers.get("X-RateLimit-Remaining"))).toBeGreaterThanOrEqual(0);
    expect(headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
    // an Admin token has no business in a browser, so nothing invites one
    expect(headers.get("Access-Control-Allow-Origin")).toBe(null);
    const rows = body.data as { id: string; title: string }[];
    expect(rows.some((r) => r.id === productA.id)).toBe(true);
    expect(rows.some((r) => r.id === productB.id)).toBe(false);
    expect(body.page).toMatchObject({ page: 1, pageSize: 2 });
  });

  it("refuses a call with no bearer, junk, or a token of the other API", async () => {
    for (const token of [null, "nonsense", storefrontToken]) {
      const { status, body } = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token }), ctx({ version: V })));
      expect(status).toBe(401);
      expect(body.error?.type).toBe("unauthorized");
    }
    const wrongFamily = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token: storefrontToken }), ctx({ version: V })));
    expect(wrongFamily.body.error?.message).toContain("Storefront API");
  });

  it("answers 404 for a version it does not serve, before it even reads the token", async () => {
    const { status, body } = await read(await productsRoute.GET(request(`/api/admin/2020-01/products`, { token: adminToken }), ctx({ version: "2020-01" })));
    expect(status).toBe(404);
    expect(body.error?.type).toBe("unknown_api_version");
  });

  it("names the scope a token is missing", async () => {
    const readOnly = await issueToken(storeA(), { name: `Read only ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    const listed = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token: readOnly.token }), ctx({ version: V })));
    expect(listed.status).toBe(200);

    const created = await read(await productsRoute.POST(request(`/api/admin/${V}/products`, { token: readOnly.token, body: product() }), ctx({ version: V })));
    expect(created.status).toBe(403);
    expect(created.body.error).toMatchObject({ type: "forbidden", message: "This token needs the products:write scope" });

    const orders = await read(await ordersRoute.GET(request(`/api/admin/${V}/orders`, { token: readOnly.token }), ctx({ version: V })));
    expect(orders.status).toBe(403);
    expect(orders.body.error?.message).toContain("orders:read");
  });

  it("calls an unknown filter value a 422 rather than letting Prisma fail", async () => {
    const bad = await read(await productsRoute.GET(request(`/api/admin/${V}/products?status=SOLD`, { token: adminToken }), ctx({ version: V })));
    expect(bad.status).toBe(422);
    expect(bad.body.error?.fields).toHaveProperty("status");
    const badOrders = await read(await ordersRoute.GET(request(`/api/admin/${V}/orders?financialStatus=NOPE`, { token: adminToken }), ctx({ version: V })));
    expect(badOrders.status).toBe(422);
    // a value the column does know still works
    expect((await read(await productsRoute.GET(request(`/api/admin/${V}/products?status=ACTIVE`, { token: adminToken }), ctx({ version: V })))).status).toBe(200);
  });

  it("creates a product that the admin's own list then shows", async () => {
    const response = await productsRoute.POST(request(`/api/admin/${V}/products`, { token: adminToken, body: product({ title: `Created by API ${run}` }) }), ctx({ version: V }));
    const { status, headers, body } = await read(response);
    expect(status).toBe(201);
    const created = body.data as { id: string; handle: string };
    expect(headers.get("Location")).toBe(`/api/admin/${V}/products/${created.id}`);

    const inAdmin = await listProducts(storeA(), { q: `Created by API ${run}` });
    expect(inAdmin.rows.map((r) => r.id)).toContain(created.id);

    // An app holding a token is not the person who created it. Appendix N used to say the write was
    // credited to that person; the actor plumbing replaced that with the app's own name, so a token
    // that leaks or outlives its creator no longer writes their name into the log.
    const event = await db.event.findFirstOrThrow({ where: { storeId: storeA(), subjectType: "PRODUCT", subjectId: created.id }, orderBy: { createdAt: "asc" } });
    expect(event).toMatchObject({ userId: null, attributeToUser: false, attributeToApp: true, appTitle: expect.stringContaining("(Admin API)") });

    // and the activity log names the token rather than leaving the Staff cell blank
    const { rows } = await listActivity(storeA(), { subjectType: "PRODUCT", page: 1 });
    expect(rows.find((r) => r.subjectId === created.id)?.actor).toEqual({ kind: "app", title: "Full access (Admin API)" });
  });

  it("hands GET's document straight back to PUT", async () => {
    const got = await read(await productRoute.GET(request(`/api/admin/${V}/products/${productA.id}`, { token: adminToken }), ctx({ version: V, id: productA.id })));
    expect(got.status).toBe(200);
    const detail = got.body.data as { handle: string; document: ProductInput };
    expect(detail.document.title).toBe("Store A Tee");

    const edited = { ...detail.document, title: "Store A Tee (edited)" };
    const put = await read(await productRoute.PUT(request(`/api/admin/${V}/products/${productA.id}`, { token: adminToken, method: "PUT", body: edited }), ctx({ version: V, id: productA.id })));
    expect(put.status).toBe(200);

    const after = await db.product.findUniqueOrThrow({ where: { id: productA.id } });
    expect(after.title).toBe("Store A Tee (edited)");
    // everything the body did not mean to change is still there — handle above all
    expect(after.handle).toBe(detail.handle);
    expect(after.vendor).toBe("Acme");
    expect(after.productType).toBe("Shirts");
    expect(after.tags).toEqual(["api"]);
    expect(after.descriptionHtml).toContain("Soft");
  });

  it("leaves stock alone when a document is replaced", async () => {
    const { id } = await saveProduct(storeA(), null, product({ title: `Stocked ${run}` }), ownerA.id);
    const inventoryItemId = await itemOf(id);
    await setInventoryAvailable(storeA(), { inventoryItemId, locationId: a.location.id, available: 10 });

    const got = await read(await productRoute.GET(request(`/api/admin/${V}/products/${id}`, { token: adminToken }), ctx({ version: V, id })));
    const document = (got.body.data as { document: ProductInput }).document;
    expect(document.variants[0].inventory).toEqual([{ locationId: a.location.id, available: 10 }]);

    // three units sell while the client is still holding that document
    await setInventoryAvailable(storeA(), { inventoryItemId, locationId: a.location.id, available: 7 });
    const marker = new Date();

    const put = await read(
      await productRoute.PUT(request(`/api/admin/${V}/products/${id}`, { token: adminToken, method: "PUT", body: { ...document, title: `Stocked ${run} v2` } }), ctx({ version: V, id })),
    );
    expect(put.status).toBe(200);

    // the stale 10 did not put the sold units back, and wrote no CORRECTION row claiming it had to
    const level = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId, locationId: a.location.id } } });
    expect(level.available).toBe(7);
    expect(await db.inventoryAdjustment.count({ where: { inventoryItemId, createdAt: { gt: marker } } })).toBe(0);
    // and the field the replace was actually about did change
    expect((await db.product.findUniqueOrThrow({ where: { id } })).title).toBe(`Stocked ${run} v2`);
  });

  it("refuses a partial replace rather than blanking the fields it leaves out", async () => {
    const partial = { title: "Half a product", status: "ACTIVE", options: [], variants: [variant()] };
    const { status, body } = await read(
      await productRoute.PUT(request(`/api/admin/${V}/products/${productA.id}`, { token: adminToken, method: "PUT", body: partial }), ctx({ version: V, id: productA.id })),
    );
    expect(status).toBe(422);
    expect(body.error?.message).toContain("handle");
    expect(body.error?.fields).toHaveProperty("vendor");
    expect((await db.product.findUniqueOrThrow({ where: { id: productA.id } })).vendor).toBe("Acme");
  });

  it("creates and reads a customer, and reports a duplicate email on the field", async () => {
    const email = `api-${run}@example.com`;
    const created = await read(
      await customersRoute.POST(
        request(`/api/admin/${V}/customers`, {
          token: adminToken,
          body: { firstName: "Api", lastName: "Buyer", email, phone: "", note: "", tags: [], taxExempt: false, acceptsMarketing: false, address: null },
        }),
        ctx({ version: V }),
      ),
    );
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };

    const profile = await read(await customerRoute.GET(request(`/api/admin/${V}/customers/${id}`, { token: adminToken }), ctx({ version: V, id })));
    expect(profile.body.data).toMatchObject({ id, email, currencyCode: "USD", orderCount: 0 });

    const clash = await read(
      await customersRoute.POST(
        request(`/api/admin/${V}/customers`, {
          token: adminToken,
          body: { firstName: "Other", lastName: "Buyer", email, phone: "", note: "", tags: [], taxExempt: false, acceptsMarketing: false, address: null },
        }),
        ctx({ version: V }),
      ),
    );
    expect(clash.status).toBe(422);
    expect(clash.body.error?.fields).toHaveProperty("email");

    const patched = await read(
      await customerRoute.PATCH(request(`/api/admin/${V}/customers/${id}`, { token: adminToken, method: "PATCH", body: { note: "Called us" } }), ctx({ version: V, id })),
    );
    expect(patched.status).toBe(200);
    expect((await db.customer.findUniqueOrThrow({ where: { id } })).note).toBe("Called us");
  });

  it("sets stock through the same function the admin's own edit calls", async () => {
    const locations = await read(await locationsRoute.GET(request(`/api/admin/${V}/locations`, { token: adminToken }), ctx({ version: V })));
    const locationId = (locations.body.data as { id: string }[])[0].id;
    expect(locationId).toBe(a.location.id);

    const inventoryItemId = await itemOf(productA.id);
    const set = await read(
      await inventoryRoute.POST(request(`/api/admin/${V}/inventory-levels`, { token: adminToken, body: { inventoryItemId, locationId, available: 9 } }), ctx({ version: V })),
    );
    expect(set.status).toBe(200);

    const level = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId, locationId } } });
    expect(level.available).toBe(9);
    // the ledger row the admin edit writes is there too
    const ledger = await db.inventoryAdjustment.findFirst({ where: { inventoryItemId, locationId }, orderBy: { createdAt: "desc" } });
    expect(ledger).toBeTruthy();

    const listed = await read(await inventoryRoute.GET(request(`/api/admin/${V}/inventory-levels?locationId=${locationId}`, { token: adminToken }), ctx({ version: V })));
    expect((listed.body.data as { inventoryItemId: string; available: number }[]).find((r) => r.inventoryItemId === inventoryItemId)?.available).toBe(9);

    const noLocation = await read(await inventoryRoute.GET(request(`/api/admin/${V}/inventory-levels`, { token: adminToken }), ctx({ version: V })));
    expect(noLocation.status).toBe(422);

    // another store's location is "no such location", not "your stock is zero everywhere"
    for (const wrong of [b.location.id, "not-a-location"]) {
      const answer = await read(await inventoryRoute.GET(request(`/api/admin/${V}/inventory-levels?locationId=${wrong}`, { token: adminToken }), ctx({ version: V })));
      expect(answer.status).toBe(404);
      expect(answer.body.error?.type).toBe("not_found");
    }
    const setElsewhere = await read(
      await inventoryRoute.POST(request(`/api/admin/${V}/inventory-levels`, { token: adminToken, body: { inventoryItemId, locationId: b.location.id, available: 3 } }), ctx({ version: V })),
    );
    expect(setElsewhere.status).toBe(422);
  });

  it("creates a collection and reads it back as a document", async () => {
    const created = await read(
      await collectionsRoute.POST(
        request(`/api/admin/${V}/collections`, {
          token: adminToken,
          body: { title: `API collection ${run}`, type: "CUSTOM", productIds: [productA.id], rules: [], published: true },
        }),
        ctx({ version: V }),
      ),
    );
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };
    const listed = await read(await collectionsRoute.GET(request(`/api/admin/${V}/collections`, { token: adminToken }), ctx({ version: V })));
    expect((listed.body.data as { id: string }[]).some((c) => c.id === id)).toBe(true);
  });

  it("round-trips a collection document, refuses a partial one, and then deletes it", async () => {
    const created = await read(
      await collectionsRoute.POST(request(`/api/admin/${V}/collections`, { token: adminToken, body: collection({ title: `Round trip ${run}`, productIds: [productA.id] }) }), ctx({ version: V })),
    );
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };

    const got = await read(await collectionRoute.GET(request(`/api/admin/${V}/collections/${id}`, { token: adminToken }), ctx({ version: V, id })));
    expect(got.status).toBe(200);
    const detail = got.body.data as { handle: string; document: CollectionInput };
    expect(detail.document.productIds).toEqual([productA.id]);

    // the document's key list is hand-kept beside getCollectionForEdit's input: a rename on either
    // side would turn every PUT into a permanent 422, and this is what would notice
    const put = await read(
      await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: { ...detail.document, title: `Round trip ${run} v2` } }), ctx({ version: V, id })),
    );
    expect(put.status).toBe(200);

    const after = await db.collection.findUniqueOrThrow({ where: { id }, include: { products: true } });
    expect(after.title).toBe(`Round trip ${run} v2`);
    expect(after.handle).toBe(detail.handle);
    expect(after.type).toBe("CUSTOM");
    expect(after.products.map((p) => p.productId)).toEqual([productA.id]);

    const partial = await read(await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: { title: "Half" } }), ctx({ version: V, id })));
    expect(partial.status).toBe(422);
    expect(partial.body.error?.fields).toHaveProperty("productIds");

    const deleted = await read(await collectionRoute.DELETE(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "DELETE" }), ctx({ version: V, id })));
    expect(deleted.status).toBe(200);
    expect(await db.collection.count({ where: { id } })).toBe(0);
  });

  it("hands back every product of a manual collection past the editor's 250, and takes it straight back", async () => {
    const productIds = await makeBareProducts(storeA(), 260, `cap-${run}`);
    const { id } = await saveCollection(storeA(), null, collection({ title: `Long collection ${run}`, productIds }), ownerA.id);

    const got = await read(await collectionRoute.GET(request(`/api/admin/${V}/collections/${id}`, { token: adminToken }), ctx({ version: V, id })));
    expect(got.status).toBe(200);
    const detail = got.body.data as { productsCount: number; products: unknown[]; document: CollectionInput };
    expect(detail.productsCount).toBe(260);
    // the document is complete — it is what PUT takes back — while the display rows, which carry
    // titles and images no client sends back, keep the editor's cap
    expect(detail.document.productIds).toEqual(productIds);
    expect(detail.products).toHaveLength(250);

    const put = await read(
      await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: detail.document }), ctx({ version: V, id })),
    );
    expect(put.status).toBe(200);
    expect(await db.collectionProduct.count({ where: { collectionId: id } })).toBe(260);
    const after = await db.collectionProduct.findMany({ where: { collectionId: id }, select: { productId: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    expect(after.map((r) => r.productId)).toEqual(productIds);
    expect((await db.collection.findUniqueOrThrow({ where: { id } })).productsCount).toBe(260);

    /*
     * And the same document reordered, because the membership write is no longer one upsert per
     * product: rows that already sit where the document puts them are left alone and the rest are
     * rewritten, so a reversal is the case that proves the survivors did not keep a stale position.
     * One product is dropped at the same time, since a removal takes a different branch than a move.
     */
    const reordered = [...productIds].reverse().slice(0, 259);
    const moved = await read(
      await collectionRoute.PUT(
        request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: { ...detail.document, productIds: reordered } }),
        ctx({ version: V, id }),
      ),
    );
    expect(moved.status).toBe(200);
    const rows = await db.collectionProduct.findMany({ where: { collectionId: id }, select: { productId: true, position: true }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.productId)).toEqual(reordered);
    expect(rows.map((r) => r.position)).toEqual(reordered.map((_, i) => i));
    expect((await db.collection.findUniqueOrThrow({ where: { id } })).productsCount).toBe(259);

    await db.collection.delete({ where: { id } });
    await db.product.deleteMany({ where: { id: { in: productIds } } });
  });

  it("keeps an automated collection's ids capped, because its PUT never reads them", async () => {
    const productIds = await makeBareProducts(storeA(), 260, `smart-${run}`);
    const { id } = await saveCollection(
      storeA(),
      null,
      collection({ title: `Smart collection ${run}`, type: "SMART", sortOrder: "BEST_SELLING", rules: [{ column: "TITLE", relation: "STARTS_WITH", condition: `smart-${run}` }] }),
      ownerA.id,
    );
    expect((await db.collection.findUniqueOrThrow({ where: { id } })).productsCount).toBe(260);

    const got = await read(await collectionRoute.GET(request(`/api/admin/${V}/collections/${id}`, { token: adminToken }), ctx({ version: V, id })));
    const detail = got.body.data as { productsCount: number; document: CollectionInput };
    /*
     * The complete-ids read is for manual collections only. saveCollection writes an automated
     * collection's membership from its rules and ignores the ids it is sent, so a complete list here
     * would be ids nothing takes back — and one past the document schema's 5000 would make the round
     * trip below impossible over an array the write path never looks at.
     */
    expect(detail.productsCount).toBe(260);
    expect(detail.document.productIds).toHaveLength(250);

    const put = await read(
      await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: detail.document }), ctx({ version: V, id })),
    );
    expect(put.status).toBe(200);
    expect(await db.collectionProduct.count({ where: { collectionId: id } })).toBe(260);

    await db.collection.delete({ where: { id } });
    await db.product.deleteMany({ where: { id: { in: productIds } } });
  });

  it("refuses to replace a manual collection longer than the document schema can carry", async () => {
    const created = await read(
      await collectionsRoute.POST(request(`/api/admin/${V}/collections`, { token: adminToken, body: collection({ title: `Too long ${run}`, productIds: [productA.id] }) }), ctx({ version: V })),
    );
    const { id } = created.body.data as { id: string };
    const got = await read(await collectionRoute.GET(request(`/api/admin/${V}/collections/${id}`, { token: adminToken }), ctx({ version: V, id })));
    const document = (got.body.data as { document: CollectionInput }).document;

    // the count is the column the guard reads; 5001 real products would be minutes of setup for the
    // same question — does PUT refuse when the document could not have carried them all?
    await db.collection.update({ where: { id }, data: { productsCount: COLLECTION_DOCUMENT_PRODUCT_LIMIT + 1 } });
    const put = await read(await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: document }), ctx({ version: V, id })));
    expect(put.status).toBe(422);
    expect(put.body.error?.message).toContain("5001");
    expect(put.body.error?.message).toContain("5000");
    // it names the one place that can still change it: the admin's collection editor edits a window
    // and keeps what it never loaded (tests/integration/collection-editor-window.test.ts)
    expect(put.body.error?.message).toMatch(/keeps the others/);
    // and nothing was dropped on the way to that answer
    expect(await db.collectionProduct.count({ where: { collectionId: id } })).toBe(1);

    /*
     * The refusal has to be what a client doing the round trip actually meets, and such a client
     * sends back the document it was handed — which past this ceiling is longer than
     * `collectionInputSchema` will parse. So the collection's own size is answered BEFORE the body
     * is validated; asked the other way round, the answer would be zod's "Too big" about an array,
     * which says nothing about why this collection cannot be replaced.
     */
    const overLong = { ...document, productIds: Array.from({ length: COLLECTION_DOCUMENT_PRODUCT_LIMIT + 1 }, (_, i) => `p-${i}`) };
    const long = await read(await collectionRoute.PUT(request(`/api/admin/${V}/collections/${id}`, { token: adminToken, method: "PUT", body: overLong }), ctx({ version: V, id })));
    expect(long.status).toBe(422);
    expect(long.body.error?.message).toContain("5001");
    expect(long.body.error?.message).not.toMatch(/too big/i);
    await db.collection.delete({ where: { id } });

    // the guard's number is the schema's number: a document of exactly the limit parses, one more
    // does not, so the refusal can never name a ceiling the schema would have accepted
    const ids = (n: number) => ({ ...collection(), productIds: Array.from({ length: n }, (_, i) => `p-${i}`) });
    expect(collectionInputSchema.safeParse(ids(COLLECTION_DOCUMENT_PRODUCT_LIMIT)).success).toBe(true);
    expect(collectionInputSchema.safeParse(ids(COLLECTION_DOCUMENT_PRODUCT_LIMIT + 1)).success).toBe(false);
  });

  it("reads one order and changes its note and tags, and nothing else", async () => {
    const orderId = await placeTestOrder();
    const got = await read(await orderRoute.GET(request(`/api/admin/${V}/orders/${orderId}`, { token: adminToken }), ctx({ version: V, id: orderId })));
    expect(got.status).toBe(200);
    expect(got.body.data).toMatchObject({ id: orderId, currencyCode: "USD", financialStatus: "PENDING" });
    expect((got.body.data as { lineItems: unknown[] }).lineItems).toHaveLength(1);

    const patched = await read(
      await orderRoute.PATCH(request(`/api/admin/${V}/orders/${orderId}`, { token: adminToken, method: "PATCH", body: { note: "Gift wrap", tags: ["vip", "api"] } }), ctx({ version: V, id: orderId })),
    );
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ note: "Gift wrap", tags: ["vip", "api"] });
    const row = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(row.note).toBe("Gift wrap");
    expect(row.tags).toEqual(["vip", "api"]);
    // the timeline names the app, as every other API write does
    const event = await db.event.findFirstOrThrow({ where: { storeId: storeA(), subjectType: "ORDER", subjectId: orderId, action: "note" } });
    expect(event).toMatchObject({ userId: null, attributeToUser: false, attributeToApp: true, appTitle: "Full access (Admin API)" });

    // a PATCH that asks for nothing is the caller's mistake, not a no-op success
    const empty = await read(await orderRoute.PATCH(request(`/api/admin/${V}/orders/${orderId}`, { token: adminToken, method: "PATCH", body: {} }), ctx({ version: V, id: orderId })));
    expect(empty.status).toBe(422);
    expect(empty.body.error?.message).toContain("note or tags");

    const missing = await read(await orderRoute.GET(request(`/api/admin/${V}/orders/nope-${run}`, { token: adminToken }), ctx({ version: V, id: `nope-${run}` })));
    expect(missing.status).toBe(404);
  });

  it("deletes a customer, and cannot delete it twice", async () => {
    const created = await read(
      await customersRoute.POST(
        request(`/api/admin/${V}/customers`, {
          token: adminToken,
          body: { firstName: "Gone", lastName: "Soon", email: `api-delete-${run}@example.com`, phone: "", note: "", tags: [], taxExempt: false, acceptsMarketing: false, address: null },
        }),
        ctx({ version: V }),
      ),
    );
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };

    const deleted = await read(await customerRoute.DELETE(request(`/api/admin/${V}/customers/${id}`, { token: adminToken, method: "DELETE" }), ctx({ version: V, id })));
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toMatchObject({ id, deleted: true });
    expect(await db.customer.count({ where: { id } })).toBe(0);

    const again = await read(await customerRoute.DELETE(request(`/api/admin/${V}/customers/${id}`, { token: adminToken, method: "DELETE" }), ctx({ version: V, id })));
    expect(again.status).toBe(404);
  });
});

describe("the store comes from the token, never from the host", () => {
  it("returns store A's products even when the call is addressed to store B", async () => {
    const onStoreBHost = request(`/api/admin/${V}/products`, { token: adminToken, host: `${b.store.id}.localhost:3210` });
    const { body } = await read(await productsRoute.GET(onStoreBHost, ctx({ version: V })));
    const ids = (body.data as { id: string }[]).map((r) => r.id);
    expect(ids).toContain(productA.id);
    expect(ids).not.toContain(productB.id);
  });

  it("calls another store's product a 404, not a 403", async () => {
    const { status, body } = await read(await productRoute.GET(request(`/api/admin/${V}/products/${productB.id}`, { token: adminToken }), ctx({ version: V, id: productB.id })));
    expect(status).toBe(404);
    expect(body.error?.type).toBe("not_found");
    // and it is still there afterwards
    expect(await db.product.count({ where: { id: productB.id } })).toBe(1);
  });

  it("neither replaces nor deletes another store's collection", async () => {
    const other = await saveCollection(storeB(), null, collection({ title: `Store B collection ${run}` }), ownerB.id);
    const put = await read(
      await collectionRoute.PUT(request(`/api/admin/${V}/collections/${other.id}`, { token: adminToken, method: "PUT", body: collection({ title: "Taken over" }) }), ctx({ version: V, id: other.id })),
    );
    expect(put.status).toBe(404);
    const removed = await read(await collectionRoute.DELETE(request(`/api/admin/${V}/collections/${other.id}`, { token: adminToken, method: "DELETE" }), ctx({ version: V, id: other.id })));
    expect(removed.status).toBe(404);
    expect((await db.collection.findUniqueOrThrow({ where: { id: other.id } })).title).toBe(`Store B collection ${run}`);
  });

  it("refuses to delete another store's product", async () => {
    const { status } = await read(await productRoute.DELETE(request(`/api/admin/${V}/products/${productB.id}`, { token: adminToken, method: "DELETE" }), ctx({ version: V, id: productB.id })));
    expect(status).toBe(404);
    expect(await db.product.count({ where: { id: productB.id } })).toBe(1);
  });
});

// ───────────────────────── the Storefront API's cart half ─────────────────────────

describe("the Storefront API", () => {
  it("creates a cart, hands back a checkout link, and carries CORS headers", async () => {
    const variantId = await firstVariantId(productA.id);
    const response = await cartRoute.POST(request(`/api/storefront/${V}/cart`, { token: storefrontToken, body: { lines: [{ variantId, quantity: 2 }] } }), ctx({ version: V }));
    const { status, headers, body } = await read(response);
    expect(status).toBe(201);
    expect(headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(headers.get("X-RateLimit-Limit")).toBe("600");

    const cart = body.data as { id: string; itemCount: number; subtotal: number; checkoutUrl: string; lines: unknown[] };
    expect(cart.itemCount).toBe(2);
    expect(cart.subtotal).toBe(5000);
    const token = await db.cart.findUniqueOrThrow({ where: { id: cart.id }, select: { recoveryToken: true } });
    expect(cart.checkoutUrl).toContain(`/checkouts/recover/${token.recoveryToken}`);
    // nothing about a buyer ever leaves through this shape
    expect(JSON.stringify(cart)).not.toContain("email");
    expect(JSON.stringify(cart)).not.toContain("address");
  });

  it("checks every line before it creates anything", async () => {
    const good = await firstVariantId(productA.id);
    const before = await db.cart.count({ where: { storeId: storeA() } });
    const { status, body } = await read(
      await cartRoute.POST(
        request(`/api/storefront/${V}/cart`, { token: storefrontToken, body: { lines: [{ variantId: good, quantity: 1 }, { variantId: good, quantity: 99 }] } }),
        ctx({ version: V }),
      ),
    );
    expect(status).toBe(422);
    expect(body.error?.message).toMatch(/available|sold out/);
    // the first line did not quietly become a cart the client was never told about
    expect(await db.cart.count({ where: { storeId: storeA() } })).toBe(before);
  });

  it("refuses another store's variant with the storefront's own sentence", async () => {
    const otherVariant = await firstVariantId(productB.id);
    const { status, body } = await read(
      await cartRoute.POST(request(`/api/storefront/${V}/cart`, { token: storefrontToken, body: { lines: [{ variantId: otherVariant, quantity: 1 }] } }), ctx({ version: V })),
    );
    expect(status).toBe(422);
    expect(body.error?.message).toBe("This product is no longer available");
  });

  it("reads, adds to, changes and empties a cart", async () => {
    const variantId = await firstVariantId(productA.id);
    const created = await read(await cartRoute.POST(request(`/api/storefront/${V}/cart`, { token: storefrontToken, body: { lines: [{ variantId, quantity: 1 }] } }), ctx({ version: V })));
    const id = (created.body.data as { id: string }).id;

    const got = await read(await cartItemRoute.GET(request(`/api/storefront/${V}/cart/${id}`, { token: storefrontToken }), ctx({ version: V, id })));
    expect(got.status).toBe(200);

    const noted = await read(await cartItemRoute.PATCH(request(`/api/storefront/${V}/cart/${id}`, { token: storefrontToken, method: "PATCH", body: { note: "Leave at the door" } }), ctx({ version: V, id })));
    expect((noted.body.data as { note: string }).note).toBe("Leave at the door");

    const added = await read(await cartLinesRoute.POST(request(`/api/storefront/${V}/cart/${id}/lines`, { token: storefrontToken, body: { variantId, quantity: 1 } }), ctx({ version: V, id })));
    expect((added.body.data as { itemCount: number }).itemCount).toBe(2);

    const lineId = (added.body.data as { lines: { id: string }[] }).lines[0].id;
    const patched = await read(
      await cartLineRoute.PATCH(request(`/api/storefront/${V}/cart/${id}/lines/${lineId}`, { token: storefrontToken, method: "PATCH", body: { quantity: 3 } }), ctx({ version: V, id, lineId })),
    );
    expect((patched.body.data as { itemCount: number }).itemCount).toBe(3);

    const removed = await read(
      await cartLineRoute.DELETE(request(`/api/storefront/${V}/cart/${id}/lines/${lineId}`, { token: storefrontToken, method: "DELETE" }), ctx({ version: V, id, lineId })),
    );
    expect((removed.body.data as { itemCount: number; lines: unknown[] }).lines).toHaveLength(0);

    // asking for more than the store has says exactly what the cart page would say
    const tooMany = await read(await cartLinesRoute.POST(request(`/api/storefront/${V}/cart/${id}/lines`, { token: storefrontToken, body: { variantId, quantity: 999 } }), ctx({ version: V, id })));
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.error?.message).toMatch(/Only \d+ of Store A Tee/);
  });

  it("does not know another store's cart", async () => {
    const variantId = await firstVariantId(productB.id);
    const cartId = await (await import("@/server/modules/cart")).addToCart(storeB(), null, variantId, 1);
    const { status } = await read(await cartItemRoute.GET(request(`/api/storefront/${V}/cart/${cartId}`, { token: storefrontToken }), ctx({ version: V, id: cartId })));
    expect(status).toBe(404);
  });

  it("cannot reach the Admin API at all", async () => {
    const { status, body } = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token: storefrontToken }), ctx({ version: V })));
    expect(status).toBe(401);
    expect(body.error?.message).toContain("Storefront API");
  });

  it("answers 403 store_locked while the password page is on", async () => {
    const variantId = await firstVariantId(productA.id);
    await db.store.update({ where: { id: storeA() }, data: { passwordEnabled: true, storefrontPassword: "opensesame" } });
    try {
      const { status, body } = await read(await cartRoute.POST(request(`/api/storefront/${V}/cart`, { token: storefrontToken, body: { lines: [{ variantId, quantity: 1 }] } }), ctx({ version: V })));
      expect(status).toBe(403);
      expect(body.error?.type).toBe("store_locked");
    } finally {
      await db.store.update({ where: { id: storeA() }, data: { passwordEnabled: false, storefrontPassword: null } });
    }
  });
});

describe("a revoked token stops working immediately", () => {
  it("answers 200 before and 401 after, without tripping the failed-auth limiter", async () => {
    const { token, row } = await issueToken(storeA(), { name: `Revoke live ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    const before = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token }), ctx({ version: V })));
    expect(before.status).toBe(200);

    await revokeToken(storeA(), row.id, ownerA);
    // several retries in a row still get the honest answer, not a 429
    for (let i = 0; i < 5; i++) {
      const after = await read(await productsRoute.GET(request(`/api/admin/${V}/products`, { token }), ctx({ version: V })));
      expect(after.status).toBe(401);
      expect(after.body.error).toMatchObject({ type: "unauthorized", message: "That token has been revoked" });
    }
  });

  it("answers 429 with Retry-After once one address has failed too often", async () => {
    resetRateLimitMemory();
    const ip = `203.0.113.${(Date.now() % 200) + 1}`;
    const attempt = () => {
      const headers = new Headers({ "x-forwarded-for": ip, authorization: `Bearer shca_${"z".repeat(40)}` });
      return productsRoute.GET(new Request(`http://localhost:3210/api/admin/${V}/products`, { headers }), ctx({ version: V }));
    };
    let limited: Response | null = null;
    for (let i = 0; i < 70 && !limited; i++) {
      const response = await attempt();
      if (response.status === 429) limited = response;
    }
    expect(limited).not.toBe(null);
    expect(Number(limited!.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await read(limited!)).body.error?.type).toBe("rate_limited");
    await db.apiRateWindow.deleteMany({ where: { key: { startsWith: "anon:" } } });
  });

  it("answers 429 with Retry-After when one token calls too often", async () => {
    resetRateLimitMemory();
    const { token, row } = await issueToken(storeA(), { name: `Busy ${run}`, kind: "ADMIN", scopes: ["products:read"], expiresOn: null }, ownerA);
    // stand in for 120 calls already made this minute, rather than actually making them
    const key = `token:${row.id}`;
    const { start } = windowFor(Date.now());
    await db.apiRateWindow.upsert({ where: { key_windowStart: { key, windowStart: start } }, create: { key, windowStart: start, count: 120 }, update: { count: 120 } });

    const response = await productsRoute.GET(request(`/api/admin/${V}/products`, { token }), ctx({ version: V }));
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(response.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect((await read(response)).body.error?.type).toBe("rate_limited");
    await db.apiRateWindow.deleteMany({ where: { key } });
  });
});
