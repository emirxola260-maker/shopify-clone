import { describe, expect, it } from "vitest";
import { evaluateDiscounts, SHIPPING_TARGET, type DiscountDefinition, type EnteredDiscountCode } from "@/lib/commerce/discounts";
import { canonicalJson, priceCart, type PricingInput, type PricingLine, type PricingPickupLocation, type PricingResult } from "@/lib/commerce/pricing";
import type { RoutingLocation, StockLevel } from "@/lib/commerce/routing";
import { resolveDeliveryOptions, type DeliveryConditionInput, type DeliveryMethodDefinitionInput, type DeliveryProfileInput } from "@/lib/commerce/shipping";
import type { TaxAddress, TaxOverrideInput, TaxRateInput } from "@/lib/commerce/tax";

// ───────────────────────── builders ─────────────────────────

const NOW = new Date("2026-06-15T12:00:00.000Z");

const LOC_A: RoutingLocation = { id: "loc-a", isActive: true, fulfillsOnlineOrders: true, fulfillmentPriority: 0, isDefault: true };
const LOC_B: RoutingLocation = { id: "loc-b", isActive: true, fulfillsOnlineOrders: true, fulfillmentPriority: 1, isDefault: false };
/** A retail store: offers local pickup but does not ship online orders. */
const STORE_C: RoutingLocation = { id: "store-c", isActive: true, fulfillsOnlineOrders: false, fulfillmentPriority: 2, isDefault: false };

const US_NY: TaxAddress = { countryCode: "US", provinceCode: "NY" };
const CA_ON: TaxAddress = { countryCode: "CA", provinceCode: "ON" };
const JP: TaxAddress = { countryCode: "JP", provinceCode: null };
const STORE_ADDRESS: TaxAddress = { countryCode: "US", provinceCode: "CA" };

/** US 10%, Canada 5% (country level only). */
const RATES: TaxRateInput[] = [
  { id: "tr-us", countryCode: "US", provinceCode: null, title: "US Tax", ratePpm: 100_000 },
  { id: "tr-ca", countryCode: "CA", provinceCode: null, title: "GST", ratePpm: 50_000 },
];

function method(id: string, name: string, price: number, conditions: DeliveryConditionInput[] = [], position = 0): DeliveryMethodDefinitionInput {
  return { id, name, description: null, active: true, price, position, conditions };
}
const atMost = (criteriaAmount: number): DeliveryConditionInput => ({ field: "TOTAL_PRICE", operator: "LESS_THAN_OR_EQUAL_TO", criteriaAmount });
const atLeast = (criteriaAmount: number): DeliveryConditionInput => ({ field: "TOTAL_PRICE", operator: "GREATER_THAN_OR_EQUAL_TO", criteriaAmount });

/** The general profile: every location, one domestic zone with the given rates. */
function profile(methods: DeliveryMethodDefinitionInput[], countries: string[] = ["US"]): DeliveryProfileInput {
  return {
    id: "prof-general",
    isDefault: true,
    locationGroups: [
      {
        id: "lg-1",
        locationIds: ["loc-a", "loc-b", "store-c"],
        zones: [{ id: "zone-1", name: "Domestic", position: 0, countries: countries.map((countryCode) => ({ countryCode, restOfWorld: false, provinceCodes: [] })), methodDefinitions: methods }],
      },
    ],
  };
}

const FLAT = profile([method("standard", "Standard", 1000)]);
/** Standard up to 49.99, free from 50.00 (both inclusive). */
const TIERED = profile([method("standard", "Standard", 599, [atMost(4999)]), method("free", "Free shipping", 0, [atLeast(5000)], 1)]);

function pline(id: string, unitPrice: number, quantity = 1, extra: Partial<PricingLine> = {}): PricingLine {
  return {
    id,
    variantId: `v-${id}`,
    productId: `p-${id}`,
    collectionIds: [],
    quantity,
    unitPrice,
    taxable: true,
    requiresShipping: true,
    weightGrams: 500,
    isGiftCard: false,
    inventoryItemId: `item-${id}`,
    tracked: false,
    inventoryPolicy: "DENY",
    deliveryProfileId: null,
    purchasable: true,
    ...extra,
  };
}

function pickup(id: string, name: string, address: PricingPickupLocation["address"], extra: Partial<PricingPickupLocation> = {}): PricingPickupLocation {
  return { id, name, isActive: true, localPickupEnabled: true, pickupTime: "Usually ready in 2 hours", instructions: null, address, ...extra };
}

function makeInput(overrides: Partial<PricingInput> = {}): PricingInput {
  return {
    taxesIncluded: false,
    taxShipping: false,
    taxExempt: false,
    now: NOW,
    customerId: null,
    email: "buyer@example.com",
    usedDiscountIds: [],
    lines: [pline("l1", 3000), pline("l2", 2000, 2)],
    codes: [],
    automatic: [],
    deliveryMode: "SHIP",
    shippingAddress: US_NY,
    billingAddress: null,
    storeAddress: STORE_ADDRESS,
    selectedDeliveryHandle: null,
    locations: [LOC_A, LOC_B],
    stock: [],
    profiles: [FLAT],
    pickupLocations: [],
    taxRates: RATES,
    taxOverrides: [],
    ...overrides,
  };
}

/** Discount with Prisma-like defaults: a 10% PRODUCT code on everything that combines with nothing. */
function disc(overrides: Partial<DiscountDefinition> & { id: string }): DiscountDefinition {
  return {
    title: overrides.id,
    method: "CODE",
    type: "BASIC",
    discountClass: "PRODUCT",
    startsAt: new Date("2026-01-01T00:00:00.000Z"),
    endsAt: null,
    usageLimit: null,
    usageCount: 0,
    appliesOncePerCustomer: false,
    usesPerOrderLimit: null,
    combinesWithOrderDiscounts: false,
    combinesWithProductDiscounts: false,
    combinesWithShippingDiscounts: false,
    customerSelectionType: "ALL",
    minimumRequirementType: "NONE",
    minimumSubtotal: null,
    minimumQuantity: null,
    customerGetsItemsType: "ALL",
    valueType: "PERCENTAGE",
    percentageBps: 1000,
    amount: null,
    appliesOnEachItem: false,
    customerGetsQuantity: null,
    customerBuysItemsType: null,
    customerBuysValueType: null,
    customerBuysQuantity: null,
    customerBuysAmount: null,
    maximumShippingPrice: null,
    destinationSelectionType: "ALL",
    destinationCountryCodes: [],
    includeRestOfWorld: false,
    items: [],
    customerIds: [],
    ...overrides,
  };
}

const COMBINES_ALL = { combinesWithOrderDiscounts: true, combinesWithProductDiscounts: true, combinesWithShippingDiscounts: true };

const productPct = (id: string, bps: number, extra: Partial<DiscountDefinition> = {}) => disc({ id, percentageBps: bps, ...COMBINES_ALL, ...extra });
const orderFixed = (id: string, amount: number, extra: Partial<DiscountDefinition> = {}) =>
  disc({ id, discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount, ...COMBINES_ALL, ...extra });
const freeShipping = (id: string, extra: Partial<DiscountDefinition> = {}) =>
  disc({ id, type: "FREE_SHIPPING", discountClass: "SHIPPING", valueType: null, percentageBps: null, ...COMBINES_ALL, ...extra });
const automatic = (d: DiscountDefinition): DiscountDefinition => ({ ...d, method: "AUTOMATIC" });
const code = (c: string, discount: DiscountDefinition | null): EnteredDiscountCode => ({ code: c, discount });

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** Money identities every priced cart must satisfy. */
function expectConsistentTotals(input: PricingInput, r: PricingResult) {
  const discounted = sum(r.lines.map((l) => l.discountedTotal));
  const orderAllocated = sum(r.lines.map((l) => l.orderDiscountAllocated));
  for (const l of r.lines) {
    expect(l.originalTotal).toBe(l.unitPrice * l.quantity);
    expect(l.discountedTotal).toBe(l.originalTotal - l.productDiscount);
  }
  expect(r.totals.subtotalBeforeDiscounts).toBe(sum(r.lines.map((l) => l.originalTotal)));
  expect(r.totals.productDiscount).toBe(sum(r.lines.map((l) => l.productDiscount)));
  expect(r.totals.orderDiscount).toBe(orderAllocated);
  expect(r.totals.subtotal).toBe(discounted - orderAllocated);
  expect(r.totals.totalTax).toBe(sum(r.tax.taxLines.map((t) => t.price)));
  expect(r.tax.totalTax).toBe(r.totals.totalTax);
  expect(r.totals.taxAddedToTotal).toBe(input.taxesIncluded ? 0 : r.totals.totalTax);
  expect(r.totals.total).toBe(discounted - orderAllocated + (r.totals.shipping ?? 0) + r.totals.taxAddedToTotal);
  const selected = r.delivery.selected;
  expect(r.totals.shippingBeforeDiscount).toBe(selected ? selected.price : null);
  expect(r.totals.shipping).toBe(selected ? selected.price - r.totals.shippingDiscount : null);
  expect(r.totals.shippingDiscount).toBeGreaterThanOrEqual(0);
  if (selected) expect(r.totals.shippingDiscount).toBeLessThanOrEqual(selected.price);
  // the shipping discount reported in totals is exactly what the SHIPPING allocations record
  const shippingAllocated = sum(r.discounts.allocations.filter((a) => a.target === SHIPPING_TARGET).map((a) => a.amount));
  expect(r.totals.shippingDiscount).toBe(shippingAllocated);
  if (selected) expect(r.delivery.options.map((o) => o.handle)).toContain(selected.handle);
}

const price = (input: PricingInput) => {
  const r = priceCart(input);
  expectConsistentTotals(input, r);
  return r;
};

function lineOf(r: PricingResult, id: string) {
  const l = r.lines.find((x) => x.id === id);
  if (!l) throw new Error(`no line ${id}`);
  return l;
}

// ───────────────────────── 1–3: discounts, shipping and tax together ─────────────────────────

describe("priceCart — product + order + free shipping + tax", () => {
  const codes = [code("PCT10", productPct("d-pct10", 1000)), code("ORDER5", orderFixed("d-order5", 500)), code("FREESHIP", freeShipping("d-free"))];

  it("exclusive tax: line totals, order allocations, free shipping and tax add up", () => {
    const input = makeInput({ codes });
    const r = price(input);

    // 10% off: 3000 → 2700, 4000 → 3600; 5.00 order discount split 2700:3600 → 214 / 286 (largest remainder)
    expect(lineOf(r, "l1")).toMatchObject({ originalTotal: 3000, productDiscount: 300, discountedTotal: 2700, orderDiscountAllocated: 214, available: true });
    expect(lineOf(r, "l2")).toMatchObject({ originalTotal: 4000, productDiscount: 400, discountedTotal: 3600, orderDiscountAllocated: 286, available: true });
    expect(r.delivery.selected?.handle).toBe("standard");
    // 10% on the net line totals: 2486 → 248.6 → 249, 3314 → 331.4 → 331
    expect(r.tax.taxLines).toEqual([
      { lineId: "l1", title: "US Tax", ratePpm: 100_000, price: 249, taxRateId: "tr-us" },
      { lineId: "l2", title: "US Tax", ratePpm: 100_000, price: 331, taxRateId: "tr-us" },
    ]);
    expect(r.totals).toEqual({
      subtotalBeforeDiscounts: 7000,
      productDiscount: 700,
      orderDiscount: 500,
      subtotal: 5800,
      shippingBeforeDiscount: 1000,
      shippingDiscount: 1000,
      shipping: 0,
      totalTax: 580,
      taxAddedToTotal: 580,
      total: 6380,
      totalWeightGrams: 1500,
      itemCount: 3,
      requiresShipping: true,
    });
    expect(r.discounts.rejected).toEqual([]);
    expect(r.discounts.applications.map((a) => [a.code, a.discountClass, a.totalAllocated])).toEqual([
      ["PCT10", "PRODUCT", 700],
      ["ORDER5", "ORDER", 500],
      ["FREESHIP", "SHIPPING", 1000],
    ]);
    expect(r.problems).toEqual([]);
  });

  it("tax-inclusive prices: tax is extracted from the same net amounts and adds nothing", () => {
    const input = makeInput({ codes, taxesIncluded: true });
    const r = price(input);
    // 2486 × 0.1 / 1.1 = 226; 3314 × 0.1 / 1.1 = 301.27 → 301
    expect(r.tax.taxLines.map((t) => t.price)).toEqual([226, 301]);
    expect(r.totals).toMatchObject({ subtotal: 5800, shipping: 0, totalTax: 527, taxAddedToTotal: 0, total: 5800 });
  });

  it("taxShipping on adds a shipping tax line on the discounted shipping price; off adds none", () => {
    const paidShipping = [codes[0], codes[1]];
    const on = price(makeInput({ codes: paidShipping, taxShipping: true }));
    expect(on.tax.taxLines.filter((t) => t.lineId === null)).toEqual([{ lineId: null, title: "US Tax", ratePpm: 100_000, price: 100, taxRateId: "tr-us" }]);
    expect(on.totals).toMatchObject({ subtotal: 5800, shipping: 1000, totalTax: 680, total: 7480 });

    const off = price(makeInput({ codes: paidShipping, taxShipping: false }));
    expect(off.tax.taxLines.filter((t) => t.lineId === null)).toEqual([]);
    expect(off.totals).toMatchObject({ shipping: 1000, totalTax: 580, total: 7380 });

    const inclusive = price(makeInput({ codes: paidShipping, taxShipping: true, taxesIncluded: true }));
    // 1000 × 0.1 / 1.1 = 90.9 → 91 on top of the 527 line tax, all inside the prices
    expect(inclusive.totals).toMatchObject({ shipping: 1000, totalTax: 618, taxAddedToTotal: 0, total: 6800 });
  });

  it("taxShipping with free shipping taxes nothing (the discounted shipping price is 0)", () => {
    const r = price(makeInput({ codes, taxShipping: true }));
    expect(r.tax.taxLines.some((t) => t.lineId === null)).toBe(false);
    expect(r.totals.total).toBe(6380);
  });

  it("a shipping tax override applies to shipping only", () => {
    const overrides: TaxOverrideInput[] = [{ collectionId: null, isShipping: true, countryCode: "US", provinceCode: null, ratePpm: 50_000 }];
    const r = price(makeInput({ codes: [codes[0]], taxShipping: true, taxOverrides: overrides }));
    expect(r.tax.taxLines.find((t) => t.lineId === null)).toEqual({ lineId: null, title: "US Tax", ratePpm: 50_000, price: 50, taxRateId: null });
    expect(r.tax.taxLines.find((t) => t.lineId === "l1")?.ratePpm).toBe(100_000);
  });

  it("tax-exempt customers pay no tax", () => {
    const r = price(makeInput({ codes, taxExempt: true, taxShipping: true }));
    expect(r.tax.taxLines).toEqual([]);
    expect(r.totals).toMatchObject({ totalTax: 0, total: 5800 });
  });

  it("gift cards are never discounted or taxed but count in the subtotal", () => {
    const r = price(makeInput({ codes, lines: [pline("l1", 3000), pline("gc", 5000, 1, { isGiftCard: true, requiresShipping: false })] }));
    expect(lineOf(r, "gc")).toMatchObject({ productDiscount: 0, orderDiscountAllocated: 0, discountedTotal: 5000 });
    expect(r.tax.taxLines.map((t) => t.lineId)).toEqual(["l1"]);
    // 3000 − 10% = 2700, the whole 5.00 order discount lands on it: 2200 taxed at 10%
    expect(r.totals).toMatchObject({ subtotal: 7200, shipping: 0, totalTax: 220, total: 7420 });
  });

  it("non-taxable lines carry no tax but still count in the totals", () => {
    const r = price(makeInput({ lines: [pline("l1", 3000), pline("l2", 2000, 2, { taxable: false })] }));
    expect(r.tax.taxLines.map((t) => t.lineId)).toEqual(["l1"]);
    expect(r.totals).toMatchObject({ subtotal: 7000, shipping: 1000, totalTax: 300, total: 8300 });
  });
});

// ───────────────────────── 4: free shipping caps ─────────────────────────

describe("priceCart — free shipping with maximumShippingPrice", () => {
  it("gives nothing when the selected rate is above the cap (the code stays accepted at 0)", () => {
    const r = price(makeInput({ codes: [code("FREESHIP", freeShipping("d-free", { maximumShippingPrice: 800 }))] }));
    expect(r.totals).toMatchObject({ shippingBeforeDiscount: 1000, shippingDiscount: 0, shipping: 1000 });
    expect(r.discounts.rejected).toEqual([]);
    expect(r.discounts.applications).toEqual([expect.objectContaining({ code: "FREESHIP", discountClass: "SHIPPING", totalAllocated: 0 })]);
  });

  it("covers a rate exactly at the cap (inclusive)", () => {
    const r = price(makeInput({ codes: [code("FREESHIP", freeShipping("d-free", { maximumShippingPrice: 1000 }))] }));
    expect(r.totals).toMatchObject({ shippingDiscount: 1000, shipping: 0 });
  });

  it("follows the selected option: covers the cheap rate, not the expensive one", () => {
    const profiles = [profile([method("standard", "Standard", 600), method("express", "Express", 1500, [], 1)])];
    const codes = [code("FREESHIP", freeShipping("d-free", { maximumShippingPrice: 1000 }))];
    expect(price(makeInput({ profiles, codes, selectedDeliveryHandle: "standard" })).totals).toMatchObject({ shippingBeforeDiscount: 600, shippingDiscount: 600, shipping: 0 });
    expect(price(makeInput({ profiles, codes, selectedDeliveryHandle: "express" })).totals).toMatchObject({ shippingBeforeDiscount: 1500, shippingDiscount: 0, shipping: 1500 });
  });
});

// ───────────────────────── 5–6: price-conditioned rates and selection ─────────────────────────

describe("priceCart — price-conditioned rates use the discounted subtotal", () => {
  const cart = [pline("l1", 5000)];

  it("a 50.00 cart gets the free rate", () => {
    const r = price(makeInput({ lines: cart, profiles: [TIERED] }));
    expect(r.delivery.options.map((o) => o.handle)).toEqual(["free"]);
    expect(r.delivery.selected?.handle).toBe("free");
    expect(r.totals).toMatchObject({ shipping: 0, total: 5500 });
  });

  it("a product discount that drops the cart below 50.00 switches to Standard and revalidates the stored 'free' selection", () => {
    const r = price(makeInput({ lines: cart, profiles: [TIERED], codes: [code("PCT10", productPct("d-pct10", 1000))], selectedDeliveryHandle: "free" }));
    expect(r.totals.subtotal).toBe(4500);
    expect(r.delivery.options.map((o) => o.handle)).toEqual(["standard"]);
    expect(r.delivery.selected?.handle).toBe("standard");
    expect(r.totals).toMatchObject({ shippingBeforeDiscount: 599, shipping: 599, total: 4500 + 599 + 450 });
    expect(r.problems).toEqual([]);
  });

  it("an order discount counts too: 1 cent off a 50.00 cart puts it at 49.99 (Standard, inclusive boundary)", () => {
    const r = price(makeInput({ lines: cart, profiles: [TIERED], codes: [code("ONECENT", orderFixed("d-1c", 1))] }));
    expect(r.totals.subtotal).toBe(4999);
    expect(r.delivery.selected?.handle).toBe("standard");
  });

  it("only shippable lines count toward the rate subtotal (a digital line does not lift the cart over 50.00)", () => {
    const r = price(makeInput({ lines: [pline("l1", 4500), pline("ebook", 1000, 1, { requiresShipping: false })], profiles: [TIERED] }));
    expect(r.delivery.selected?.handle).toBe("standard");
  });

  it("a discount that keeps the cart above 50.00 keeps the free rate", () => {
    const r = price(makeInput({ lines: [pline("l1", 6000)], profiles: [TIERED], codes: [code("PCT10", productPct("d-pct10", 1000))], selectedDeliveryHandle: "free" }));
    expect(r.totals.subtotal).toBe(5400);
    expect(r.delivery.selected?.handle).toBe("free");
  });
});

describe("priceCart — delivery selection", () => {
  const profiles = [profile([method("standard", "Standard", 1000), method("express", "Express", 2500, [], 1)])];

  it("preselects the cheapest option when nothing is chosen", () => {
    expect(price(makeInput({ profiles })).delivery.selected?.handle).toBe("standard");
  });

  it("keeps a valid earlier choice even when it is not the cheapest", () => {
    const r = price(makeInput({ profiles, selectedDeliveryHandle: "express" }));
    expect(r.delivery.selected?.handle).toBe("express");
    expect(r.totals.shipping).toBe(2500);
  });

  it("a stale handle falls back to the cheapest option", () => {
    expect(price(makeInput({ profiles, selectedDeliveryHandle: "overnight-deleted" })).delivery.selected?.handle).toBe("standard");
  });

  it("a pickup handle is not honoured in ship mode", () => {
    const r = price(makeInput({ profiles, selectedDeliveryHandle: "pickup:loc-a", pickupLocations: [pickup("loc-a", "Warehouse", US_NY)] }));
    expect(r.delivery.selected?.handle).toBe("standard");
    expect(r.delivery.options.every((o) => o.type === "SHIPPING")).toBe(true);
    expect(r.delivery.pickupAvailable).toBe(true);
  });
});

// ───────────────────────── 7: pickup ─────────────────────────

describe("priceCart — pickup mode", () => {
  const tracked = [pline("l1", 3000, 2, { tracked: true })];
  const stock: StockLevel[] = [
    { inventoryItemId: "item-l1", locationId: "loc-a", available: 5 },
    { inventoryItemId: "item-l1", locationId: "loc-b", available: 5 },
    { inventoryItemId: "item-l1", locationId: "loc-x", available: 5 },
    { inventoryItemId: "item-l1", locationId: "loc-y", available: 5 },
    { inventoryItemId: "item-l1", locationId: "loc-z", available: 1 },
  ];
  const pickups = [
    pickup("loc-a", "Warehouse", US_NY, { localPickupEnabled: false }),
    pickup("loc-b", "Downtown store", { countryCode: "CA", provinceCode: "ON", city: "Toronto" }),
    pickup("loc-x", "Closed store", US_NY, { isActive: false }),
    pickup("loc-z", "Tiny kiosk", US_NY),
  ];

  it("offers only active, pickup-enabled locations that can supply everything", () => {
    const r = price(makeInput({ lines: tracked, stock, pickupLocations: pickups, deliveryMode: "PICKUP" }));
    expect(r.delivery.options.map((o) => o.handle)).toEqual(["pickup:loc-b"]);
    expect(r.delivery.selected).toMatchObject({ handle: "pickup:loc-b", type: "PICK_UP", price: 0, pickupLocationId: "loc-b" });
    expect(r.delivery.pickupAvailable).toBe(true);
    expect(r.totals).toMatchObject({ shippingBeforeDiscount: 0, shipping: 0, shippingDiscount: 0 });
    expect(r.problems).toEqual([]);
  });

  it("taxes at the pickup location's address, not the shipping address", () => {
    const r = price(makeInput({ lines: tracked, stock, pickupLocations: pickups, deliveryMode: "PICKUP", shippingAddress: US_NY, taxShipping: true }));
    // Canada 5% on 6000, no shipping tax line for a pickup
    expect(r.tax.taxLines).toEqual([{ lineId: "l1", title: "GST", ratePpm: 50_000, price: 300, taxRateId: "tr-ca" }]);
    expect(r.totals.total).toBe(6300);
  });

  it("falls back to the store address when the pickup location has none", () => {
    const r = price(makeInput({ lines: tracked, stock, deliveryMode: "PICKUP", shippingAddress: CA_ON, pickupLocations: [pickup("loc-b", "Downtown store", null)] }));
    expect(r.tax.taxLines.map((t) => t.taxRateId)).toEqual(["tr-us"]);
  });

  it("routes the lines to the pickup location (not the higher-priority warehouse) for reservations", () => {
    const r = price(makeInput({ lines: [...tracked, pline("ebook", 900, 1, { requiresShipping: false, tracked: true })], stock: [...stock, { inventoryItemId: "item-ebook", locationId: "loc-a", available: 9 }], pickupLocations: pickups, deliveryMode: "PICKUP" }));
    expect(r.routing.map((g) => [g.locationId, g.deliveryType, g.lines.map((l) => l.id)])).toEqual([
      ["loc-b", "PICK_UP", ["l1"]],
      ["loc-a", "NONE", ["ebook"]],
    ]);
    // ship mode would have used the warehouse
    const ship = price(makeInput({ lines: tracked, stock, pickupLocations: pickups }));
    expect(ship.routing.map((g) => [g.locationId, g.deliveryType])).toEqual([["loc-a", "SHIPPING"]]);
  });

  it("NO_PICKUP_LOCATION when no location can hand over the whole order", () => {
    const r = price(makeInput({ lines: [pline("l1", 3000, 9, { tracked: true })], stock, pickupLocations: pickups, deliveryMode: "PICKUP" }));
    expect(r.delivery.options).toEqual([]);
    expect(r.delivery.selected).toBeNull();
    expect(r.delivery.pickupAvailable).toBe(false);
    expect(r.problems).toContainEqual({ code: "NO_PICKUP_LOCATION" });
    expect(r.problems).not.toContainEqual({ code: "NO_DELIVERY_SELECTED" });
  });

  it("stock held only at a pickup-only store (not fulfilling online orders) is not reported out of stock for a pickup there", () => {
    const r = price(
      makeInput({
        lines: [pline("l1", 3000, 2, { tracked: true, inventoryPolicy: "DENY" })],
        locations: [LOC_A, STORE_C],
        stock: [
          { inventoryItemId: "item-l1", locationId: "loc-a", available: 0 },
          { inventoryItemId: "item-l1", locationId: "store-c", available: 3 },
        ],
        pickupLocations: [pickup("store-c", "Retail store", US_NY)],
        deliveryMode: "PICKUP",
      }),
    );
    expect(r.delivery.selected?.handle).toBe("pickup:store-c");
    expect(r.routing).toEqual([expect.objectContaining({ locationId: "store-c", deliveryType: "PICK_UP", insufficientStock: false })]);
    expect(lineOf(r, "l1").available).toBe(true);
    expect(r.problems).toEqual([]);
  });

  it("ship mode still reports that same line out of stock (no online location has it)", () => {
    const r = price(
      makeInput({
        lines: [pline("l1", 3000, 2, { tracked: true, inventoryPolicy: "DENY" })],
        locations: [LOC_A, STORE_C],
        stock: [{ inventoryItemId: "item-l1", locationId: "store-c", available: 3 }],
        pickupLocations: [pickup("store-c", "Retail store", US_NY)],
      }),
    );
    expect(r.problems).toContainEqual({ code: "OUT_OF_STOCK", lineId: "l1" });
    expect(lineOf(r, "l1").available).toBe(false);
  });
});

// ───────────────────────── 8: availability ─────────────────────────

describe("priceCart — availability problems", () => {
  const lines = [
    pline("deny", 1000, 3, { tracked: true, inventoryPolicy: "DENY" }),
    pline("cont", 1000, 5, { tracked: true, inventoryPolicy: "CONTINUE" }),
    pline("gone", 1000, 1, { purchasable: false, tracked: true }),
    pline("free", 1000, 4, { tracked: false, inventoryPolicy: "DENY" }),
  ];
  const stock: StockLevel[] = [
    { inventoryItemId: "item-deny", locationId: "loc-a", available: 2 },
    { inventoryItemId: "item-cont", locationId: "loc-a", available: 0 },
  ];

  it("DENY over stock → OUT_OF_STOCK, CONTINUE → fine, unpurchasable → UNAVAILABLE (only), untracked → fine", () => {
    const r = price(makeInput({ lines, stock }));
    expect(r.problems).toEqual([
      { code: "OUT_OF_STOCK", lineId: "deny" },
      { code: "UNAVAILABLE", lineId: "gone" },
    ]);
    expect(r.lines.map((l) => [l.id, l.available])).toEqual([
      ["deny", false],
      ["cont", true],
      ["gone", false],
      ["free", true],
    ]);
    // lines stay priced so the buyer sees the whole cart
    expect(r.totals.subtotal).toBe(13_000);
  });

  it("DENY within stock is fine", () => {
    const r = price(makeInput({ lines: [pline("deny", 1000, 2, { tracked: true })], stock }));
    expect(r.problems).toEqual([]);
    expect(lineOf(r, "deny").available).toBe(true);
  });

  // Appendix D sells a DENY variant while requested <= Σ available over the online locations. Routing now splits such
  // a line, so 3 + 3 units cover a line of 5: the cart is sellable and each location is asked for what it holds and
  // no more (reserving all 5 at one location would drive its available to −2 and oversell it).
  it("a DENY line only several locations can cover together is sellable without overselling any of them", () => {
    const r = priceCart(
      makeInput({
        lines: [pline("l1", 1000, 5, { tracked: true, inventoryPolicy: "DENY" })],
        stock: [
          { inventoryItemId: "item-l1", locationId: "loc-a", available: 3 },
          { inventoryItemId: "item-l1", locationId: "loc-b", available: 3 },
        ],
      }),
    );
    expect(r.problems).toEqual([]);
    const reserved = new Map<string, number>();
    for (const g of r.routing) for (const l of g.lines) reserved.set(g.locationId, (reserved.get(g.locationId) ?? 0) + l.quantity);
    expect(Math.max(...reserved.values())).toBeLessThanOrEqual(3);
    expect([...reserved]).toEqual([
      ["loc-a", 3],
      ["loc-b", 2],
    ]);
    expect(lineOf(r, "l1").available).toBe(true);
    // the line is priced once, whole: splitting is a fulfillment decision, not a pricing one
    expect(r.lines.map((l) => [l.id, l.quantity, l.discountedTotal])).toEqual([["l1", 5, 5000]]);
  });

  it("keeps a split line whole rather than making the whole cart unshippable, when the profile does not ship from the second location", () => {
    // An ordinary setup: the general profile's location group lists loc-a only (createProfile takes the
    // locations a profile ships from, and updateCustomProfile can shorten the list — the general
    // profile's included). Splitting l1 onto loc-b would leave that (profile, location) pair with no
    // rate at all, so resolveDeliveryOptions would call the cart unshippable and l2 — which loc-a covers
    // perfectly — would lose its rate too. The honest answer is the pre-split one: l1 is out of stock.
    const shipsFromAOnly: DeliveryProfileInput = {
      id: "prof-general",
      isDefault: true,
      locationGroups: [
        {
          id: "lg-a",
          locationIds: ["loc-a"],
          zones: [{ id: "zone-1", name: "Domestic", position: 0, countries: [{ countryCode: "US", restOfWorld: false, provinceCodes: [] }], methodDefinitions: [method("standard", "Standard", 1000)] }],
        },
      ],
    };
    const input = makeInput({
      lines: [pline("l1", 1000, 5, { tracked: true, inventoryPolicy: "DENY" }), pline("l2", 2000, 1)],
      stock: [
        { inventoryItemId: "item-l1", locationId: "loc-a", available: 3 },
        { inventoryItemId: "item-l1", locationId: "loc-b", available: 3 },
      ],
      profiles: [shipsFromAOnly],
    });
    const r = price(input);
    expect(r.delivery.unshippable).toBe(false);
    expect(r.delivery.options.map((o) => [o.handle, o.price])).toEqual([["standard", 1000]]);
    expect(r.routing.map((g) => [g.locationId, g.lines.map((l) => [l.id, l.quantity, l.insufficientStock])])).toEqual([
      [
        "loc-a",
        [
          ["l1", 5, true],
          ["l2", 1, false],
        ],
      ],
    ]);
    expect(r.problems).toEqual([{ code: "OUT_OF_STOCK", lineId: "l1" }]);
    expect(lineOf(r, "l1").available).toBe(false);
    expect(lineOf(r, "l2").available).toBe(true);

    // and the split still happens when the profile does ship from both
    const both = price({ ...input, profiles: [profile([method("standard", "Standard", 1000)])] });
    expect(both.problems).toEqual([]);
    expect(both.routing.map((g) => g.locationId)).toEqual(["loc-a", "loc-b"]);
  });

  it("prorates a split line's discounted total over its parts, so a price-based rate sees the cart once", () => {
    // TIERED: Standard 5.99 up to 49.99, free from 50.00. A 30.00 line split 3 + 2 must still read as
    // 30.00 — counting the line's whole total once per part would read 60.00 and give away free shipping.
    const lines = [pline("l1", 600, 5, { tracked: true, inventoryPolicy: "DENY" })];
    const r = price(
      makeInput({
        lines,
        stock: [
          { inventoryItemId: "item-l1", locationId: "loc-a", available: 3 },
          { inventoryItemId: "item-l1", locationId: "loc-b", available: 3 },
        ],
        profiles: [TIERED],
      }),
    );
    expect(r.routing.map((g) => [g.locationId, g.lines.map((l) => l.quantity)])).toEqual([
      ["loc-a", [3]],
      ["loc-b", [2]],
    ]);
    // two parcels, so the Standard rate is charged for each; the free tier is still out of reach
    expect(r.delivery.options.map((o) => [o.handle, o.price])).toEqual([["standard+standard", 1198]]);
    // the same cart from one location ships once, at the same tier
    const whole = price(makeInput({ lines, stock: [{ inventoryItemId: "item-l1", locationId: "loc-a", available: 9 }], profiles: [TIERED] }));
    expect(whole.delivery.options.map((o) => [o.handle, o.price])).toEqual([["standard", 599]]);
  });

  it("an empty cart reports EMPTY and prices to zero", () => {
    const r = price(makeInput({ lines: [] }));
    expect(r.problems).toEqual([{ code: "EMPTY" }]);
    expect(r.totals).toMatchObject({ subtotal: 0, total: 0, itemCount: 0, requiresShipping: false });
    expect(r.routing).toEqual([]);
  });
});

// ───────────────────────── 9–10: nothing ships, addresses ─────────────────────────

describe("priceCart — nothing to ship", () => {
  const digital = [pline("ebook", 1500, 1, { requiresShipping: false }), pline("course", 2500, 1, { requiresShipping: false })];

  it("auto-selects the NONE option, charges no shipping and needs no address", () => {
    const r = price(makeInput({ lines: digital, shippingAddress: null, selectedDeliveryHandle: "standard" }));
    expect(r.delivery.options).toEqual([expect.objectContaining({ handle: "none", type: "NONE", price: 0 })]);
    expect(r.delivery.selected?.handle).toBe("none");
    expect(r.delivery.needsAddress).toBe(false);
    expect(r.totals).toMatchObject({ requiresShipping: false, shippingBeforeDiscount: 0, shippingDiscount: 0, shipping: 0 });
    expect(r.problems).toEqual([]);
    // no shipping address: the store address decides the tax
    expect(r.totals.totalTax).toBe(400);
    expect(r.routing.map((g) => g.deliveryType)).toEqual(["NONE"]);
  });

  it("pickup mode with nothing to ship also selects NONE (no NO_PICKUP_LOCATION)", () => {
    const r = price(makeInput({ lines: digital, deliveryMode: "PICKUP" }));
    expect(r.delivery.selected?.handle).toBe("none");
    expect(r.problems).toEqual([]);
  });

  it("a free-shipping code on a digital cart is accepted but worth nothing", () => {
    const r = price(makeInput({ lines: digital, codes: [code("FREESHIP", freeShipping("d-free"))] }));
    expect(r.discounts.rejected).toEqual([]);
    expect(r.totals.shippingDiscount).toBe(0);
  });
});

describe("priceCart — addresses", () => {
  it("ship mode without an address → NEEDS_ADDRESS and no selection; tax is estimated at the store address", () => {
    const r = price(makeInput({ shippingAddress: null, pickupLocations: [pickup("loc-a", "Warehouse", US_NY)] }));
    expect(r.delivery.needsAddress).toBe(true);
    expect(r.delivery.selected).toBeNull();
    expect(r.delivery.options).toEqual([]);
    expect(r.problems).toEqual([{ code: "NEEDS_ADDRESS" }]);
    expect(r.totals).toMatchObject({ shippingBeforeDiscount: null, shipping: null, subtotal: 7000, totalTax: 700, total: 7700 });
  });

  it("an unmatched country → UNSHIPPABLE and no selection", () => {
    const r = price(makeInput({ shippingAddress: JP }));
    expect(r.delivery.unshippable).toBe(true);
    expect(r.delivery.selected).toBeNull();
    expect(r.problems).toEqual([{ code: "UNSHIPPABLE" }]);
  });

  it("billing address is used for tax when there is no shipping address", () => {
    const r = price(makeInput({ shippingAddress: null, billingAddress: CA_ON }));
    expect(r.tax.taxLines.every((t) => t.taxRateId === "tr-ca")).toBe(true);
  });
});

// ───────────────────────── 11: canonicalJson ─────────────────────────

describe("canonicalJson", () => {
  it("is independent of key order at every level", () => {
    const a = { b: 1, a: { d: [{ y: 2, x: 1 }], c: "s" } };
    const b = { a: { c: "s", d: [{ x: 1, y: 2 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(canonicalJson(a)).toBe('{"a":{"c":"s","d":[{"x":1,"y":2}]},"b":1}');
  });

  it("drops undefined properties but keeps null, and keeps array order", () => {
    expect(canonicalJson({ a: undefined, b: null, c: [3, 1, 2] })).toBe('{"b":null,"c":[3,1,2]}');
    expect(canonicalJson({ a: 1 })).toBe(canonicalJson({ a: 1, b: undefined }));
  });

  it("serialises dates as ISO strings", () => {
    expect(canonicalJson({ at: new Date("2026-06-15T12:00:00.000Z") })).toBe('{"at":"2026-06-15T12:00:00.000Z"}');
  });

  it("honours toJSON like JSON.stringify does (e.g. a Decimal-like money value)", () => {
    class DecimalLike {
      constructor(
        readonly s: number,
        readonly e: number,
        readonly d: number[],
      ) {}
      toJSON() {
        return "12.50";
      }
    }
    const value = { amount: new DecimalLike(1, 1, [12, 5000000]), z: 1 };
    expect(canonicalJson(value)).toBe(JSON.stringify({ amount: "12.50", z: 1 }));
  });

  it("matches JSON.stringify for plain data apart from key order", () => {
    const value = { z: [1, "two", true, null, { k: -0 }], a: 1.5 };
    expect(JSON.parse(canonicalJson(value))).toEqual(JSON.parse(JSON.stringify(value)));
  });
});

// ───────────────────────── 12: determinism and purity ─────────────────────────

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !(value instanceof Date)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe("priceCart — determinism", () => {
  const rich = () =>
    makeInput({
      lines: [pline("l1", 3000, 2, { tracked: true, collectionIds: ["c1"] }), pline("l2", 1999, 3), pline("ebook", 1000, 1, { requiresShipping: false })],
      codes: [code("PCT10", productPct("d-pct10", 1000)), code("FREESHIP", freeShipping("d-free", { maximumShippingPrice: 2000 }))],
      automatic: [automatic(orderFixed("a-order", 300)), automatic(productPct("a-prod", 500, { customerGetsItemsType: "COLLECTIONS", items: [{ role: "CUSTOMER_GETS", collectionId: "c1" }] }))],
      stock: [
        { inventoryItemId: "item-l1", locationId: "loc-a", available: 1 },
        { inventoryItemId: "item-l1", locationId: "loc-b", available: 4 },
      ],
      profiles: [profile([method("standard", "Standard", 1000), method("express", "Express", 2500, [], 1)])],
      pickupLocations: [pickup("loc-b", "Downtown", US_NY), pickup("loc-a", "Warehouse", US_NY)],
      taxShipping: true,
    });

  it("same input → byte-identical result", () => {
    expect(canonicalJson(priceCart(rich()))).toBe(canonicalJson(priceCart(rich())));
  });

  it("does not depend on the order of automatic discounts, locations, stock rows, pickup locations or profiles", () => {
    const base = rich();
    const shuffled: PricingInput = {
      ...base,
      automatic: [...base.automatic].reverse(),
      locations: [...base.locations].reverse(),
      stock: [...base.stock].reverse(),
      pickupLocations: [...base.pickupLocations].reverse(),
      profiles: [...base.profiles].reverse(),
    };
    expect(canonicalJson(priceCart(shuffled))).toBe(canonicalJson(priceCart(base)));
  });

  it("never mutates its input (works on a deeply frozen input)", () => {
    const input = rich();
    const before = canonicalJson(input);
    const r = priceCart(deepFreeze(input));
    expect(canonicalJson(input)).toBe(before);
    expectConsistentTotals(input, r);
  });

  it("the result is plain JSON data", () => {
    const r = priceCart(rich());
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

// ───────────────────────── 13: the shipping pass never re-decides product/order discounts ─────────────────────────

describe("priceCart — pass 2 (shipping discounts) is stable", () => {
  it("an automatic free-shipping discount that conflicts with an automatic product discount does not knock it out", () => {
    const a = automatic(productPct("a-10", 1000, { combinesWithShippingDiscounts: false }));
    const s = automatic(freeShipping("a-ship", { combinesWithProductDiscounts: false }));
    const lines = [pline("l1", 5000)];
    const withShipping = price(makeInput({ lines, automatic: [a, s] }));
    const without = price(makeInput({ lines, automatic: [a] }));
    expect(withShipping.lines).toEqual(without.lines);
    expect(withShipping.totals).toMatchObject({ productDiscount: 500, shippingDiscount: 0, shipping: 1000, total: without.totals.total });
    expect(withShipping.discounts.applications.map((x) => x.discountId)).toEqual(["a-10"]);
  });

  it("the same holds for an automatic ORDER discount", () => {
    const o = automatic(orderFixed("a-order", 700, { combinesWithShippingDiscounts: false }));
    const s = automatic(freeShipping("a-ship", { combinesWithOrderDiscounts: false }));
    const r = price(makeInput({ automatic: [o, s] }));
    expect(r.totals).toMatchObject({ orderDiscount: 700, shippingDiscount: 0, shipping: 1000 });
  });

  it("an automatic free-shipping discount that combines is applied on top without changing line results", () => {
    const a = automatic(productPct("a-10", 1000));
    const s = automatic(freeShipping("a-ship"));
    const withShipping = price(makeInput({ automatic: [a, s] }));
    const without = price(makeInput({ automatic: [a] }));
    expect(withShipping.lines).toEqual(without.lines);
    expect(withShipping.totals).toMatchObject({ shippingDiscount: 1000, shipping: 0, total: without.totals.total - 1000 });
  });

  it("an automatic ORDER discount that ends up worth nothing does not block free shipping", () => {
    // a 100% code leaves nothing for the order discount; the older (smaller id) order discount must not win the 0-vs-0
    // tie of pass 1 and then lock out the free-shipping discount that is worth the whole rate
    const input = makeInput({
      codes: [code("GIFT100", productPct("d-gift", 10_000))],
      automatic: [automatic(orderFixed("a-order", 500, { combinesWithShippingDiscounts: false })), automatic(freeShipping("b-ship", { combinesWithOrderDiscounts: false }))],
    });
    const r = price(input);
    expect(r.totals).toMatchObject({ subtotal: 0, orderDiscount: 0, shippingDiscount: 1000, shipping: 0, total: 0 });
    expect(r.discounts.applications.map((a) => a.discountId)).toEqual(["d-gift", "b-ship"]);
  });

  it("picks the free-shipping discount that is worth most at the selected rate", () => {
    const capped = automatic(freeShipping("a-cap", { maximumShippingPrice: 500, combinesWithShippingDiscounts: false }));
    const uncapped = automatic(freeShipping("b-nocap", { combinesWithShippingDiscounts: false }));
    const r = price(makeInput({ automatic: [capped, uncapped] }));
    expect(r.totals.shippingDiscount).toBe(1000);
    expect(r.discounts.applications.map((x) => x.discountId)).toEqual(["b-nocap"]);
  });

  it("never oscillates with price-conditioned rates: a capped free-shipping code is never applied to a rate above its cap", () => {
    // 50.00 cart. Standard 8.00 up to 49.99, Saver 6.00 from 50.00. FS covers rates up to 7.00.
    // Automatic 10% (combines with shipping codes) vs automatic free shipping (does not combine with product discounts).
    const profiles = [profile([method("standard", "Standard", 800, [atMost(4999)]), method("saver", "Saver", 600, [atLeast(5000)], 1)])];
    const input = makeInput({
      lines: [pline("l1", 5000)],
      profiles,
      codes: [code("FS", freeShipping("d-fs", { maximumShippingPrice: 700 }))],
      automatic: [automatic(productPct("a-10", 1000)), automatic(freeShipping("a-ship", { combinesWithProductDiscounts: false }))],
    });
    const r = price(input);
    // the 10% discount decided the cart (45.00), so Standard 8.00 applies and FS (≤ 7.00) gives nothing
    expect(r.totals.subtotal).toBe(4500);
    expect(r.delivery.selected?.handle).toBe("standard");
    expect(r.totals).toMatchObject({ shippingBeforeDiscount: 800, shippingDiscount: 0, shipping: 800, total: 4500 + 800 + 450 });
    // a fixed point: pricing again with the chosen option gives the same answer
    expect(canonicalJson(priceCart({ ...input, selectedDeliveryHandle: r.delivery.selected!.handle }))).toBe(canonicalJson(r));
  });

  it("a destination-restricted free-shipping code never flips a product code on a cart with nothing to ship", () => {
    const input = makeInput({
      lines: [pline("ebook", 5000, 1, { requiresShipping: false })],
      shippingAddress: CA_ON,
      codes: [
        code("FREESHIPUS", freeShipping("d-fs-us", { destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["US"], combinesWithProductDiscounts: false })),
        code("SAVE10", productPct("d-save10", 1000, { combinesWithShippingDiscounts: false })),
      ],
    });
    const r = price(input);
    expect(r.discounts.rejected).toEqual([{ code: "FREESHIPUS", discountId: "d-fs-us", reason: "DESTINATION" }]);
    expect(r.discounts.applications.map((a) => a.code)).toEqual(["SAVE10"]);
    expect(r.totals.productDiscount).toBe(500);
  });

  it("…nor on an address the store does not ship to", () => {
    const input = makeInput({
      lines: [pline("l1", 5000)],
      shippingAddress: JP,
      codes: [
        code("FREESHIPUS", freeShipping("d-fs-us", { destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["US"], combinesWithProductDiscounts: false })),
        code("SAVE10", productPct("d-save10", 1000, { combinesWithShippingDiscounts: false })),
      ],
    });
    const r = price(input);
    expect(r.problems).toContainEqual({ code: "UNSHIPPABLE" });
    expect(r.discounts.rejected.map((x) => [x.code, x.reason])).toEqual([["FREESHIPUS", "DESTINATION"]]);
    expect(r.totals.productDiscount).toBe(500);
  });
});

// ───────────────────────── property check over generated carts ─────────────────────────

/** Small deterministic PRNG (mulberry32) so failures reproduce. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GENERATED_PICKUPS: PricingPickupLocation[] = [
  pickup("loc-a", "Warehouse", { countryCode: "US", provinceCode: "NY" }),
  pickup("loc-b", "Toronto store", { countryCode: "CA", provinceCode: "ON" }),
  pickup("store-c", "Retail store", { countryCode: "US", provinceCode: "NY" }),
];

function generatedInput(seed: number): PricingInput {
  const rnd = prng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const bool = () => rnd() < 0.5;
  const combos = () => ({ combinesWithOrderDiscounts: bool(), combinesWithProductDiscounts: bool(), combinesWithShippingDiscounts: bool() });

  const lineCount = 1 + Math.floor(rnd() * 3);
  const lines = Array.from({ length: lineCount }, (_, i) =>
    pline(`g${i}`, pick([999, 1500, 2500, 4999, 5000]), 1 + Math.floor(rnd() * 3), {
      requiresShipping: rnd() < 0.85,
      taxable: rnd() < 0.8,
      tracked: rnd() < 0.5,
      inventoryPolicy: pick(["DENY", "CONTINUE"] as const),
      purchasable: rnd() < 0.95,
    }),
  );
  const stock: StockLevel[] = lines.flatMap((l) => ["loc-a", "loc-b", "store-c"].map((locationId) => ({ inventoryItemId: l.inventoryItemId!, locationId, available: Math.floor(rnd() * 5) })));
  const threshold = pick([2500, 4000, 5000, 7500, 10_000]);
  const profiles = [
    profile([
      method("standard", "Standard", pick([500, 800, 1200]), [atMost(threshold - 1)]),
      method("saver", "Saver", pick([0, 300, 600, 900]), [atLeast(threshold)], 1),
      method("express", "Express", pick([1500, 2500]), [], 2),
    ]),
  ];
  const automaticPool = [
    automatic(productPct("a-prod", pick([500, 1000, 2500]), combos())),
    automatic(orderFixed("a-order", pick([100, 700, 2000]), combos())),
    automatic(freeShipping("a-ship", { ...combos(), maximumShippingPrice: pick([null, 700, 1200]) })),
    automatic(freeShipping("a-ship2", { ...combos(), maximumShippingPrice: pick([null, 500]) })),
    automatic(disc({ id: "a-bxgy", type: "BXGY", customerBuysValueType: "QUANTITY", customerBuysQuantity: 2, customerGetsQuantity: 1, percentageBps: pick([5000, 10_000]), ...combos() })),
  ].filter(() => rnd() < 0.5);
  const codePool = [
    code("FS", freeShipping("c-fs", { ...combos(), maximumShippingPrice: pick([null, 600, 900]) })),
    code("PCT", productPct("c-pct", pick([1000, 2000, 10_000]), combos())),
    code("ORD", orderFixed("c-ord", pick([300, 1000]), combos())),
  ].filter(() => rnd() < 0.4);

  return makeInput({
    lines,
    profiles,
    stock,
    locations: [LOC_A, LOC_B, STORE_C],
    pickupLocations: GENERATED_PICKUPS.filter(() => rnd() < 0.7),
    deliveryMode: pick(["SHIP", "SHIP", "PICKUP"] as const),
    automatic: automaticPool,
    codes: codePool,
    taxesIncluded: bool(),
    taxShipping: bool(),
    selectedDeliveryHandle: pick([null, "standard", "saver", "express", "gone", "pickup:loc-b", "pickup:store-c"]),
    shippingAddress: pick([US_NY, US_NY, US_NY, null, JP]),
  });
}

describe("priceCart — invariants over generated carts", () => {
  it("totals add up, results are fixed points and the shipping pass never changes product/order results", () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const input = generatedInput(seed);
      const r = priceCart(input);
      try {
        expectConsistentTotals(input, r);

        // product/order results are exactly what the discounts engine gives before any shipping price is known
        const country = input.deliveryMode === "SHIP" ? (input.shippingAddress?.countryCode ?? null) : null;
        const pass1 = evaluateDiscounts({
          lines: input.lines.map((l) => ({ id: l.id, productId: l.productId, variantId: l.variantId, collectionIds: l.collectionIds, quantity: l.quantity, unitPrice: l.unitPrice, isGiftCard: l.isGiftCard })),
          codes: input.codes,
          automatic: input.automatic,
          context: { now: input.now, customerId: input.customerId, email: input.email, usedDiscountIds: input.usedDiscountIds, shippingCountryCode: country, selectedShippingPrice: null },
        });
        expect(r.discounts.lines).toEqual(pass1.lines);

        // every applied free-shipping discount respects its cap at the rate actually selected, and an accepted one
        // that is under its cap really frees the rate (pass 2 was not silently dropped)
        const selected = r.delivery.selected;
        const selectedPrice = selected && selected.type !== "NONE" ? selected.price : null;
        const defs = [...input.automatic, ...input.codes.flatMap((c) => (c.discount ? [c.discount] : []))];
        const shippingApps = r.discounts.applications.filter((a) => a.discountClass === "SHIPPING");
        for (const app of shippingApps) {
          const cap = defs.find((d) => d.id === app.discountId)?.maximumShippingPrice ?? null;
          if (app.totalAllocated > 0) {
            expect(selectedPrice).not.toBeNull();
            if (cap !== null) expect(selectedPrice!).toBeLessThanOrEqual(cap);
          }
        }
        const someUnderCap = shippingApps.some((app) => {
          const cap = defs.find((d) => d.id === app.discountId)?.maximumShippingPrice ?? null;
          return cap === null || (selectedPrice !== null && selectedPrice <= cap);
        });
        expect(r.totals.shippingDiscount).toBe(someUnderCap && selectedPrice !== null ? selectedPrice : 0);

        // availability follows the fulfillment groups that will be reserved
        const flagged = new Set(r.routing.flatMap((g) => g.lines.filter((l) => l.insufficientStock && l.tracked && l.inventoryPolicy === "DENY").map((l) => l.id)));
        for (const l of input.lines) expect(lineOf(r, l.id).available).toBe(l.purchasable && !flagged.has(l.id));
        expect(r.problems.filter((p) => p.code === "OUT_OF_STOCK").map((p) => (p as { lineId: string }).lineId)).toEqual(input.lines.filter((l) => l.purchasable && flagged.has(l.id)).map((l) => l.id));

        const net = new Map(r.lines.map((l) => [l.id, l.discountedTotal - l.orderDiscountAllocated]));
        const requiresShipping = input.lines.some((l) => l.requiresShipping);
        if (input.deliveryMode === "SHIP" || !requiresShipping) {
          // the offered options are the ones for the final discounted cart. A routed line comes back in
          // parts when it is split over locations, and its money is prorated over them (round down, last
          // part takes the remainder), so the rate conditions see the cart's total exactly once.
          const left = new Map(input.lines.map((l) => [l.id, { quantity: l.quantity, total: net.get(l.id)! }]));
          const shippable = r.routing.flatMap((g) =>
            g.lines
              .filter((l) => l.requiresShipping)
              .map((l) => {
                const rest = left.get(l.id)!;
                const share = rest.quantity === l.quantity ? rest.total : Math.floor((rest.total * l.quantity) / rest.quantity);
                rest.quantity -= l.quantity;
                rest.total -= share;
                return { locationId: g.locationId, deliveryProfileId: l.deliveryProfileId, discountedTotal: share, quantity: l.quantity, weightGrams: l.weightGrams };
              }),
          );
          const expected = resolveDeliveryOptions({ destination: input.shippingAddress, lines: shippable, profiles: input.profiles, pickupLocations: [] }).options;
          expect(r.delivery.options.map((o) => [o.handle, o.price])).toEqual(expected.map((o) => [o.handle, o.price]));
        } else {
          expect(r.delivery.options.every((o) => o.type === "PICK_UP")).toBe(true);
          if (selected?.type === "PICK_UP") {
            // everything that ships is handed over at the pickup location, which has it all in stock
            const shippingGroups = r.routing.filter((g) => g.deliveryType !== "NONE");
            expect(shippingGroups.map((g) => [g.locationId, g.deliveryType, g.insufficientStock])).toEqual([[selected.pickupLocationId, "PICK_UP", false]]);
            // and taxed at its address (loc-b is in Canada)
            const expectedRate = selected.pickupLocationId === "loc-b" ? "tr-ca" : "tr-us";
            expect(r.tax.taxLines.every((t) => t.taxRateId === expectedRate)).toBe(true);
          } else {
            expect(r.problems).toContainEqual({ code: "NO_PICKUP_LOCATION" });
          }
        }

        // pricing again with the selected option changes nothing
        expect(canonicalJson(priceCart({ ...input, selectedDeliveryHandle: r.delivery.selected?.handle ?? null }))).toBe(canonicalJson(r));
      } catch (e) {
        throw new Error(`seed ${seed}: ${(e as Error).message}`);
      }
    }
  });
});
