import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Markets against the real database: the service's rules, and — the part that matters — that the
 * adjustment reaches the cart, the priced totals and the placed order as one number, while every
 * money column stays in the store's own currency.
 *
 * createTestStore() runs no store seed, so these stores start with **no** Market rows. Half of what
 * is asserted here is that this keeps working: the base-market fallback is what holds the rest of
 * the integration suite up.
 */

// checkout page loads trigger store-wide housekeeping; keep it out of the test database run
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

/**
 * cookies() and headers() stand in for themselves, counted. Outside a request they throw exactly
 * what Next throws here (E251, "called outside a request scope"), so nothing behaves differently —
 * but the count is what lets the short-circuit test below prove they were never reached.
 */
const requestApis = vi.hoisted(() => ({ cookies: 0, headers: 0 }));
vi.mock("next/headers", () => {
  const outsideRequest = (name: string) =>
    Object.defineProperty(new Error(`\`${name}\` was called outside a request scope.`), "__NEXT_ERROR_CODE", { value: "E251", enumerable: false });
  return {
    cookies: async () => {
      requestApis.cookies++;
      throw outsideRequest("cookies");
    },
    headers: async () => {
      requestApis.headers++;
      throw outsideRequest("headers");
    },
  };
});

import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { saveDiscount } from "@/server/modules/discounts";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { addToCart, getCart } from "@/server/modules/cart";
import { applyDiscountCode, completeWithManualPayment, getCheckoutView, setContact, setShippingAddress } from "@/server/modules/checkout";
import {
  countryFor,
  createMarket,
  deleteMarket,
  ensurePrimaryMarket,
  listMarkets,
  marketForCountry,
  marketForStore,
  refreshCartMarket,
  routableMarkets,
  setMarketStatus,
  shippingCountryCodesForStore,
  updateMarket,
} from "@/server/modules/markets";
import { placeOrder, type PlaceOrderInput } from "@/server/modules/orders/place";
import { adminOrder, storefrontMarketInfo, storefrontProductCard } from "@/server/api/serialize";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { orderPayload } from "@/server/modules/webhooks/payloads";
import { orderMarketInfo, type RoutableMarket } from "@/lib/commerce/markets";
import type { ProductCard } from "@/server/storefront/queries";
import type { AddressInput } from "@/server/modules/orders/core";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { COUNTRIES } from "@/lib/countries";
import { unshippedCountries } from "@/app/(platform)/store/[handle]/settings/markets/shipping-gap";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let codId: string;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Markets");
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  codId = (await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "MANUAL", handle: "cod", name: "Cash on Delivery", additionalDetails: null } })).id;
});

afterAll(async () => {
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
});

// ───────────── builders ─────────────

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 5000,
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

async function makeVariant(title: string, opts: { price?: number; available?: number } = {}) {
  const { id } = await saveProduct(ctx.store.id, null, productInput({ title, variants: [variantInput({ price: opts.price ?? 5000, inventory: [{ locationId: ctx.location.id, available: opts.available ?? 20 }] })] }));
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

const IS_ADDRESS: AddressInput = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Laugavegur", address2: null, city: "Reykjavík", province: null, provinceCode: null, country: null, countryCode: "IS", zip: "101", phone: null };
const US_ADDRESS: AddressInput = { ...IS_ADDRESS, address1: "12 Market St", city: "Springfield", provinceCode: "IL", countryCode: "US", zip: "62701" };

const marketInput = (over: Record<string, unknown> = {}) => ({
  name: "Nordics",
  countryCodes: ["IS"],
  status: "ACTIVE" as const,
  priceAdjustmentPercent: 20,
  displayCurrencyCode: null,
  displayRate: null,
  ...over,
});

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

/** A cart with an address, so the market follows the destination rather than the (absent) request. */
async function readyCart(variantId: string, quantity: number, address = US_ADDRESS, email = "buyer@example.com") {
  const cartId = await addToCart(storeId(), null, variantId, quantity);
  await setContact(storeId(), cartId, { email, acceptsMarketing: false });
  await setShippingAddress(storeId(), cartId, address);
  return cartId;
}

// ───────────── the primary market ─────────────

describe("the primary market", () => {
  it("is created once and then left alone", async () => {
    const first = await db.$transaction((tx) => ensurePrimaryMarket(tx, { id: storeId() }));
    const second = await db.$transaction((tx) => ensurePrimaryMarket(tx, { id: storeId() }));
    expect(second).toBe(first);
    expect(await db.market.count({ where: { storeId: storeId(), isPrimary: true } })).toBe(1);

    // the database, not the service, is what makes "exactly one" true
    await expect(db.market.create({ data: { storeId: storeId(), name: "Second", handle: "second", isPrimary: true } })).rejects.toThrow();
  });

  it("can't be edited, turned off or removed", async () => {
    const primary = await db.market.findFirstOrThrow({ where: { storeId: storeId(), isPrimary: true } });
    expect(await userError(updateMarket(storeId(), primary.id, marketInput()))).toMatch(/can't be changed/);
    expect(await userError(setMarketStatus(storeId(), primary.id, "DRAFT"))).toMatch(/can't be turned off/);
    expect(await userError(deleteMarket(storeId(), primary.id))).toMatch(/can't be removed/);
  });

  it("catches every country no other market claims", async () => {
    expect((await marketForCountry(db, ctx.store, "FR")).priceAdjustmentBps).toBe(0);
    expect((await marketForCountry(db, ctx.store, null)).id).toBe((await db.market.findFirstOrThrow({ where: { storeId: storeId(), isPrimary: true } })).id);
  });
});

// ───────────── the service's rules ─────────────

describe("market rules", () => {
  it("refuses a country another market already holds, by name", async () => {
    const nordics = await createMarket(storeId(), marketInput({ name: `Nordics ${Date.now()}`, countryCodes: ["NO", "DK"] }));
    try {
      expect(await userError(createMarket(storeId(), marketInput({ name: "Scandinavia", countryCodes: ["DK"] })))).toBe(`Denmark is already in the ${nordics.name} market`);
      // its own countries are not a clash with itself
      await updateMarket(storeId(), nordics.id, marketInput({ name: nordics.name, countryCodes: ["NO", "DK", "SE"] }));
      expect((await listMarkets(storeId())).find((m) => m.id === nordics.id)!.countries.map((c) => c.code)).toEqual(["DK", "NO", "SE"]);
    } finally {
      await deleteMarket(storeId(), nordics.id);
    }
  });

  it("gives its countries back to the primary market when it is deleted, and writes an event for every change", async () => {
    const market = await createMarket(storeId(), marketInput({ name: `Iceland ${Date.now()}`, countryCodes: ["IS"], priceAdjustmentPercent: 10 }));
    expect((await marketForCountry(db, ctx.store, "IS")).priceAdjustmentBps).toBe(1000);

    await setMarketStatus(storeId(), market.id, "DRAFT");
    // a draft market routes nothing: its countries fall back at once
    expect((await marketForCountry(db, ctx.store, "IS")).priceAdjustmentBps).toBe(0);
    await setMarketStatus(storeId(), market.id, "ACTIVE");

    const removed = await deleteMarket(storeId(), market.id);
    expect(removed.countryCodes).toEqual(["IS"]);
    expect((await marketForCountry(db, ctx.store, "IS")).priceAdjustmentBps).toBe(0);
    expect(await db.marketRegion.count({ where: { marketId: market.id } })).toBe(0);

    const actions = (await db.event.findMany({ where: { storeId: storeId(), subjectType: "STORE" }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["market_created", "market_deactivated", "market_activated", "market_deleted"]));
    // the activity log routes STORE events to a screen by this prefix
    expect(actions.filter((a) => a.startsWith("market")).length).toBeGreaterThanOrEqual(4);
  });

  it("refuses a display currency without a rate", async () => {
    await expect(createMarket(storeId(), marketInput({ name: "Euroland", countryCodes: ["FR"], displayCurrencyCode: "EUR" }))).rejects.toThrow(/exchange rate for EUR/);
  });

  it("saves a market holding every country there is, and back down again", async () => {
    // "Rest of world minus the US" is a market a merchant really builds; the country list is
    // rewritten in two statements, so its size is a row count and not a transaction budget
    const all = COUNTRIES.map((c) => c.code);
    const name = `World ${Date.now()}`;
    const market = await createMarket(storeId(), marketInput({ name, countryCodes: ["NO"] }));
    try {
      await updateMarket(storeId(), market.id, marketInput({ name, countryCodes: all }));
      expect(await db.marketRegion.count({ where: { marketId: market.id } })).toBe(all.length);

      // and the rewrite replaces rather than accumulates
      await updateMarket(storeId(), market.id, marketInput({ name, countryCodes: ["NO", "DK"] }));
      expect((await listMarkets(storeId())).find((m) => m.id === market.id)!.countries.map((c) => c.code)).toEqual(["DK", "NO"]);
      expect(await db.marketRegion.count({ where: { marketId: market.id } })).toBe(2);
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });
});

/**
 * The load-bearing performance claim of the whole area: a store whose only market is the primary one
 * must never make a storefront request dynamic to discover that. If this test starts failing, every
 * storefront page in the platform has quietly become request-time.
 */
describe("the dynamic-API short circuit", () => {
  const primary: RoutableMarket = { id: "primary", name: "Primary market", status: "ACTIVE", isPrimary: true, priceAdjustmentBps: 0, currencyCode: null, displayRate: null, countryCodes: [] };
  const iceland: RoutableMarket = { ...primary, id: "iceland", name: "Iceland", isPrimary: false, countryCodes: ["IS"] };
  const store = { id: "store", currencyCode: "USD", countryCode: "US" };

  const counted = async (markets: RoutableMarket[], addressCountry?: string) => {
    const before = { ...requestApis };
    const country = await countryFor(store, markets, addressCountry);
    return { country, cookies: requestApis.cookies - before.cookies, headers: requestApis.headers - before.headers };
  };

  it("reads no cookie and no header unless a market actually routes somewhere", async () => {
    expect(await counted([primary])).toEqual({ country: null, cookies: 0, headers: 0 });
    expect(await counted([primary, { ...iceland, status: "DRAFT" }])).toEqual({ country: null, cookies: 0, headers: 0 });
    // an address the buyer already gave us is the answer on its own, whatever the request says
    expect(await counted([primary, iceland], "FR")).toEqual({ country: "FR", cookies: 0, headers: 0 });
  });

  it("does read them once a country is routed somewhere else", async () => {
    const seen = await counted([primary, iceland]);
    expect(seen.cookies).toBe(1);
    expect(seen.headers).toBe(1);
    // both threw (there is no request here), so the store's own country has the last word
    expect(seen.country).toBe("US");
  });
});

// ───────────── carts, checkout and the order ─────────────

describe("a cart in a market", () => {
  it("prices the cart, the totals and the placed order at +20%, in the store currency", async () => {
    const market = await createMarket(storeId(), marketInput({ name: `IS ${Date.now()}`, countryCodes: ["IS"], priceAdjustmentPercent: 20, displayCurrencyCode: "EUR", displayRate: "1.085" }));
    try {
      const v = await makeVariant("Linen Shirt", { price: 5000, available: 10 });
      const cartId = await readyCart(v.id, 2, IS_ADDRESS, "is@example.com");

      // the cart followed the shipping address into the market
      expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).marketId).toBe(market.id);
      const cart = (await getCart(storeId(), cartId))!;
      expect(cart.lines[0].unitPrice).toBe(6000);
      expect(cart.lines[0].lineTotal).toBe(12_000);
      expect(cart.subtotal).toBe(12_000);
      expect(cart.market).toMatchObject({ id: market.id, priceAdjustmentBps: 2000, shopCurrency: "USD", displayCurrency: "EUR", displayRate: "1.085" });

      const view = (await getCheckoutView(storeId(), cartId))!;
      expect(view.currencyCode).toBe("USD");
      expect(view.market).toEqual({ name: market.name, displayCurrencyCode: "EUR" });
      expect(view.lines[0].unitPrice).toBe(6000);
      expect(view.totals.subtotal).toBe(12_000);

      const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
      const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: true, transactions: true } });
      expect(order.currencyCode).toBe("USD");
      expect(order.marketId).toBe(market.id);
      expect(order.marketPriceAdjustmentBps).toBe(2000);
      expect(order.presentmentCurrencyCode).toBe("EUR");
      expect(order.presentmentExchangeRate?.toString()).toBe("1.085");
      expect(order.lineItems.map((l) => [l.originalUnitPrice, l.originalTotal])).toEqual([[6000, 12_000]]);
      expect(order.totalLineItemsPrice).toBe(12_000);
      // what was charged is exactly what the order says it is
      expect(order.transactions.map((t) => t.amount)).toEqual([order.totalPrice]);

      // …and an integrator can tell. Without this an Admin API or webhook client reconciling a
      // $60.00 line against a $50.00 catalogue price has nothing at all to go on.
      const expected = { id: market.id, priceAdjustmentBps: 2000, presentmentCurrencyCode: "EUR", presentmentExchangeRate: "1.085" };
      expect(orderMarketInfo(order)).toEqual(expected);
      const payload = await orderPayload(db, storeId(), order.id);
      expect(payload.market).toEqual(expected);
      expect(payload.currencyCode).toBe("USD");
      const detail = await getOrderDetail(storeId(), order.id);
      expect(adminOrder(detail!).market).toEqual(expected);
      // the rate is a Decimal on the row: it travels as a string, never a float
      expect(typeof payload.market.presentmentExchangeRate).toBe("string");
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });

  it("moves the cart between markets when the shipping country changes, and re-freezes the price", async () => {
    const market = await createMarket(storeId(), marketInput({ name: `Move ${Date.now()}`, countryCodes: ["IS"], priceAdjustmentPercent: 20 }));
    try {
      const v = await makeVariant("Travel Mug", { price: 2500, available: 10 });
      const cartId = await readyCart(v.id, 1, US_ADDRESS, "move@example.com");
      const atHome = (await getCheckoutView(storeId(), cartId))!;
      expect(atHome.lines[0].unitPrice).toBe(2500);

      await setShippingAddress(storeId(), cartId, IS_ADDRESS);
      expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).marketId).toBe(market.id);
      const abroad = (await getCheckoutView(storeId(), cartId))!;
      expect(abroad.lines[0].unitPrice).toBe(3000);
      expect(abroad.totals.subtotal).toBe(3000);
      // the payment key is what stops an intent frozen at the old price from being paid
      expect(abroad.paymentKey).not.toBe(atHome.paymentKey);

      await setShippingAddress(storeId(), cartId, US_ADDRESS);
      expect((await getCheckoutView(storeId(), cartId))!.lines[0].unitPrice).toBe(2500);
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });

  it("re-points a cart made before the market existed", async () => {
    const v = await makeVariant("Early Bird", { price: 4000, available: 10 });
    const cartId = await readyCart(v.id, 1, IS_ADDRESS, "early@example.com");
    expect((await getCart(storeId(), cartId))!.lines[0].unitPrice).toBe(4000);

    const market = await createMarket(storeId(), marketInput({ name: `Late ${Date.now()}`, countryCodes: ["IS"], priceAdjustmentPercent: 50 }));
    try {
      // no add-to-cart, no new address: simply looking at the cart is enough
      expect((await getCart(storeId(), cartId))!.lines[0].unitPrice).toBe(6000);
      expect((await refreshCartMarket(storeId(), cartId))!.id).toBe(market.id);
      expect((await getCheckoutView(storeId(), cartId))!.totals.subtotal).toBe(6000);
    } finally {
      await deleteMarket(storeId(), market.id);
    }
    // and back again once it is gone, without touching anything already placed
    expect((await getCart(storeId(), cartId))!.lines[0].unitPrice).toBe(4000);
  });

  it("scales a percentage discount with the market and leaves a fixed amount alone", async () => {
    const market = await createMarket(storeId(), marketInput({ name: `Disc ${Date.now()}`, countryCodes: ["IS"], priceAdjustmentPercent: 20 }));
    try {
      const v = await makeVariant("Discounted Tee", { price: 5000, available: 10 });

      const percentCode = `P${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      await saveDiscount(storeId(), null, { kind: "AMOUNT_OFF_PRODUCTS", method: "CODE", code: percentCode, valueType: "PERCENTAGE", percentageBps: 1000, startsAt: new Date(Date.now() - 60_000) });
      const cartId = await readyCart(v.id, 1, IS_ADDRESS, "pct@example.com");
      await applyDiscountCode(storeId(), cartId, percentCode);
      // 10% of the market price (6000), not of the catalogue price
      expect((await getCheckoutView(storeId(), cartId))!.totals.lineDiscounts).toBe(600);

      const fixedCode = `F${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      await saveDiscount(storeId(), null, { kind: "AMOUNT_OFF_PRODUCTS", method: "CODE", code: fixedCode, valueType: "FIXED_AMOUNT", amount: 1000, startsAt: new Date(Date.now() - 60_000) });
      const other = await readyCart(v.id, 1, IS_ADDRESS, "fix@example.com");
      await applyDiscountCode(storeId(), other, fixedCode);
      // a fixed amount is a store-currency value and stays $10.00
      expect((await getCheckoutView(storeId(), other))!.totals.lineDiscounts).toBe(1000);
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });

  it("leaves a checkout in progress alone when only the exchange rate changes", async () => {
    // the rate is display only: it can never change what the card is charged, so retyping it must
    // not tell a buyer mid-checkout that "your order changed" and retire a perfectly good intent
    const name = `Rates ${Date.now()}`;
    const rated = (rate: string, percent = 20) => marketInput({ name, countryCodes: ["IS"], priceAdjustmentPercent: percent, displayCurrencyCode: "EUR", displayRate: rate });
    const market = await createMarket(storeId(), rated("1.085"));
    try {
      const v = await makeVariant("Rate Tag", { price: 5000, available: 10 });
      const cartId = await readyCart(v.id, 1, IS_ADDRESS, "rates@example.com");
      const before = (await getCheckoutView(storeId(), cartId))!;

      await updateMarket(storeId(), market.id, rated("1.25"));
      const after = (await getCheckoutView(storeId(), cartId))!;
      expect(after.totals.total).toBe(before.totals.total);
      expect(after.paymentKey).toBe(before.paymentKey);

      // an adjustment, which does change the charge, still moves it
      await updateMarket(storeId(), market.id, rated("1.25", 30));
      expect((await getCheckoutView(storeId(), cartId))!.paymentKey).not.toBe(before.paymentKey);
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });
});

describe("an order whose market is gone by the time it is paid", () => {
  it("keeps the adjustment and the presentment the buyer was shown", async () => {
    const market = await createMarket(storeId(), marketInput({ name: `Vanishing ${Date.now()}`, countryCodes: ["IS"], displayCurrencyCode: "EUR", displayRate: "1.085" }));
    const v = await makeVariant("Vanishing Vase", { price: 5000, available: 10 });
    // the price was frozen in this market; the merchant removes it before the card settles
    await deleteMarket(storeId(), market.id);

    const input: PlaceOrderInput = {
      storeId: storeId(),
      currencyCode: "USD",
      taxesIncluded: false,
      taxExempt: false,
      email: "vanishing@example.com",
      phone: null,
      acceptsMarketing: false,
      shippingAddress: IS_ADDRESS,
      billingAddress: IS_ADDRESS,
      lines: [
        {
          key: v.id,
          variantId: v.id,
          productId: v.productId,
          title: "Vanishing Vase",
          variantTitle: null,
          sku: null,
          vendor: "Acme",
          imageUrl: null,
          quantity: 1,
          unitPrice: 6000,
          discountedTotal: 6000,
          taxable: true,
          requiresShipping: true,
          weightGrams: 200,
          inventoryItemId: v.inventoryItemId,
          tracked: true,
          inventoryPolicy: "DENY",
        },
      ],
      applications: [],
      allocations: [],
      shipping: null,
      taxLines: [],
      payment: { kind: "manual", providerId: codId, gatewayName: "Cash on Delivery" },
      paymentTaken: false,
      sourceName: "web",
      marketId: market.id,
      marketPriceAdjustmentBps: 2000,
      presentmentCurrencyCode: "EUR",
      presentmentExchangeRate: "1.085",
    };
    const placed = await db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });

    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, include: { lineItems: true } });
    // the money was already taken: the write drops the dangling link and keeps everything it explains itself with
    expect(order.marketId).toBeNull();
    expect(order.marketPriceAdjustmentBps).toBe(2000);
    expect(order.presentmentCurrencyCode).toBe("EUR");
    expect(order.presentmentExchangeRate?.toString()).toBe("1.085");
    expect(order.lineItems[0].originalUnitPrice).toBe(6000);
  });
});

describe("the market an /api caller is in", () => {
  it("comes from the token's store, and reaches the answers it serializes", async () => {
    // no request to read here, so the store's own country is what routes: exactly what an /api
    // call from a headless client with no country hint gets
    const market = await createMarket(storeId(), marketInput({ name: `Api ${Date.now()}`, countryCodes: ["US"], priceAdjustmentPercent: 20, displayCurrencyCode: "EUR", displayRate: "1.085" }));
    try {
      const resolved = await marketForStore(storeId(), "USD");
      expect(resolved).toMatchObject({ id: market.id, priceAdjustmentBps: 2000, shopCurrency: "USD", displayCurrency: "EUR", displayRate: "1.085" });

      const card: ProductCard = {
        id: "card",
        title: "Linen Shirt",
        handle: "linen-shirt",
        vendor: "Acme",
        productType: "",
        createdAt: new Date().toISOString(),
        image: null,
        secondImage: null,
        price: 5000,
        compareAtPrice: 6000,
        priceVaries: false,
        available: true,
        firstVariantId: null,
        variantCount: 1,
      };
      // the API answers in the store's currency with the adjustment already in the number...
      expect(storefrontProductCard(card, resolved)).toMatchObject({ price: 6000, compareAtPrice: 7200, currencyCode: "USD" });
      // ...and says which market that was, so a headless client can print its own approximation
      expect(storefrontMarketInfo(resolved)).toEqual({ id: market.id, name: market.name, priceAdjustmentBps: 2000, presentmentCurrencyCode: "EUR", presentmentExchangeRate: "1.085" });
    } finally {
      await deleteMarket(storeId(), market.id);
    }
  });
});

/**
 * Settings › Markets warns when a market names a country no shipping zone covers, because the refusal
 * otherwise arrives at the address step of a buyer's checkout ("We don't ship to this country yet")
 * and nothing in the admin ever said so. The rule is the checkout's own, through the pure helpers in
 * src/lib/commerce/shipping.ts, so the two can never answer differently.
 */
describe("a market naming a country the store doesn't ship to", () => {
  it("flags exactly that country, and stops once a zone covers the rest of the world", async () => {
    const gap = await createTestStore("Shipping gap");
    try {
      await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, gap.store.id, { countryCode: "US", currency: "USD" }));
      // the default setup ships everywhere; drop the rest-of-world marker so the only zone names US
      const restOfWorld = await db.deliveryZoneCountry.findFirstOrThrow({ where: { storeId: gap.store.id, restOfWorld: true } });
      await db.deliveryZoneCountry.delete({ where: { id: restOfWorld.id } });

      const market = await createMarket(gap.store.id, marketInput({ name: "Nordics", countryCodes: ["NO"], status: "ACTIVE" }));
      const shipsTo = await shippingCountryCodesForStore(gap.store.id);
      expect(shipsTo && [...shipsTo]).toEqual(["US"]);

      // what the page hands the screen, and what the screen itself makes of it — the screen's own
      // rule, not a copy of it, so deleting the warning from the page cannot leave this green
      const card = (await listMarkets(gap.store.id)).find((m) => m.id === market.id)!;
      expect(unshippedCountries(card.countries, shipsTo).map((c) => c.name)).toEqual(["Norway"]);

      // one rest-of-world row and the store ships everywhere again: null, so no card can be flagged
      await db.deliveryZoneCountry.create({ data: { storeId: gap.store.id, zoneId: restOfWorld.zoneId, restOfWorld: true } });
      expect(await shippingCountryCodesForStore(gap.store.id)).toBeNull();
    } finally {
      await gap.cleanup();
    }
  });

  it("says nothing about a country a zone names that no market claims", async () => {
    // the other direction is normal: the primary market catches every country, zone or no zone
    const gap = await createTestStore("Zone without market");
    try {
      await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, gap.store.id, { countryCode: "US", currency: "USD" }));
      await db.deliveryZoneCountry.deleteMany({ where: { storeId: gap.store.id, restOfWorld: true } });
      const market = await createMarket(gap.store.id, marketInput({ name: "Nordics", countryCodes: ["NO"], status: "ACTIVE" }));
      await db.deliveryZoneCountry.create({ data: { storeId: gap.store.id, zoneId: (await db.deliveryZone.findFirstOrThrow({ where: { storeId: gap.store.id } })).id, countryCode: "NO" } });

      const shipsTo = await shippingCountryCodesForStore(gap.store.id);
      expect(shipsTo && [...shipsTo].sort()).toEqual(["NO", "US"]);
      const card = (await listMarkets(gap.store.id)).find((m) => m.id === market.id)!;
      expect(unshippedCountries(card.countries, shipsTo)).toEqual([]);
    } finally {
      await gap.cleanup();
    }
  });

  it("says nothing when the zones name no country anybody could pick", async () => {
    /*
     * Checkout has three branches, not two: no rows or a rest-of-world row means everywhere, and so
     * does a union that filters the real country list down to nothing — `shippingCountries` falls
     * back to every country there, because an address form with no countries on it cannot be
     * completed. The admin has to agree, or it flags every country of every market as unreachable
     * while a buyer in any of them checks out fine.
     *
     * Both states are ones the schema permits: a zone country row carrying neither a code nor the
     * rest-of-world marker (`countryCode` is nullable and `restOfWorld` defaults false), and a zone
     * naming a code no country list knows (saveZone checks the shape, not the membership).
     */
    const blank = await createTestStore("Zones naming nobody");
    try {
      await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, blank.store.id, { countryCode: "US", currency: "USD" }));
      const zoneId = (await db.deliveryZone.findFirstOrThrow({ where: { storeId: blank.store.id } })).id;
      await db.deliveryZoneCountry.deleteMany({ where: { storeId: blank.store.id } });
      await db.deliveryZoneCountry.create({ data: { storeId: blank.store.id, zoneId, countryCode: null, restOfWorld: false } });
      expect(await shippingCountryCodesForStore(blank.store.id)).toBeNull();

      await db.deliveryZoneCountry.deleteMany({ where: { storeId: blank.store.id } });
      await db.deliveryZoneCountry.create({ data: { storeId: blank.store.id, zoneId, countryCode: "ZZ", restOfWorld: false } });
      expect(await shippingCountryCodesForStore(blank.store.id)).toBeNull();

      // and a real code beside the unknown one is the one country that comes back
      await db.deliveryZoneCountry.create({ data: { storeId: blank.store.id, zoneId, countryCode: "US", restOfWorld: false } });
      expect([...(await shippingCountryCodesForStore(blank.store.id))!]).toEqual(["US"]);
    } finally {
      await blank.cleanup();
    }
  });
});

describe("a store with no markets at all", () => {
  it("prices and places an order at base prices", async () => {
    const bare = await createTestStore("No markets");
    try {
      await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, bare.store.id, { countryCode: "US", currency: "USD" }));
      const provider = await db.paymentProvider.create({ data: { storeId: bare.store.id, kind: "MANUAL", handle: "cod", name: "Cash on Delivery" } });
      expect(await routableMarkets(db, bare.store.id)).toEqual([]);
      expect(await marketForCountry(db, bare.store, "IS")).toMatchObject({ id: null, priceAdjustmentBps: 0, shopCurrency: "USD", displayCurrency: null });

      const { id: productId } = await saveProduct(bare.store.id, null, productInput({ title: "Plain", variants: [variantInput({ price: 3300, inventory: [{ locationId: bare.location.id, available: 5 }] })] }));
      await db.product.update({ where: { id: productId }, data: { publishedAt: new Date() } });
      const variant = await db.productVariant.findFirstOrThrow({ where: { productId } });

      const cartId = await addToCart(bare.store.id, null, variant.id, 1);
      expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).marketId).toBeNull();
      expect((await getCart(bare.store.id, cartId))!.lines[0].unitPrice).toBe(3300);
      await setContact(bare.store.id, cartId, { email: "plain@example.com", acceptsMarketing: false });
      await setShippingAddress(bare.store.id, cartId, US_ADDRESS);

      const { orderToken } = await completeWithManualPayment(bare.store.id, cartId, provider.id);
      const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: true } });
      expect(order.marketId).toBeNull();
      expect(order.marketPriceAdjustmentBps).toBe(0);
      expect(order.presentmentCurrencyCode).toBeNull();
      expect(order.lineItems[0].originalUnitPrice).toBe(3300);
    } finally {
      await db.order.deleteMany({ where: { storeId: bare.store.id } });
      await bare.cleanup();
    }
  });
});
