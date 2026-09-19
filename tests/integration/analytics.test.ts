import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Phase 3 "done when": the dashboard's numbers match an independent check of the same orders.
 * The SQL sums in src/server/modules/analytics are compared with the reference implementation in
 * src/lib/analytics/metrics.ts, computed from the order rows read back with Prisma.
 */

vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

/**
 * The beacon route's own two dependencies, for the rate-limit case at the bottom of this file.
 * `getStoreByHandle` is a "use cache" helper, which throws outside Next; the beacon only wants the
 * row. The limit is shrunk so the case can exceed it in a second rather than in ten minutes — the
 * real one is deliberately loose, because every local caller shares one anonymous key.
 */
vi.mock("@/server/modules/stores", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStoreByHandle: async (handle: string) => {
    const { db: database } = await import("@/server/db");
    return (await database.organization.findUnique({ where: { slug: handle }, include: { store: true } }))?.store ?? null;
  },
}));
vi.mock("@/server/api/rate-limit", async (importOriginal) => ({ ...(await importOriginal<object>()), EVENTS_LIMIT_PER_MINUTE: 4 }));

import { db } from "@/server/db";
import { saveProduct } from "@/server/modules/products";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { completeWithManualPayment, setContact, setShippingAddress } from "@/server/modules/checkout";
import { createRefund, markAsPaid } from "@/server/modules/orders/operations";
import { editOrder } from "@/server/modules/orders/edit";
import { loadDashboard } from "@/server/modules/analytics/dashboard";
import { customerCounts, orderSumsByBucket, productSales, refundSumsByBucket, salesByChannel, sessionCounts, totalOrderSums, totalRefundSums } from "@/server/modules/analytics/queries";
import { orderSumsOf, refundSumsOf, returningCustomersOf, salesMetrics, type OrderRecord, type RefundRecord } from "@/lib/analytics/metrics";
import { presetRange, resolveRange } from "@/lib/analytics/dates";
import { POST as postEvents } from "@/app/api/events/route";
import { anonKeyFromHeaders, EVENTS_LIMIT_PER_MINUTE, resetRateLimitMemory, windowFor } from "@/server/api/rate-limit";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let codId: string;
const storeId = () => ctx.store.id;
const TZ = "America/New_York";

beforeAll(async () => {
  ctx = await createTestStore("Analytics");
  await db.store.update({ where: { id: ctx.store.id }, data: { ianaTimezone: TZ } });
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  codId = (await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "MANUAL", handle: "cod", name: "Cash on Delivery (COD)" } })).id;
  await db.taxRate.create({ data: { storeId: ctx.store.id, countryCode: "US", provinceCode: null, title: "Sales tax", ratePpm: 50_000 } });
});

afterAll(async () => {
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
});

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
  variants: [variantInput()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

async function makeVariant(title: string, price: number) {
  const { id } = await saveProduct(ctx.store.id, null, productInput({ title, variants: [variantInput({ price })] }));
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

const address = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Market St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null };

/** An order placed through the checkout, then moved to `at` (orders are counted by processedAt). */
async function placeOrder(variantId: string, quantity: number, email: string, at: Date) {
  const cart = await db.cart.create({ data: { storeId: storeId(), currencyCode: "USD" } });
  await db.cartLine.create({ data: { storeId: storeId(), cartId: cart.id, variantId, quantity } });
  await setContact(storeId(), cart.id, { email, acceptsMarketing: false });
  await setShippingAddress(storeId(), cart.id, address);
  const { orderToken } = await completeWithManualPayment(storeId(), cart.id, codId);
  const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken } });
  await db.order.update({ where: { id: order.id }, data: { processedAt: at, createdAt: at } });
  return order;
}

/** Every order of the store as the reference implementation wants it. */
async function orderRecords(): Promise<OrderRecord[]> {
  const orders = await db.order.findMany({
    where: { storeId: storeId() },
    include: {
      lineItems: { include: { discountAllocations: { include: { discountApplication: true } } } },
      shippingLines: true,
      taxLines: true,
    },
  });
  return orders.map((o) => ({
    processedAt: o.processedAt,
    test: o.test,
    taxesIncluded: o.taxesIncluded,
    customerId: o.customerId,
    lines: o.lineItems.map((l) => ({
      originalTotal: l.originalTotal,
      productDiscount: l.totalDiscount,
      orderDiscount: l.discountAllocations.filter((a) => a.discountApplication.discountClass === "ORDER").reduce((s, a) => s + a.allocatedAmount, 0),
    })),
    shipping: o.shippingLines.map((s) => s.discountedPrice),
    taxes: o.taxLines.map((t) => t.price),
  }));
}

async function refundRecords(): Promise<RefundRecord[]> {
  const refunds = await db.refund.findMany({ where: { storeId: storeId() }, include: { lineItems: true, shippingLines: true, order: true } });
  return refunds.map((r) => ({
    processedAt: r.processedAt ?? r.createdAt,
    orderTest: r.order.test,
    orderTaxesIncluded: r.order.taxesIncluded,
    lines: r.lineItems.map((l) => ({ subtotal: l.subtotal, totalTax: l.totalTax })),
    shipping: r.shippingLines.map((s) => ({ subtotal: s.subtotalAmount, tax: s.taxAmount })),
  }));
}

const day = (iso: string) => new Date(`${iso}T15:00:00.000Z`);

describe("analytics", () => {
  it("every dashboard number matches the same figure computed from the order rows", async () => {
    const mug = await makeVariant("Analytics Mug", 2000);
    const tote = await makeVariant("Analytics Tote", 5000);

    // two days of orders, one repeat customer, one refund
    const first = await placeOrder(mug.id, 2, "buyer-a@example.com", day("2026-06-02"));
    await placeOrder(tote.id, 1, "buyer-b@example.com", day("2026-06-03"));
    const repeat = await placeOrder(mug.id, 1, "buyer-a@example.com", day("2026-06-04"));
    // a test order never counts
    const excluded = await placeOrder(tote.id, 3, "buyer-c@example.com", day("2026-06-03"));
    await db.order.update({ where: { id: excluded.id }, data: { test: true } });

    await markAsPaid(storeId(), first.id, null);
    const lines = await db.lineItem.findMany({ where: { orderId: first.id } });
    await createRefund(storeId(), first.id, { lines: [{ lineItemId: lines[0].id, quantity: 1, restockType: "NO_RESTOCK" }], shipping: null, notifyCustomer: false }, null);
    await db.refund.updateMany({ where: { orderId: first.id }, data: { processedAt: day("2026-06-05") } });

    const { range } = resolveRange({ range: "custom", since: "2026-06-01", until: "2026-06-30" }, TZ, day("2026-06-30"));
    const [orderRows, refundRows, records, refunds] = await Promise.all([orderSumsByBucket(storeId(), range), refundSumsByBucket(storeId(), range), orderRecords(), refundRecords()]);

    // the SQL sums equal the reference sums over the same rows
    expect(totalOrderSums(orderRows)).toEqual(orderSumsOf(records, range.start, range.end));
    expect(totalRefundSums(refundRows)).toEqual(refundSumsOf(refunds, range.start, range.end));

    const expected = salesMetrics(orderSumsOf(records, range.start, range.end), refundSumsOf(refunds, range.start, range.end));
    const dashboard = await loadDashboard(storeId(), range, null);
    expect(dashboard.sales).toEqual(expected);
    // three real orders: 2×$20 + $5 shipping, $50 + $5, $20 + $5, plus 5% tax on the items
    expect(expected.orders).toBe(3);
    expect(expected.grossSales).toBe(2 * 2000 + 5000 + 2000);
    expect(expected.returns).toBe(2000);
    expect(expected.netSales).toBe(expected.grossSales - expected.discounts - expected.returns);
    // total sales = net sales + shipping + the taxes added on top of prices (this store is tax-exclusive)
    const sums = orderSumsOf(records, range.start, range.end);
    const refundSums = refundSumsOf(refunds, range.start, range.end);
    expect(expected.totalSales).toBe(expected.netSales + expected.shipping + (sums.taxesOnTop - refundSums.taxesOnTopRefunded));

    // the series adds up to the totals, and each bucket matches its own day
    const seriesSales = dashboard.series.reduce((s, p) => s + p.totalSales, 0);
    expect(seriesSales).toBe(expected.totalSales);
    const june2 = dashboard.series.find((p) => p.key === "2026-06-02")!;
    expect(june2.orders).toBe(1);

    // customers: buyer-a ordered twice (the second is a returning order), buyer-b once
    const customers = await customerCounts(storeId(), range);
    expect(customers).toEqual({ customers: returningCustomersOf(records, range.start, range.end).customers, returning: returningCustomersOf(records, range.start, range.end).returning });
    const later = resolveRange({ range: "custom", since: "2026-06-04", until: "2026-06-30" }, TZ, day("2026-06-30")).range;
    expect(await customerCounts(storeId(), later)).toEqual({ customers: 1, returning: 1 });

    // per product: the mug sold 3 and had 1 refunded
    const products = await productSales(storeId(), range);
    const mugRow = products.find((p) => p.title === "Analytics Mug")!;
    expect(mugRow).toMatchObject({ quantity: 3, refundedQuantity: 1, grossSales: 6000, returns: 2000 });

    // per channel: everything came from the online store
    const channels = await salesByChannel(storeId(), range);
    expect(channels.map((c) => c.channel)).toEqual(["web"]);
    expect(channels[0].orders).toBe(3);
    expect(channels[0].grossSales).toBe(expected.grossSales);

    // a day with no orders is still a bucket, at zero
    const empty = dashboard.series.find((p) => p.key === "2026-06-10")!;
    expect(empty).toMatchObject({ orders: 0, totalSales: 0, sessions: 0 });
    expect(repeat.id).toBeTruthy();
  });

  it("counts sessions, the funnel and conversion from storefront events", async () => {
    const variant = await makeVariant("Session Item", 3000);
    const order = await placeOrder(variant.id, 1, "session-buyer@example.com", day("2026-07-02"));
    const cartId = (await db.order.findUniqueOrThrow({ where: { id: order.id }, select: { cartId: true } })).cartId!;

    const event = (sessionId: string, type: string, at: string, extra: Record<string, unknown> = {}) =>
      db.storefrontEvent.create({
        data: { storeId: storeId(), type: type as never, visitorId: `v-${sessionId}`, sessionId, occurredAt: day(at), deviceType: "mobile", ...extra },
      });

    // one session that bought (through its cart), one that only browsed, one that reached checkout
    await event("s-buyer", "PAGE_VIEW", "2026-07-02", { path: "/", referrer: "https://www.google.com/" });
    await event("s-buyer", "ADD_TO_CART", "2026-07-02", { cartId });
    await event("s-buyer", "CHECKOUT_STARTED", "2026-07-02", { cartId });
    await event("s-browser", "PAGE_VIEW", "2026-07-02", { path: "/products/thing", deviceType: "desktop" });
    await event("s-abandoner", "PAGE_VIEW", "2026-07-03", { path: "/" });
    await event("s-abandoner", "ADD_TO_CART", "2026-07-03");
    await event("s-abandoner", "CHECKOUT_STARTED", "2026-07-03");

    const { range } = resolveRange({ range: "custom", since: "2026-07-01", until: "2026-07-31" }, TZ, day("2026-07-31"));
    expect(await sessionCounts(storeId(), range)).toEqual({ sessions: 3, addedToCart: 2, reachedCheckout: 2, converted: 1 });

    const dashboard = await loadDashboard(storeId(), range, null);
    expect(dashboard.funnel.map((f) => [f.key, f.sessions])).toEqual([
      ["sessions", 3],
      ["addedToCart", 2],
      ["reachedCheckout", 2],
      ["converted", 1],
    ]);
    expect(dashboard.metrics.find((m) => m.key === "conversionRate")!.value).toBeCloseTo(33.33, 1);
    expect(dashboard.devices).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Mobile", sessions: 2 })]));
    expect(dashboard.referrers).toEqual(expect.arrayContaining([expect.objectContaining({ label: "google.com", sessions: 1 })]));
  });

  it("compares a range with the period before it", async () => {
    const variant = await makeVariant("Compare Item", 1000);
    await placeOrder(variant.id, 1, "compare-a@example.com", day("2026-08-10"));
    await placeOrder(variant.id, 2, "compare-b@example.com", day("2026-08-20"));

    const now = day("2026-08-31");
    const { range, comparison } = resolveRange({ range: "custom", since: "2026-08-16", until: "2026-08-31", compare: "previous_period" }, TZ, now);
    expect(comparison).not.toBeNull();
    const dashboard = await loadDashboard(storeId(), range, comparison);
    const orders = dashboard.metrics.find((m) => m.key === "orders")!;
    expect(orders.value).toBe(1);
    expect(orders.previous).toBe(1);
    expect(orders.change).toBe(0);
    const sales = dashboard.metrics.find((m) => m.key === "totalSales")!;
    // $20 of items in the range against $10 before it, both with $5 shipping and 5% tax
    expect(sales.value).toBeGreaterThan(sales.previous!);
    expect(sales.change).toBeGreaterThan(0);

    // a preset range resolves against the store's zone without throwing
    expect(presetRange("last_30_days", TZ, now).granularity).toBe("day");
  });

  /**
   * An order edit against the dashboard (docs/PLAN.md Appendix Q). Appendix Q reasons that an
   * edit's two halves already land in the numbers — the added line carries `originalTotal` and a
   * TaxLine hung off the order, the removed units go back through the refund engine — but reasoning
   * is not coverage, and nothing on any screen goes red when the sums drift from the rows.
   *
   * So: the same three identities the first case asserts, re-run over an edited order, plus the
   * arithmetic each half owes. The deltas are what stop the case passing vacuously if both sides of
   * an identity drift together — a tax line the added item never got is invisible to the reference
   * implementation *and* to the SQL, because both read TaxLine by its `orderId`.
   */
  it("counts both halves of an order edit, on the order's own day and the refund's", async () => {
    const shirt = await makeVariant("Edited Shirt", 3000);
    const badge = await makeVariant("Edit Badge", 800);
    const order = await placeOrder(shirt.id, 2, "edit-buyer@example.com", day("2026-09-03"));
    await markAsPaid(storeId(), order.id, null);

    const { range } = resolveRange({ range: "custom", since: "2026-09-01", until: "2026-09-30" }, TZ, day("2026-09-30"));
    const sumsOf = async () => {
      const [records, refunds] = await Promise.all([orderRecords(), refundRecords()]);
      return salesMetrics(orderSumsOf(records, range.start, range.end), refundSumsOf(refunds, range.start, range.end));
    };
    const before = await sumsOf();

    // one item on, one unit of the shirt off — the edit screen's own shape, submission id and all
    const [placedLine] = await db.lineItem.findMany({ where: { orderId: order.id } });
    await editOrder(storeId(), order.id, { id: crypto.randomUUID(), additions: [{ variantId: badge.id, quantity: 1 }], removals: [{ lineItemId: placedLine.id, quantity: 1 }] }, null);
    // refunds count on their own date, so the removal half is pinned into the range the way the
    // first case pins its refund
    await db.refund.updateMany({ where: { orderId: order.id }, data: { processedAt: day("2026-09-05") } });

    const [orderRows, refundRows, records, refunds] = await Promise.all([orderSumsByBucket(storeId(), range), refundSumsByBucket(storeId(), range), orderRecords(), refundRecords()]);

    // the SQL sums still equal the reference sums over the same rows, and the dashboard still equals both
    expect(totalOrderSums(orderRows)).toEqual(orderSumsOf(records, range.start, range.end));
    expect(totalRefundSums(refundRows)).toEqual(refundSumsOf(refunds, range.start, range.end));
    const expected = salesMetrics(orderSumsOf(records, range.start, range.end), refundSumsOf(refunds, range.start, range.end));
    expect((await loadDashboard(storeId(), range, null)).sales).toEqual(expected);

    // …and each half moved the figure it owns, by exactly what its own row says
    const added = await db.lineItem.findFirstOrThrow({ where: { orderId: order.id, orderEditId: { not: null } } });
    expect(added.originalTotal).toBe(800);
    expect(expected.grossSales).toBe(before.grossSales + added.originalTotal);

    const refunded = await db.refundLineItem.findFirstOrThrow({ where: { refund: { orderId: order.id } } });
    expect(refunded.subtotal).toBe(3000);
    expect(expected.returns).toBe(before.returns + refunded.subtotal);
    expect(expected.netSales).toBe(before.netSales + added.originalTotal - refunded.subtotal);

    // the added line's tax reaches the numbers only through TaxLine.orderId, which both sides join on
    const addedTax = await db.taxLine.findMany({ where: { orderId: order.id, lineItemId: added.id } });
    expect(addedTax.map((t) => t.price)).toEqual([40]);
    expect(refunded.totalTax).toBe(150);
    expect(expected.taxes).toBe(before.taxes + 40 - 150);
    // this store is tax-exclusive, so every tax it charges (and refunds) is added on top
    expect(expected.totalSales).toBe(expected.netSales + expected.shipping + expected.taxes);

    // the order still counts once, on the day it was placed, edit and all
    expect(expected.orders).toBe(before.orders);
    const dashboard = await loadDashboard(storeId(), range, null);
    expect(dashboard.series.find((p) => p.key === "2026-09-03")!.orders).toBe(1);

    // The reporting-period quirk itself, which every assertion above is blind to because they are
    // all whole-range totals: September is wide enough to hold both halves, so a regression that
    // bucketed refunds on the order's `processedAt` would leave all of them green. September is
    // this case's alone (the others run in June, July and August), so each bucket is this order.
    const bucket = (key: string) => [orderRows.find((r) => r.bucket === key), refundRows.find((r) => r.bucket === key)] as const;
    const [placedDay, noRefundThatDay] = bucket("2026-09-03");
    // the addition counts on the order's own day, with the rest of the order
    expect(placedDay!.grossSales).toBe(before.grossSales + added.originalTotal);
    expect(placedDay!.orders).toBe(1);
    expect(noRefundThatDay).toBeUndefined();
    const [noOrderThatDay, refundDay] = bucket("2026-09-05");
    // the removal counts on the refund's, two days after the order it belongs to
    expect(refundDay!.returns).toBe(refunded.subtotal);
    expect(refundDay!.taxesRefunded).toBe(refunded.totalTax);
    expect(noOrderThatDay).toBeUndefined();
    // and the chart draws the same two days: the sale on one, the money going back on the other
    expect(dashboard.series.find((p) => p.key === "2026-09-05")!.orders).toBe(0);
    expect(dashboard.series.find((p) => p.key === "2026-09-05")!.totalSales).toBeLessThan(0);
  });
});

describe("the beacon route", () => {
  const PATH = "/rate-limited";

  const beacon = (handle: string, ip: string) =>
    new Request("http://localhost/api/events", {
      method: "POST",
      headers: {
        host: `${handle}.localhost:3000`,
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36",
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({ events: [{ type: "PAGE_VIEW", path: PATH }] }),
    });

  /**
   * Post more than the limit from one address. The window is a fixed minute aligned to the clock,
   * so a run that straddles a boundary would see the count restart; that is retried from a fresh
   * address (a new address is a new key) rather than left to flake.
   */
  async function spendTheWindow(handle: string) {
    for (let attempt = 0; ; attempt++) {
      const ip = `198.51.100.${40 + attempt}`;
      resetRateLimitMemory();
      await db.storefrontEvent.deleteMany({ where: { storeId: storeId(), path: PATH } });
      const startedIn = windowFor(Date.now()).start.getTime();
      const statuses: number[] = [];
      for (let i = 0; i < EVENTS_LIMIT_PER_MINUTE + 2; i++) statuses.push((await postEvents(beacon(handle, ip))).status);
      if (windowFor(Date.now()).start.getTime() === startedIn) return { ip, statuses };
    }
  }

  it("stops writing events once the window is spent, and still answers 204 every time", async () => {
    const { slug } = await db.organization.findUniqueOrThrow({ where: { id: storeId() }, select: { slug: true } });
    const { ip, statuses } = await spendTheWindow(slug);

    // a refused beacon is indistinguishable from an accepted one, so the browser never retries
    expect(statuses).toEqual(Array(EVENTS_LIMIT_PER_MINUTE + 2).fill(204));
    expect(await db.storefrontEvent.count({ where: { storeId: storeId(), path: PATH } })).toBe(EVENTS_LIMIT_PER_MINUTE);

    // the counter is namespaced per store: one noisy visitor cannot spend another store's window
    const key = anonKeyFromHeaders(new Headers({ "x-forwarded-for": ip }), `events:${storeId()}`);
    expect(key).toContain(`events:${storeId()}`);
    expect(await db.apiRateWindow.count({ where: { key } })).toBe(1);

    await db.apiRateWindow.deleteMany({ where: { key } });
    await db.storefrontEvent.deleteMany({ where: { storeId: storeId(), path: PATH } });
  });

  it("refuses a request for a host that is no store at all", async () => {
    expect((await postEvents(beacon("nobody-lives-here", "198.51.100.90"))).status).toBe(404);
  });
});
