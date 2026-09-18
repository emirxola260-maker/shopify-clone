import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * "Free shipping over there too": a FREE_SHIPPING discount restricted to a list of countries that
 * also covers the store's rest-of-world zone (Discount.includeRestOfWorld), end to end against the
 * real database — saved through the discounts module, then applied at checkout to three addresses:
 * one the store has a named zone for, one only the catch-all zone covers, and the same overseas
 * address with the box unticked.
 */

// checkout page loads trigger store-wide housekeeping; keep it out of the test database run
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { getDiscountForEdit, saveDiscount } from "@/server/modules/discounts";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { applyDiscountCode, getCheckoutView, setContact, setShippingAddress } from "@/server/modules/checkout";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
const STARTS_AT = new Date(Date.now() - 60_000);

beforeAll(async () => {
  ctx = await createTestStore("Free shipping");
  // the default setup: a Domestic zone naming US (Standard 500 / free over 5000) and a rest-of-world
  // zone with International 2000 — so US is a named destination and JP is not
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
});

afterAll(async () => {
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
});

// ───────────── builders ─────────────

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2000,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: false,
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

async function makeVariant(title: string) {
  const { id } = await saveProduct(storeId(), null, productInput({ title, variants: [variantInput({ inventory: [{ locationId: ctx.location.id, available: 50 }] })] }));
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

const addressIn = (countryCode: string, provinceCode: string | null) => ({
  firstName: "Ada",
  lastName: "Lovelace",
  company: null,
  address1: "12 Market St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode,
  country: null,
  countryCode,
  zip: "62701",
  phone: null,
});

/** A cart of one $20 item with contact details and a shipping address in `countryCode`. */
async function cartShippingTo(variantId: string, countryCode: string, provinceCode: string | null = null) {
  const cart = await db.cart.create({ data: { storeId: storeId(), currencyCode: "USD" } });
  await db.cartLine.create({ data: { storeId: storeId(), cartId: cart.id, variantId, quantity: 1 } });
  await setContact(storeId(), cart.id, { email: `buyer-${cart.id.slice(0, 8)}@example.com`, acceptsMarketing: false });
  await setShippingAddress(storeId(), cart.id, addressIn(countryCode, provinceCode));
  return cart.id;
}

/** Save a free-shipping code for `countries`, optionally covering the rest of the world too. */
async function freeShippingCode(countries: string[], includeRestOfWorld: boolean) {
  const code = `ROW${Math.random().toString(36).slice(2, 9).toUpperCase()}`;
  const saved = await saveDiscount(storeId(), null, {
    kind: "FREE_SHIPPING",
    method: "CODE",
    code,
    destinationSelectionType: "COUNTRIES",
    destinationCountryCodes: countries,
    includeRestOfWorld,
    startsAt: STARTS_AT,
  });
  return { code, id: saved.id };
}

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

const shippingOf = async (cartId: string) => (await getCheckoutView(storeId(), cartId))!.totals.shipping;

// ───────────── the three destinations ─────────────

describe("free shipping to selected countries and the rest of the world", () => {
  it("applies to a named country and to a rest-of-world one, and only then", async () => {
    const v = await makeVariant("Linen Shirt");
    const overseas = await freeShippingCode(["US"], true);
    const usOnly = await freeShippingCode(["US"], false);

    // 1. a country the store has its own zone for: the code's own list covers it
    const us = await cartShippingTo(v.id, "US", "IL");
    expect(await shippingOf(us)).toBe(500);
    await applyDiscountCode(storeId(), us, overseas.code);
    expect(await shippingOf(us)).toBe(0);

    // 2. a country only the rest-of-world zone covers, with the box ticked
    const jp = await cartShippingTo(v.id, "JP");
    expect(await shippingOf(jp)).toBe(2000);
    await applyDiscountCode(storeId(), jp, overseas.code);
    const jpView = (await getCheckoutView(storeId(), jp))!;
    expect(jpView.totals.shipping).toBe(0);
    expect(jpView.discountCodes).toEqual([{ code: overseas.code, applicable: true, reason: null }]);

    // 3. the same address with the box unticked: the discount stops at the named countries
    const jpUnticked = await cartShippingTo(v.id, "JP");
    expect(await userError(applyDiscountCode(storeId(), jpUnticked, usOnly.code))).toBe("This code isn't valid for your shipping address");
    expect(await shippingOf(jpUnticked)).toBe(2000);
    // ...and the US cart it was written for still ships free
    const usAgain = await cartShippingTo(v.id, "US", "IL");
    await applyDiscountCode(storeId(), usAgain, usOnly.code);
    expect(await shippingOf(usAgain)).toBe(0);
  });

  it("stores the flag, reads it back for the editor, and keeps it off where it would mean nothing", async () => {
    const overseas = await freeShippingCode(["GB"], true);
    expect((await db.discount.findUniqueOrThrow({ where: { id: overseas.id } })).includeRestOfWorld).toBe(true);
    expect((await getDiscountForEdit(storeId(), overseas.id))?.input.includeRestOfWorld).toBe(true);

    // all countries: there is no "rest" to include
    const allCountries = await saveDiscount(storeId(), null, { kind: "FREE_SHIPPING", method: "CODE", code: `ALL${Math.random().toString(36).slice(2, 9).toUpperCase()}`, destinationSelectionType: "ALL", includeRestOfWorld: true, startsAt: STARTS_AT });
    expect(allCountries.includeRestOfWorld).toBe(false);

    // and a discount that is not about shipping at all
    const product = await saveDiscount(storeId(), null, {
      kind: "AMOUNT_OFF_PRODUCTS",
      method: "CODE",
      code: `P${Math.random().toString(36).slice(2, 9).toUpperCase()}`,
      valueType: "PERCENTAGE",
      percentageBps: 1000,
      destinationSelectionType: "COUNTRIES",
      destinationCountryCodes: ["US"],
      includeRestOfWorld: true,
      startsAt: STARTS_AT,
    });
    expect(product.includeRestOfWorld).toBe(false);

    // turning the box off again on an existing discount sticks
    await saveDiscount(storeId(), overseas.id, { kind: "FREE_SHIPPING", method: "CODE", code: overseas.code, destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["GB"], includeRestOfWorld: false, startsAt: STARTS_AT });
    expect((await db.discount.findUniqueOrThrow({ where: { id: overseas.id } })).includeRestOfWorld).toBe(false);
  });
});
