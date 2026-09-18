import { describe, expect, it } from "vitest";
import {
  SHIPPING_TARGET,
  canCombine,
  evaluateDiscounts,
  isActiveAt,
  normalizeDiscountCode,
  type DiscountCartLine,
  type DiscountContext,
  type DiscountDefinition,
  type DiscountEvaluation,
  type EnteredDiscountCode,
} from "@/lib/commerce/discounts";
import { destinationIsRestOfWorld } from "@/lib/commerce/shipping";

const NOW = new Date("2026-06-15T12:00:00.000Z");

/** Build a discount definition with Prisma-like defaults (10% off all products, code, non-combinable). */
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

const combinesAll = { combinesWithOrderDiscounts: true, combinesWithProductDiscounts: true, combinesWithShippingDiscounts: true };

function line(id: string, unitPrice: number, quantity = 1, extra: Partial<DiscountCartLine> = {}): DiscountCartLine {
  return { id, productId: `p-${id}`, variantId: `v-${id}`, collectionIds: [], quantity, unitPrice, isGiftCard: false, ...extra };
}

function code(c: string, discount: DiscountDefinition | null): EnteredDiscountCode {
  return { code: c, discount };
}

type RunArgs = {
  lines?: DiscountCartLine[];
  codes?: EnteredDiscountCode[];
  automatic?: DiscountDefinition[];
  context?: Partial<DiscountContext>;
};

function run({ lines = [], codes = [], automatic = [], context = {} }: RunArgs): DiscountEvaluation {
  return evaluateDiscounts({
    lines,
    codes,
    automatic,
    context: {
      now: NOW,
      customerId: null,
      email: null,
      usedDiscountIds: new Set<string>(),
      shippingCountryCode: null,
      selectedShippingPrice: null,
      ...context,
    },
  });
}

function lineOf(r: DiscountEvaluation, id: string) {
  const l = r.lines.find((x) => x.lineId === id);
  if (!l) throw new Error(`line ${id} missing`);
  return l;
}

function allocationsOf(r: DiscountEvaluation, applicationIndex: number) {
  return r.allocations.filter((a) => a.applicationIndex === applicationIndex);
}

/** Invariants every evaluation must satisfy. */
function expectConsistent(r: DiscountEvaluation) {
  r.applications.forEach((a, i) => expect(a.index).toBe(i));
  // DiscountAllocation is unique per (application, line | shipping line); shipping targets belong to SHIPPING applications only
  const seen = new Set<string>();
  for (const a of r.allocations) {
    const key = `${a.applicationIndex}:${a.target}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    const app = r.applications[a.applicationIndex];
    expect(app).toBeDefined();
    expect(a.target === SHIPPING_TARGET).toBe(app.discountClass === "SHIPPING");
  }
  for (const app of r.applications) {
    const sum = allocationsOf(r, app.index).reduce((s, a) => s + a.amount, 0);
    expect(sum).toBe(app.totalAllocated);
  }
  const classSum = (cls: string, target?: string) =>
    r.allocations
      .filter((a) => r.applications[a.applicationIndex].discountClass === cls && (target === undefined || a.target === target))
      .reduce((s, a) => s + a.amount, 0);
  for (const l of r.lines) {
    expect(l.discountedTotal).toBe(l.originalTotal - l.productDiscount);
    expect(l.discountedTotal).toBeGreaterThanOrEqual(0);
    expect(l.orderDiscountAllocated).toBeLessThanOrEqual(l.discountedTotal);
    expect(l.productDiscount).toBe(classSum("PRODUCT", l.lineId));
    expect(l.orderDiscountAllocated).toBe(classSum("ORDER", l.lineId));
  }
  const t = r.totals;
  expect(t.subtotalBeforeDiscounts).toBe(r.lines.reduce((s, l) => s + l.originalTotal, 0));
  expect(t.productDiscountTotal).toBe(classSum("PRODUCT"));
  expect(t.orderDiscountTotal).toBe(classSum("ORDER"));
  expect(t.shippingDiscount).toBe(classSum("SHIPPING"));
  expect(t.subtotal).toBe(t.subtotalBeforeDiscounts - t.productDiscountTotal - t.orderDiscountTotal);
  expect(t.totalDiscounts).toBe(t.productDiscountTotal + t.orderDiscountTotal + t.shippingDiscount);
  expect(r.allocations.every((a) => Number.isInteger(a.amount) && a.amount > 0)).toBe(true);
}

describe("helpers", () => {
  it("normalizes codes to trimmed upper case", () => {
    expect(normalizeDiscountCode("  save10 ")).toBe("SAVE10");
  });

  it("date window is startsAt <= now < endsAt", () => {
    expect(isActiveAt(disc({ id: "d", startsAt: NOW }), NOW)).toBe(true);
    expect(isActiveAt(disc({ id: "d", endsAt: NOW }), NOW)).toBe(false);
    expect(isActiveAt(disc({ id: "d", startsAt: new Date(NOW.getTime() + 1) }), NOW)).toBe(false);
    expect(isActiveAt(disc({ id: "d", endsAt: new Date(NOW.getTime() + 1) }), NOW)).toBe(true);
    expect(isActiveAt(disc({ id: "d", endsAt: null }), NOW)).toBe(true);
  });

  it("combination compatibility is mutual", () => {
    const product = disc({ id: "a", discountClass: "PRODUCT", combinesWithOrderDiscounts: true });
    const orderNo = disc({ id: "b", discountClass: "ORDER", combinesWithProductDiscounts: false });
    const orderYes = disc({ id: "c", discountClass: "ORDER", combinesWithProductDiscounts: true });
    expect(canCombine(product, orderNo)).toBe(false);
    expect(canCombine(orderNo, product)).toBe(false);
    expect(canCombine(product, orderYes)).toBe(true);
    expect(canCombine(orderYes, product)).toBe(true);
    const shipping = disc({ id: "s", type: "FREE_SHIPPING", discountClass: "SHIPPING", combinesWithShippingDiscounts: true });
    expect(canCombine(product, shipping)).toBe(false);
    expect(canCombine(shipping, shipping)).toBe(false);
  });
});

describe("basics", () => {
  it("returns the cart unchanged when there are no discounts", () => {
    const r = run({ lines: [line("a", 1000, 2), line("b", 250)] });
    expect(r.applications).toEqual([]);
    expect(r.allocations).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(lineOf(r, "a")).toEqual({ lineId: "a", originalTotal: 2000, productDiscount: 0, discountedTotal: 2000, orderDiscountAllocated: 0 });
    expect(r.totals).toEqual({
      subtotalBeforeDiscounts: 2250,
      productDiscountTotal: 0,
      orderDiscountTotal: 0,
      subtotal: 2250,
      shippingDiscount: 0,
      totalDiscounts: 0,
    });
  });

  it("handles an empty cart", () => {
    const r = run({ codes: [code("SAVE", disc({ id: "o", discountClass: "ORDER" }))] });
    expect(r.lines).toEqual([]);
    expect(r.totals.subtotal).toBe(0);
    expect(r.rejected).toEqual([{ code: "SAVE", discountId: "o", reason: "NO_ENTITLED_ITEMS" }]);
  });

  it("rejects unknown codes with NOT_FOUND", () => {
    const r = run({ lines: [line("a", 1000)], codes: [code("NOPE", null)] });
    expect(r.rejected).toEqual([{ code: "NOPE", discountId: null, reason: "NOT_FOUND" }]);
    expect(r.applications).toEqual([]);
  });

  it("describes an accepted code application", () => {
    const r = run({ lines: [line("a", 1000)], codes: [code("Save10", disc({ id: "d", title: "Ten off" }))] });
    expect(r.applications).toEqual([
      {
        index: 0,
        type: "DISCOUNT_CODE",
        discountId: "d",
        code: "Save10",
        title: "Ten off",
        discountClass: "PRODUCT",
        allocationMethod: "EACH",
        targetSelection: "ALL",
        targetType: "LINE_ITEM",
        valueType: "PERCENTAGE",
        value: 1000,
        totalAllocated: 100,
      },
    ]);
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 100 }]);
    expectConsistent(r);
  });
});

describe("eligibility", () => {
  const lines = [line("a", 5000)];

  it("rejects codes outside the date window (endsAt is exclusive)", () => {
    const r = run({
      lines,
      codes: [
        code("OLD", disc({ id: "old", endsAt: NOW })),
        code("SOON", disc({ id: "soon", startsAt: new Date(NOW.getTime() + 60_000) })),
      ],
    });
    expect(r.rejected.map((x) => x.reason)).toEqual(["EXPIRED_OR_SCHEDULED", "EXPIRED_OR_SCHEDULED"]);
  });

  it("accepts a code that starts exactly now", () => {
    const r = run({ lines, codes: [code("NEW", disc({ id: "n", startsAt: NOW }))] });
    expect(r.rejected).toEqual([]);
    expect(r.applications).toHaveLength(1);
  });

  it("enforces customer selection", () => {
    const vip = disc({ id: "vip", customerSelectionType: "CUSTOMERS", customerIds: ["c1"] });
    expect(run({ lines, codes: [code("VIP", vip)], context: { customerId: "c1" } }).rejected).toEqual([]);
    expect(run({ lines, codes: [code("VIP", vip)], context: { customerId: "c2" } }).rejected[0].reason).toBe("CUSTOMER_NOT_ELIGIBLE");
    expect(run({ lines, codes: [code("VIP", vip)], context: { email: "x@y.z" } }).rejected[0].reason).toBe("CUSTOMER_REQUIRED");
  });

  it("enforces the usage limit at the boundary", () => {
    expect(run({ lines, codes: [code("L", disc({ id: "l", usageLimit: 5, usageCount: 4 }))] }).rejected).toEqual([]);
    expect(run({ lines, codes: [code("L", disc({ id: "l", usageLimit: 5, usageCount: 5 }))] }).rejected[0].reason).toBe("USAGE_LIMIT_REACHED");
    expect(run({ lines, codes: [code("L", disc({ id: "l", usageLimit: 0 }))] }).rejected[0].reason).toBe("USAGE_LIMIT_REACHED");
  });

  it("enforces once per customer", () => {
    const once = disc({ id: "once", appliesOncePerCustomer: true });
    expect(run({ lines, codes: [code("ONCE", once)] }).rejected[0].reason).toBe("CUSTOMER_REQUIRED");
    expect(run({ lines, codes: [code("ONCE", once)], context: { email: "a@b.c" } }).rejected).toEqual([]);
    expect(run({ lines, codes: [code("ONCE", once)], context: { customerId: "c1" } }).rejected).toEqual([]);
    const used = run({ lines, codes: [code("ONCE", once)], context: { customerId: "c1", usedDiscountIds: new Set(["once"]) } });
    expect(used.rejected[0].reason).toBe("ALREADY_USED");
    const usedArray = run({ lines, codes: [code("ONCE", once)], context: { email: "a@b.c", usedDiscountIds: ["once"] } });
    expect(usedArray.rejected[0].reason).toBe("ALREADY_USED");
  });

  it("ignores previous usage when the discount is not once-per-customer", () => {
    const r = run({ lines, codes: [code("X", disc({ id: "x" }))], context: { usedDiscountIds: new Set(["x"]) } });
    expect(r.rejected).toEqual([]);
  });

  it("checks the minimum subtotal with >= against entitled lines only", () => {
    const cart = [line("a", 3000, 1, { productId: "shirt" }), line("b", 9000)];
    const d = (min: number) =>
      disc({ id: "m", customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "shirt" }], minimumRequirementType: "SUBTOTAL", minimumSubtotal: min });
    expect(run({ lines: cart, codes: [code("M", d(3000))] }).rejected).toEqual([]);
    expect(run({ lines: cart, codes: [code("M", d(3001))] }).rejected[0].reason).toBe("MIN_SUBTOTAL");
  });

  it("checks the minimum quantity with >=", () => {
    const cart = [line("a", 100, 2), line("b", 100, 1)];
    const d = (min: number) => disc({ id: "q", minimumRequirementType: "QUANTITY", minimumQuantity: min });
    expect(run({ lines: cart, codes: [code("Q", d(3))] }).rejected).toEqual([]);
    expect(run({ lines: cart, codes: [code("Q", d(4))] }).rejected[0].reason).toBe("MIN_QUANTITY");
  });

  it("rejects a product discount whose items are not in the cart", () => {
    const d = disc({ id: "p", customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "other" }] });
    expect(run({ lines, codes: [code("P", d)] }).rejected[0].reason).toBe("NO_ENTITLED_ITEMS");
  });

  it("silently drops ineligible automatic discounts", () => {
    const r = run({
      lines,
      automatic: [
        disc({ id: "a1", method: "AUTOMATIC", endsAt: NOW }),
        disc({ id: "a2", method: "AUTOMATIC", minimumRequirementType: "SUBTOTAL", minimumSubtotal: 999_999 }),
      ],
    });
    expect(r.rejected).toEqual([]);
    expect(r.applications).toEqual([]);
  });
});

describe("product discounts", () => {
  it("percentage rounds half up per line", () => {
    const r = run({ lines: [line("a", 333), line("b", 335), line("c", 5)], codes: [code("P", disc({ id: "p" }))] });
    expect(r.allocations.map((a) => [a.target, a.amount])).toEqual([["a", 33], ["b", 34], ["c", 1]]);
    expect(r.totals.productDiscountTotal).toBe(68);
    expect(lineOf(r, "b").discountedTotal).toBe(301);
    expectConsistent(r);
  });

  it("targets entitled products, variants and collections", () => {
    const cart = [
      line("a", 1000, 1, { productId: "p1", variantId: "v1", collectionIds: ["c1"] }),
      line("b", 1000, 1, { productId: "p2", variantId: "v2", collectionIds: ["c2"] }),
      line("c", 1000, 1, { productId: "p3", variantId: "v3" }),
    ];
    const byItems = disc({
      id: "items",
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_GETS", productId: "p1" }, { role: "CUSTOMER_GETS", variantId: "v2" }, { role: "CUSTOMER_BUYS", productId: "p3" }],
    });
    const r1 = run({ lines: cart, codes: [code("I", byItems)] });
    expect(r1.allocations.map((a) => a.target)).toEqual(["a", "b"]);
    expect(r1.applications[0].targetSelection).toBe("ENTITLED");
    const byCollection = disc({ id: "col", customerGetsItemsType: "COLLECTIONS", items: [{ role: "CUSTOMER_GETS", collectionId: "c2" }] });
    const r2 = run({ lines: cart, codes: [code("C", byCollection)] });
    expect(r2.allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 100 }]);
  });

  it("fixed amount per item multiplies by quantity and never takes a line below zero", () => {
    const d = disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 300, appliesOnEachItem: true });
    const r = run({ lines: [line("a", 1000, 3), line("b", 200, 2)], codes: [code("F", d)] });
    expect(lineOf(r, "a").productDiscount).toBe(900);
    expect(lineOf(r, "b").productDiscount).toBe(400);
    expect(lineOf(r, "b").discountedTotal).toBe(0);
    expect(r.applications[0]).toMatchObject({ allocationMethod: "EACH", valueType: "FIXED_AMOUNT", value: 300, totalAllocated: 1300 });
    expectConsistent(r);
  });

  it("fixed amount across splits exactly with largest remainders", () => {
    const d = disc({ id: "x", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 100 });
    const r = run({ lines: [line("a", 1000), line("b", 1000), line("c", 1000)], codes: [code("X", d)] });
    expect(r.allocations.map((a) => a.amount)).toEqual([34, 33, 33]);
    expect(r.applications[0]).toMatchObject({ allocationMethod: "ACROSS", totalAllocated: 100 });
    expectConsistent(r);
  });

  it("fixed amount across is proportional and capped at the entitled subtotal", () => {
    const d = (amount: number) => disc({ id: "x", valueType: "FIXED_AMOUNT", percentageBps: null, amount });
    const proportional = run({ lines: [line("a", 3000), line("b", 1000), line("c", 1000)], codes: [code("X", d(1000))] });
    expect(proportional.allocations.map((a) => a.amount)).toEqual([600, 200, 200]);
    const capped = run({ lines: [line("a", 700), line("b", 500)], codes: [code("X", d(5000))] });
    expect(capped.totals.productDiscountTotal).toBe(1200);
    expect(capped.lines.map((l) => l.discountedTotal)).toEqual([0, 0]);
    expectConsistent(capped);
  });

  it("same-class product discounts compound on the discounted line", () => {
    const a = disc({ id: "a", ...combinesAll });
    const b = disc({ id: "b", ...combinesAll });
    const r = run({ lines: [line("l", 1000)], codes: [code("A", a), code("B", b)] });
    expect(r.applications.map((x) => x.totalAllocated)).toEqual([100, 90]);
    expect(lineOf(r, "l")).toMatchObject({ productDiscount: 190, discountedTotal: 810 });
    expectConsistent(r);
  });

  it("zero-value discounts and zero-priced lines allocate nothing", () => {
    const zero = disc({ id: "z", percentageBps: 0, ...combinesAll });
    const r = run({ lines: [line("a", 0), line("b", 1000)], codes: [code("Z", zero)] });
    expect(r.rejected).toEqual([]);
    expect(r.applications[0].totalAllocated).toBe(0);
    expect(r.allocations).toEqual([]);
    expectConsistent(r);
  });

  it("clamps percentages above 100%", () => {
    const r = run({ lines: [line("a", 1000)], codes: [code("BIG", disc({ id: "big", percentageBps: 15000 }))] });
    expect(lineOf(r, "a").discountedTotal).toBe(0);
    expect(r.applications[0].totalAllocated).toBe(1000);
  });
});

describe("gift cards", () => {
  const cart = [line("g", 5000, 1, { isGiftCard: true, productId: "gift" }), line("a", 1000)];

  it("gift-card lines never receive product or order discounts", () => {
    const product = disc({ id: "p", ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", ...combinesAll });
    const r = run({ lines: cart, codes: [code("P", product), code("O", order)] });
    expect(lineOf(r, "g")).toEqual({ lineId: "g", originalTotal: 5000, productDiscount: 0, discountedTotal: 5000, orderDiscountAllocated: 0 });
    expect(lineOf(r, "a")).toMatchObject({ productDiscount: 100, orderDiscountAllocated: 90 });
    expect(r.totals.subtotal).toBe(5000 + 900 - 90);
    expectConsistent(r);
  });

  it("an explicitly targeted gift card is not entitled", () => {
    const d = disc({ id: "p", customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "gift" }] });
    expect(run({ lines: cart, codes: [code("P", d)] }).rejected[0].reason).toBe("NO_ENTITLED_ITEMS");
  });

  it("a gift-card-only cart has nothing for an order discount", () => {
    const d = disc({ id: "o", discountClass: "ORDER" });
    expect(run({ lines: [cart[0]], codes: [code("O", d)] }).rejected[0].reason).toBe("NO_ENTITLED_ITEMS");
  });
});

describe("order discounts", () => {
  it("percentage of the subtotal is split across lines without changing discountedTotal", () => {
    const d = disc({ id: "o", discountClass: "ORDER" });
    const r = run({ lines: [line("a", 1000), line("b", 3000)], codes: [code("O", d)] });
    expect(lineOf(r, "a")).toMatchObject({ discountedTotal: 1000, orderDiscountAllocated: 100 });
    expect(lineOf(r, "b")).toMatchObject({ discountedTotal: 3000, orderDiscountAllocated: 300 });
    expect(r.applications[0]).toMatchObject({ discountClass: "ORDER", allocationMethod: "ACROSS", targetSelection: "ALL", totalAllocated: 400 });
    expect(r.totals).toMatchObject({ orderDiscountTotal: 400, productDiscountTotal: 0, subtotal: 3600 });
    expectConsistent(r);
  });

  it("acts on the subtotal already reduced by product discounts, and applies after them", () => {
    const order = disc({ id: "o", discountClass: "ORDER", ...combinesAll });
    const product = disc({
      id: "p",
      percentageBps: 5000,
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_GETS", productId: "p-a" }],
      ...combinesAll,
    });
    const r = run({ lines: [line("a", 1000), line("b", 3000)], codes: [code("O", order), code("P", product)] });
    expect(r.applications.map((a) => [a.discountId, a.index])).toEqual([["p", 0], ["o", 1]]);
    expect(allocationsOf(r, 1).map((a) => a.amount)).toEqual([50, 300]);
    expect(r.totals).toMatchObject({ productDiscountTotal: 500, orderDiscountTotal: 350, subtotal: 3150 });
    expectConsistent(r);
  });

  it("rounds the order total half up and splits the remainder exactly", () => {
    const r = run({ lines: [line("a", 335), line("b", 335), line("c", 335)], codes: [code("O", disc({ id: "o", discountClass: "ORDER" }))] });
    expect(r.applications[0].totalAllocated).toBe(101);
    expect(r.allocations.map((a) => a.amount)).toEqual([34, 34, 33]);
    expectConsistent(r);
  });

  it("fixed amount is capped at the subtotal", () => {
    const d = disc({ id: "o", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 5000 });
    const r = run({ lines: [line("a", 1234)], codes: [code("O", d)] });
    expect(r.applications[0]).toMatchObject({ totalAllocated: 1234, value: 5000, valueType: "FIXED_AMOUNT" });
    expect(r.totals.subtotal).toBe(0);
    expectConsistent(r);
  });

  it("order discounts compound on the remaining subtotal", () => {
    const a = disc({ id: "a", discountClass: "ORDER", ...combinesAll });
    const b = disc({ id: "b", discountClass: "ORDER", ...combinesAll });
    const r = run({ lines: [line("l", 1000)], codes: [code("A", a), code("B", b)] });
    expect(r.applications.map((x) => x.totalAllocated)).toEqual([100, 90]);
    expect(lineOf(r, "l").orderDiscountAllocated).toBe(190);
    expect(r.totals.subtotal).toBe(810);
    expectConsistent(r);
  });

  it("lines fully discounted by product discounts get no order share", () => {
    const product = disc({ id: "p", percentageBps: 10000, customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "p-a" }], ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 500, ...combinesAll });
    const r = run({ lines: [line("a", 1000), line("b", 1000)], codes: [code("P", product), code("O", order)] });
    expect(lineOf(r, "a").orderDiscountAllocated).toBe(0);
    expect(lineOf(r, "b").orderDiscountAllocated).toBe(500);
    expectConsistent(r);
  });
});

function freeShip(o: Partial<DiscountDefinition> & { id: string }): DiscountDefinition {
  return disc({ type: "FREE_SHIPPING", discountClass: "SHIPPING", valueType: null, percentageBps: null, ...o });
}

describe("combinations", () => {
  const cart = [line("a", 1000), line("b", 3000)];

  it("rejects a code that is not mutually combinable with an earlier code", () => {
    const product = disc({ id: "p", combinesWithOrderDiscounts: true });
    const order = disc({ id: "o", discountClass: "ORDER", combinesWithProductDiscounts: false });
    const r = run({ lines: cart, codes: [code("P", product), code("O", order)] });
    expect(r.applications.map((a) => a.discountId)).toEqual(["p"]);
    expect(r.rejected).toEqual([{ code: "O", discountId: "o", reason: "NOT_COMBINABLE" }]);
  });

  it("the first entered code wins even when a later one is worth more", () => {
    const small = disc({ id: "small", percentageBps: 500 });
    const big = disc({ id: "big", percentageBps: 5000 });
    const r = run({ lines: cart, codes: [code("SMALL", small), code("BIG", big)] });
    expect(r.applications.map((a) => a.discountId)).toEqual(["small"]);
    expect(r.rejected[0]).toMatchObject({ code: "BIG", reason: "NOT_COMBINABLE" });
  });

  it("entered codes take precedence over automatic discounts", () => {
    const codeDiscount = disc({ id: "c", percentageBps: 500 });
    const auto = disc({ id: "auto", method: "AUTOMATIC", discountClass: "ORDER", percentageBps: 5000 });
    const r = run({ lines: cart, codes: [code("C", codeDiscount)], automatic: [auto] });
    expect(r.applications.map((a) => [a.discountId, a.type])).toEqual([["c", "DISCOUNT_CODE"]]);
    expect(r.rejected).toEqual([]);
  });

  it("picks the automatic discount with the highest estimated value, ties by id", () => {
    const pct = disc({ id: "pct", method: "AUTOMATIC" });
    const fixed = disc({ id: "fixed", method: "AUTOMATIC", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 700 });
    const r = run({ lines: cart, automatic: [pct, fixed] });
    expect(r.applications.map((a) => [a.discountId, a.type, a.code])).toEqual([["fixed", "AUTOMATIC", null]]);
    const tieA = disc({ id: "tieA", method: "AUTOMATIC" });
    const tieB = disc({ id: "tieB", method: "AUTOMATIC" });
    expect(run({ lines: cart, automatic: [tieA, tieB] }).applications.map((a) => a.discountId)).toEqual(["tieA"]);
  });

  it("applies combinable automatic discounts together with codes", () => {
    const product = disc({ id: "p", ...combinesAll });
    const auto = freeShip({ id: "ship", method: "AUTOMATIC", ...combinesAll });
    const r = run({ lines: cart, codes: [code("P", product)], automatic: [auto], context: { selectedShippingPrice: 800 } });
    expect(r.applications.map((a) => a.discountId)).toEqual(["p", "ship"]);
    expect(r.totals.shippingDiscount).toBe(800);
  });

  it("a second code for the same discount is not combinable with itself", () => {
    const d = disc({ id: "same", ...combinesAll });
    const r = run({ lines: cart, codes: [code("ONE", d), code("TWO", d)] });
    expect(r.applications).toHaveLength(1);
    expect(r.rejected).toEqual([{ code: "TWO", discountId: "same", reason: "NOT_COMBINABLE" }]);
  });

  it("an ineligible code does not block later codes", () => {
    const expired = disc({ id: "old", endsAt: NOW });
    const fresh = disc({ id: "new" });
    const r = run({ lines: cart, codes: [code("OLD", expired), code("NEW", fresh)] });
    expect(r.applications.map((a) => a.discountId)).toEqual(["new"]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["EXPIRED_OR_SCHEDULED"]);
  });
});

function bxgy(o: Partial<DiscountDefinition> & { id: string }): DiscountDefinition {
  return disc({
    type: "BXGY",
    discountClass: "PRODUCT",
    valueType: "PERCENTAGE",
    percentageBps: 10000,
    customerBuysItemsType: "COLLECTIONS",
    customerBuysValueType: "QUANTITY",
    customerBuysQuantity: 2,
    customerGetsItemsType: "COLLECTIONS",
    customerGetsQuantity: 1,
    items: [
      { role: "CUSTOMER_BUYS", collectionId: "sale" },
      { role: "CUSTOMER_GETS", collectionId: "sale" },
    ],
    ...o,
  });
}

const inSale = { collectionIds: ["sale"] };

describe("buy X get Y", () => {
  it("rewards the cheapest entitled unit", () => {
    const r = run({ lines: [line("a", 3000, 1, inSale), line("b", 2000, 1, inSale), line("c", 1000, 1, inSale)], codes: [code("B2G1", bxgy({ id: "x" }))] });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "c", amount: 1000 }]);
    expect(r.applications[0]).toMatchObject({ allocationMethod: "EACH", targetSelection: "ENTITLED", valueType: "PERCENTAGE", value: 10000 });
    expectConsistent(r);
  });

  it("repeats per set and respects usesPerOrderLimit", () => {
    const six = [line("a", 1000, 6, inSale)];
    expect(run({ lines: six, codes: [code("X", bxgy({ id: "x" }))] }).totals.productDiscountTotal).toBe(2000);
    expect(run({ lines: six, codes: [code("X", bxgy({ id: "x", usesPerOrderLimit: 1 }))] }).totals.productDiscountTotal).toBe(1000);
    const mixed = run({ lines: [line("a", 3000, 3, inSale), line("b", 1000, 3, inSale)], codes: [code("X", bxgy({ id: "x" }))] });
    expect(mixed.allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 2000 }]);
  });

  it("needs enough units for the prerequisites plus the reward", () => {
    expect(run({ lines: [line("a", 1000, 2, inSale)], codes: [code("X", bxgy({ id: "x" }))] }).rejected[0].reason).toBe("BXGY_PREREQ");
    expect(run({ lines: [line("a", 1000, 1, inSale)], codes: [code("X", bxgy({ id: "x" }))] }).rejected[0].reason).toBe("BXGY_PREREQ");
    expect(run({ lines: [line("a", 1000, 3, inSale)], codes: [code("X", bxgy({ id: "x" }))] }).rejected).toEqual([]);
  });

  it("buy A get B at 50% off", () => {
    const d = bxgy({
      id: "ab",
      percentageBps: 5000,
      customerBuysItemsType: "PRODUCTS",
      customerBuysQuantity: 1,
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_BUYS", productId: "pa" }, { role: "CUSTOMER_GETS", productId: "pb" }],
    });
    const a = line("a", 2000, 1, { productId: "pa" });
    const b = line("b", 1000, 2, { productId: "pb" });
    const r = run({ lines: [a, b], codes: [code("AB", d)] });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 500 }]);
    expect(run({ lines: [a], codes: [code("AB", d)] }).rejected[0].reason).toBe("NO_ENTITLED_ITEMS");
    expect(run({ lines: [b], codes: [code("AB", d)] }).rejected[0].reason).toBe("BXGY_PREREQ");
  });

  it("does not reward the unit that is needed as the prerequisite", () => {
    const d = bxgy({
      id: "overlap",
      customerBuysItemsType: "PRODUCTS",
      customerBuysQuantity: 1,
      items: [{ role: "CUSTOMER_BUYS", productId: "pa" }, { role: "CUSTOMER_GETS", collectionId: "c" }],
    });
    const r = run({ lines: [line("a", 1000, 1, { productId: "pa", collectionIds: ["c"] }), line("b", 2000, 1, { productId: "pb", collectionIds: ["c"] })], codes: [code("O", d)] });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 2000 }]);
  });

  it("fixed amount off each rewarded unit is capped at the unit value", () => {
    const d = bxgy({
      id: "fx",
      valueType: "FIXED_AMOUNT",
      percentageBps: null,
      amount: 700,
      customerBuysItemsType: "PRODUCTS",
      customerBuysQuantity: 1,
      customerGetsItemsType: "PRODUCTS",
      customerGetsQuantity: 2,
      items: [{ role: "CUSTOMER_BUYS", productId: "pa" }, { role: "CUSTOMER_GETS", productId: "pb" }],
    });
    const cart = [line("a", 2000, 1, { productId: "pa" }), line("b", 500, 1, { productId: "pb" }), line("c", 1500, 1, { productId: "pb" })];
    const r = run({ lines: cart, codes: [code("FX", d)] });
    expect(r.allocations.map((a) => [a.target, a.amount])).toEqual([["b", 500], ["c", 700]]);
    expect(r.applications[0]).toMatchObject({ allocationMethod: "EACH", valueType: "FIXED_AMOUNT", value: 700, totalAllocated: 1200 });
  });

  it("purchase-amount prerequisites use >= and repeat per multiple", () => {
    const d = bxgy({
      id: "spend",
      customerBuysItemsType: "COLLECTIONS",
      customerBuysValueType: "PURCHASE_AMOUNT",
      customerBuysQuantity: null,
      customerBuysAmount: 5000,
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_BUYS", collectionId: "shoes" }, { role: "CUSTOMER_GETS", productId: "socks" }],
    });
    const socks = line("s", 500, 2, { productId: "socks" });
    const shoes = (price: number) => line("shoe", price, 1, { collectionIds: ["shoes"] });
    expect(run({ lines: [shoes(5000), socks], codes: [code("S", d)] }).totals.productDiscountTotal).toBe(500);
    expect(run({ lines: [shoes(4999), socks], codes: [code("S", d)] }).rejected[0].reason).toBe("BXGY_PREREQ");
    expect(run({ lines: [shoes(10000), socks], codes: [code("S", d)] }).totals.productDiscountTotal).toBe(1000);
  });

  it("gift cards never count as prerequisites", () => {
    const d = bxgy({
      id: "g",
      customerBuysItemsType: "ALL",
      customerBuysQuantity: 1,
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_GETS", productId: "pb" }],
    });
    const r = run({ lines: [line("g", 5000, 2, { isGiftCard: true }), line("b", 1000, 1, { productId: "pb" })], codes: [code("G", d)] });
    expect(r.rejected[0].reason).toBe("BXGY_PREREQ");
  });

  it("compounds on a line already reduced by another product discount", () => {
    const pct = disc({ id: "pct", ...combinesAll });
    const d = bxgy({ id: "b1g1", customerBuysQuantity: 1, ...combinesAll });
    const r = run({ lines: [line("a", 1000, 2, inSale)], codes: [code("PCT", pct), code("B1G1", d)] });
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([200, 900]);
    expect(lineOf(r, "a")).toMatchObject({ productDiscount: 1100, discountedTotal: 900 });
    expectConsistent(r);
  });

  it("handles very large quantities", () => {
    const d = bxgy({ id: "big", customerBuysQuantity: 1 });
    const r = run({ lines: [line("a", 100, 1_000_000, inSale)], codes: [code("BIG", d)] });
    expect(r.totals.productDiscountTotal).toBe(50_000_000);
    expectConsistent(r);
  });
});

describe("shipping discounts", () => {
  const cart = [line("a", 5000)];

  it("allocates the full selected shipping price", () => {
    const r = run({ lines: cart, codes: [code("SHIP", freeShip({ id: "s" }))], context: { selectedShippingPrice: 1500 } });
    expect(r.applications[0]).toMatchObject({
      discountClass: "SHIPPING",
      targetType: "SHIPPING_LINE",
      targetSelection: "ALL",
      allocationMethod: "EACH",
      valueType: "PERCENTAGE",
      value: 10000,
      totalAllocated: 1500,
    });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: SHIPPING_TARGET, amount: 1500 }]);
    expect(r.totals).toMatchObject({ shippingDiscount: 1500, totalDiscounts: 1500, subtotal: 5000 });
    expectConsistent(r);
  });

  it("respects maximumShippingPrice (<=)", () => {
    const d = freeShip({ id: "s", maximumShippingPrice: 1500 });
    expect(run({ lines: cart, codes: [code("S", d)], context: { selectedShippingPrice: 1500 } }).totals.shippingDiscount).toBe(1500);
    const over = run({ lines: cart, codes: [code("S", d)], context: { selectedShippingPrice: 1501 } });
    expect(over.rejected).toEqual([]);
    expect(over.totals.shippingDiscount).toBe(0);
    expect(over.applications[0].totalAllocated).toBe(0);
    expect(over.allocations).toEqual([]);
  });

  it("is accepted before a shipping option is chosen", () => {
    const r = run({ lines: cart, codes: [code("S", freeShip({ id: "s" }))] });
    expect(r.rejected).toEqual([]);
    expect(r.applications[0].totalAllocated).toBe(0);
  });

  it("checks destination countries when the country is known", () => {
    const d = freeShip({ id: "s", destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["US", "CA"] });
    const ok = run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: "ca", selectedShippingPrice: 900 } });
    expect(ok.totals.shippingDiscount).toBe(900);
    expect(ok.applications[0].targetSelection).toBe("ENTITLED");
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: "DE" } }).rejected[0].reason).toBe("DESTINATION");
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: null } }).rejected).toEqual([]);
    const row = freeShip({ ...d, includeRestOfWorld: true });
    expect(run({ lines: cart, codes: [code("S", row)], context: { shippingCountryCode: "DE", shippingCountryIsRestOfWorld: true } }).rejected).toEqual([]);
  });

  it("minimum subtotal ignores gift-card lines", () => {
    const d = freeShip({ id: "s", minimumRequirementType: "SUBTOTAL", minimumSubtotal: 5000 });
    expect(run({ lines: [line("a", 5000)], codes: [code("S", d)] }).rejected).toEqual([]);
    const withGift = run({ lines: [line("a", 4000), line("g", 5000, 1, { isGiftCard: true })], codes: [code("S", d)] });
    expect(withGift.rejected[0].reason).toBe("MIN_SUBTOTAL");
  });

  it("a second combinable shipping discount has nothing left to allocate", () => {
    const first = freeShip({ id: "s1", ...combinesAll });
    const second = freeShip({ id: "s2", ...combinesAll });
    const r = run({ lines: cart, codes: [code("S1", first), code("S2", second)], context: { selectedShippingPrice: 700 } });
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([700, 0]);
    expect(r.totals.shippingDiscount).toBe(700);
  });
});

describe("application order", () => {
  it("is PRODUCT then ORDER then SHIPPING regardless of entry order", () => {
    const ship = freeShip({ id: "s", ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", ...combinesAll });
    const product = disc({ id: "p", ...combinesAll });
    const r = run({
      lines: [line("a", 1000), line("b", 2000)],
      codes: [code("S", ship), code("O", order), code("P", product)],
      context: { selectedShippingPrice: 500 },
    });
    expect(r.applications.map((a) => [a.index, a.discountClass])).toEqual([[0, "PRODUCT"], [1, "ORDER"], [2, "SHIPPING"]]);
    expect(r.totals).toEqual({
      subtotalBeforeDiscounts: 3000,
      productDiscountTotal: 300,
      orderDiscountTotal: 270,
      subtotal: 2430,
      shippingDiscount: 500,
      totalDiscounts: 1070,
    });
    expectConsistent(r);
  });
});

/** Deterministic PRNG (mulberry32) so property tests are reproducible. */
function prng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T,>(items: readonly T[]) => items[int(0, items.length - 1)];
  return { int, pick, bool: () => next() < 0.5 };
}

describe("properties", () => {
  it("random carts and discounts always produce consistent, exact allocations", () => {
    const r = prng(20260913);
    for (let iteration = 0; iteration < 400; iteration++) {
      const lines = Array.from({ length: r.int(0, 5) }, (_, i) =>
        line(`l${i}`, r.int(0, 5000), r.int(1, 6), { isGiftCard: r.int(0, 6) === 0, collectionIds: r.bool() ? ["sale"] : [] }),
      );
      const randomDiscount = (id: string): DiscountDefinition => {
        const flags = { combinesWithOrderDiscounts: r.bool(), combinesWithProductDiscounts: r.bool(), combinesWithShippingDiscounts: r.bool() };
        const value = r.bool()
          ? { valueType: "PERCENTAGE" as const, percentageBps: r.int(0, 10000), amount: null }
          : { valueType: "FIXED_AMOUNT" as const, percentageBps: null, amount: r.int(0, 8000) };
        const kind = r.int(0, 3);
        if (kind === 0) return disc({ id, ...flags, ...value, appliesOnEachItem: r.bool() });
        if (kind === 1) return disc({ id, discountClass: "ORDER", ...flags, ...value });
        if (kind === 2) return freeShip({ id, ...flags, maximumShippingPrice: r.bool() ? null : r.int(0, 2000) });
        return bxgy({ id, ...flags, ...value, customerBuysQuantity: r.int(1, 3), customerGetsQuantity: r.int(1, 2), usesPerOrderLimit: r.bool() ? null : r.int(1, 3) });
      };
      const codes = Array.from({ length: r.int(0, 3) }, (_, i) => code(`C${i}`, randomDiscount(`c${i}`)));
      const automatic = Array.from({ length: r.int(0, 3) }, (_, i) => ({ ...randomDiscount(`a${i}`), method: "AUTOMATIC" as const }));
      const shipping = r.bool() ? r.int(0, 3000) : null;
      const result = run({ lines, codes, automatic, context: { selectedShippingPrice: shipping } });

      expectConsistent(result);
      // the automatic list comes from an unordered DB query: its order must never matter
      expect(run({ lines, codes, automatic: [...automatic].reverse(), context: { selectedShippingPrice: shipping } })).toEqual(result);
      expect(result.totals.shippingDiscount).toBeLessThanOrEqual(shipping ?? 0);
      const ranks = result.applications.map((a) => ["PRODUCT", "ORDER", "SHIPPING"].indexOf(a.discountClass));
      expect(ranks).toEqual([...ranks].sort((x, y) => x - y));
      for (const l of lines.filter((x) => x.isGiftCard)) {
        expect(result.allocations.some((a) => a.target === l.id)).toBe(false);
      }
      for (let i = 0; i < result.applications.length; i++) {
        for (let j = i + 1; j < result.applications.length; j++) {
          const di = [...codes.map((c) => c.discount), ...automatic].find((d) => d?.id === result.applications[i].discountId)!;
          const dj = [...codes.map((c) => c.discount), ...automatic].find((d) => d?.id === result.applications[j].discountId)!;
          expect(canCombine(di, dj)).toBe(true);
        }
      }
      expect(result.rejected.length + result.applications.filter((a) => a.type === "DISCOUNT_CODE").length).toBe(codes.length);
    }
  });

  it("BXGY discount grows with usesPerOrderLimit and then plateaus", () => {
    const r = prng(7);
    for (let iteration = 0; iteration < 200; iteration++) {
      const byAmount = r.int(0, 3) === 0;
      const lines = Array.from({ length: r.int(1, 4) }, (_, i) =>
        line(`l${i}`, r.int(1, 50) * 100, r.int(1, 5), { productId: r.pick(["pa", "pb", "pc"]), collectionIds: r.bool() ? ["c"] : [] }),
      );
      const r2 = { x: r.int(1, 3), y: r.int(1, 2), amount: r.int(1, 30) * 100, buys: r.pick(["pa", "pb"]) };
      const make = (limit: number | null) =>
        bxgy({
          id: "x",
          customerBuysItemsType: "PRODUCTS",
          customerBuysValueType: byAmount ? "PURCHASE_AMOUNT" : "QUANTITY",
          customerBuysQuantity: byAmount ? null : r2.x,
          customerBuysAmount: byAmount ? r2.amount : null,
          customerGetsQuantity: r2.y,
          usesPerOrderLimit: limit,
          items: [{ role: "CUSTOMER_BUYS", productId: r2.buys }, { role: "CUSTOMER_GETS", collectionId: "c" }],
        });
      const discountAt = (limit: number | null) => run({ lines, codes: [code("X", make(limit))] }).totals.productDiscountTotal;
      const unlimited = discountAt(null);
      let previous = 0;
      for (let k = 1; k <= 25; k++) {
        const value = discountAt(k);
        expect(value).toBeGreaterThanOrEqual(previous);
        expect(value).toBeLessThanOrEqual(unlimited);
        previous = value;
      }
      expect(previous).toBe(unlimited);
    }
  });
});

// ───────────────────────── adversarial review ─────────────────────────

describe("review: BXGY never wastes or earns rewards through zero-priced units", () => {
  it("a free sample in the get set does not take the reward from a paid unit", () => {
    const r = run({ lines: [line("sample", 0, 1, inSale), line("a", 1000, 2, inSale)], codes: [code("B1G1", bxgy({ id: "x", customerBuysQuantity: 1 }))] });
    expect(r.rejected).toEqual([]);
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 1000 }]);
    expectConsistent(r);
  });

  it("a free sample is not a unit the customer buys", () => {
    const d = bxgy({ id: "x", customerBuysQuantity: 1, items: [{ role: "CUSTOMER_BUYS", collectionId: "all" }, { role: "CUSTOMER_GETS", collectionId: "sale" }] });
    const sample = line("sample", 0, 1, { collectionIds: ["all"] });
    const shirt = (quantity: number) => line("a", 1000, quantity, { collectionIds: ["all", "sale"] });
    expect(run({ lines: [sample, shirt(1)], codes: [code("X", d)] }).rejected).toEqual([{ code: "X", discountId: "x", reason: "BXGY_PREREQ" }]);
    const two = run({ lines: [sample, shirt(2)], codes: [code("X", d)] });
    expect(two.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 1000 }]);
    // same collection on both sides: one paid unit plus a sample is not "buy one, get one"
    expect(run({ lines: [line("s", 0, 1, inSale), line("b", 1000, 1, inSale)], codes: [code("B", bxgy({ id: "b", customerBuysQuantity: 1 }))] }).rejected[0].reason).toBe("BXGY_PREREQ");
  });

  it("purchase-amount offers reward a paid unit rather than a free one", () => {
    const d = bxgy({
      id: "spend",
      customerBuysItemsType: "COLLECTIONS",
      customerBuysValueType: "PURCHASE_AMOUNT",
      customerBuysQuantity: null,
      customerBuysAmount: 5000,
      customerGetsItemsType: "PRODUCTS",
      items: [{ role: "CUSTOMER_BUYS", collectionId: "shoes" }, { role: "CUSTOMER_GETS", productId: "socks" }],
    });
    const r = run({
      lines: [line("shoe", 5000, 1, { collectionIds: ["shoes"] }), line("free", 0, 1, { productId: "socks" }), line("paid", 500, 1, { productId: "socks" })],
      codes: [code("S", d)],
    });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "paid", amount: 500 }]);
  });
});

describe("review: automatic discount ties are independent of the caller's order", () => {
  it("equal-value automatic discounts resolve by id whatever order they arrive in", () => {
    const a = disc({ id: "0190a", method: "AUTOMATIC" });
    const b = disc({ id: "0190b", method: "AUTOMATIC" });
    const cart = [line("x", 1000)];
    expect(run({ lines: cart, automatic: [a, b] }).applications.map((x) => x.discountId)).toEqual(["0190a"]);
    expect(run({ lines: cart, automatic: [b, a] }).applications.map((x) => x.discountId)).toEqual(["0190a"]);
  });

  it("a higher value still beats a smaller id", () => {
    const small = disc({ id: "0001", method: "AUTOMATIC", percentageBps: 500 });
    const big = disc({ id: "0002", method: "AUTOMATIC", percentageBps: 600 });
    expect(run({ lines: [line("x", 1000)], automatic: [small, big] }).applications.map((x) => x.discountId)).toEqual(["0002"]);
  });
});

describe("review: identity for once-per-customer and customer-specific discounts", () => {
  const lines = [line("a", 5000)];

  it("a blank email or customer id is not an identity", () => {
    const once = disc({ id: "once", appliesOncePerCustomer: true });
    for (const context of [{ email: "   " }, { email: "" }, { customerId: "  " }, { customerId: " ", email: "\t" }]) {
      expect(run({ lines, codes: [code("ONCE", once)], context }).rejected).toEqual([{ code: "ONCE", discountId: "once", reason: "CUSTOMER_REQUIRED" }]);
    }
    const vip = disc({ id: "vip", customerSelectionType: "CUSTOMERS", customerIds: ["c1"] });
    expect(run({ lines, codes: [code("VIP", vip)], context: { customerId: "  " } }).rejected[0].reason).toBe("CUSTOMER_REQUIRED");
  });

  it("customer-specific discounts still check prior use", () => {
    const vipOnce = disc({ id: "v", customerSelectionType: "CUSTOMERS", customerIds: ["c1"], appliesOncePerCustomer: true });
    expect(run({ lines, codes: [code("V", vipOnce)], context: { customerId: "c1" } }).rejected).toEqual([]);
    expect(run({ lines, codes: [code("V", vipOnce)], context: { customerId: "c1", usedDiscountIds: ["v"] } }).rejected[0].reason).toBe("ALREADY_USED");
    expect(run({ lines, codes: [code("V", vipOnce)], context: { customerId: "c2" } }).rejected[0].reason).toBe("CUSTOMER_NOT_ELIGIBLE");
  });

  it("a usage count already past the limit is still USAGE_LIMIT_REACHED", () => {
    expect(run({ lines, codes: [code("L", disc({ id: "l", usageLimit: 5, usageCount: 9 }))] }).rejected[0].reason).toBe("USAGE_LIMIT_REACHED");
  });

  it("an automatic once-per-customer discount waits for an identity and disappears once used", () => {
    const auto = disc({ id: "auto", method: "AUTOMATIC", appliesOncePerCustomer: true });
    expect(run({ lines, automatic: [auto] }).applications).toEqual([]);
    expect(run({ lines, automatic: [auto], context: { email: "a@b.c" } }).applications).toHaveLength(1);
    expect(run({ lines, automatic: [auto], context: { email: "a@b.c", usedDiscountIds: ["auto"] } }).applications).toEqual([]);
    expect(run({ lines, automatic: [auto], context: { email: "a@b.c", usedDiscountIds: ["auto"] } }).rejected).toEqual([]);
  });
});

describe("review: invalid line totals never inflate a discount", () => {
  it("negative lines receive nothing and fixed amounts are never exceeded", () => {
    const fixed = disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 400, ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 300, ...combinesAll });
    const r = run({ lines: [line("a", 1000), line("neg", -500)], codes: [code("F", fixed), code("O", order)] });
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([400, 300]);
    expect(r.allocations.map((a) => a.target)).toEqual(["a", "a"]);
    const byQty = run({ lines: [line("a", 1000), line("negq", 500, -1)], codes: [code("F", fixed)] });
    expect(byQty.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 400 }]);
    const pct = run({ lines: [line("a", 1000), line("neg", -500)], codes: [code("O", disc({ id: "o", discountClass: "ORDER" }))] });
    expect(pct.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 100 }]);
  });

  it("zero-quantity lines receive nothing from any kind of discount", () => {
    const perItem = disc({ id: "e", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 100, appliesOnEachItem: true, ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 250, ...combinesAll });
    const b = bxgy({ id: "b", customerBuysQuantity: 1, ...combinesAll });
    const r = run({ lines: [line("z", 700, 0, inSale), line("a", 1000, 2, inSale)], codes: [code("E", perItem), code("O", order), code("B", b)] });
    expect(r.allocations.some((a) => a.target === "z")).toBe(false);
    expect(lineOf(r, "z")).toEqual({ lineId: "z", originalTotal: 0, productDiscount: 0, discountedTotal: 0, orderDiscountAllocated: 0 });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["e", 200], ["b", 900], ["o", 250]]);
    expectConsistent(r);
  });
});

describe("review: rounding and caps", () => {
  it("a fixed amount across lines already reduced by a percentage still sums exactly", () => {
    const pct = disc({ id: "p", percentageBps: 3333, customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "p-a" }], ...combinesAll });
    const fixed = disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 1001, ...combinesAll });
    const r = run({ lines: [line("a", 997, 3), line("b", 331, 7), line("c", 1)], codes: [code("P", pct), code("F", fixed)] });
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([997, 1001]);
    expectConsistent(r);
  });

  it("an order discount larger than what product discounts left takes only the remainder, later ones get nothing", () => {
    const product = disc({ id: "p", percentageBps: 5000, ...combinesAll });
    const bigOrder = disc({ id: "o1", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 5000, ...combinesAll });
    const pctOrder = disc({ id: "o2", discountClass: "ORDER", ...combinesAll });
    const r = run({ lines: [line("a", 1000), line("b", 999)], codes: [code("P", product), code("O1", bigOrder), code("O2", pctOrder)] });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["p", 1000], ["o1", 999], ["o2", 0]]);
    expect(r.totals.subtotal).toBe(0);
    expectConsistent(r);
  });

  it("appliesOnEachItem does not change a percentage (EACH either way)", () => {
    const cart = [line("a", 333, 3), line("b", 125, 2)];
    const plain = run({ lines: cart, codes: [code("P", disc({ id: "p", percentageBps: 1500 }))] });
    const each = run({ lines: cart, codes: [code("P", disc({ id: "p", percentageBps: 1500, appliesOnEachItem: true }))] });
    expect(each.allocations).toEqual(plain.allocations);
    expect(each.applications[0].allocationMethod).toBe("EACH");
  });

  it("an order-level fixed amount is taken once and spread ACROSS even if flagged per item", () => {
    const d = disc({ id: "o", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 100, appliesOnEachItem: true });
    const r = run({ lines: [line("a", 1000, 3), line("b", 1000, 2)], codes: [code("O", d)] });
    expect(r.applications[0]).toMatchObject({ allocationMethod: "ACROSS", totalAllocated: 100 });
    expectConsistent(r);
  });

  it("a fixed amount per item hits only entitled lines, never gift cards", () => {
    const d = disc({ id: "e", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 150, appliesOnEachItem: true });
    const r = run({ lines: [line("a", 1000, 2), line("g", 5000, 1, { isGiftCard: true }), line("b", 100, 3)], codes: [code("E", d)] });
    expect(r.allocations.map((a) => [a.target, a.amount])).toEqual([["a", 300], ["b", 300]]);
    expectConsistent(r);
  });

  it("within a class, codes apply before automatic discounts, each on what is left", () => {
    const fixed = disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 500, ...combinesAll });
    const auto = disc({ id: "auto", method: "AUTOMATIC", ...combinesAll });
    const r = run({ lines: [line("a", 2000)], codes: [code("F", fixed)], automatic: [auto] });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["f", 500], ["auto", 150]]);
  });
});

describe("review: minimum requirements", () => {
  it("minimum quantity counts entitled, non-gift-card lines only", () => {
    const d = (min: number) =>
      disc({ id: "q", customerGetsItemsType: "PRODUCTS", items: [{ role: "CUSTOMER_GETS", productId: "shirt" }], minimumRequirementType: "QUANTITY", minimumQuantity: min });
    const cart = [line("a", 1000, 2, { productId: "shirt" }), line("b", 500, 5), line("g", 2500, 3, { isGiftCard: true, productId: "shirt" })];
    expect(run({ lines: cart, codes: [code("Q", d(2))] }).rejected).toEqual([]);
    expect(run({ lines: cart, codes: [code("Q", d(3))] }).rejected[0].reason).toBe("MIN_QUANTITY");
  });

  it("a BXGY minimum is measured on the customer-buys lines, not the rewarded ones", () => {
    const d = (min: number) =>
      bxgy({
        id: "m",
        customerBuysItemsType: "PRODUCTS",
        customerBuysQuantity: 1,
        customerGetsItemsType: "PRODUCTS",
        items: [{ role: "CUSTOMER_BUYS", productId: "pa" }, { role: "CUSTOMER_GETS", productId: "pb" }],
        minimumRequirementType: "SUBTOTAL",
        minimumSubtotal: min,
      });
    const cart = [line("a", 2000, 1, { productId: "pa" }), line("b", 5000, 1, { productId: "pb" })];
    expect(run({ lines: cart, codes: [code("M", d(2000))] }).rejected).toEqual([]);
    expect(run({ lines: cart, codes: [code("M", d(2001))] }).rejected[0].reason).toBe("MIN_SUBTOTAL");
  });

  it("minimums are measured before other discounts, so a product code never voids a combinable order code", () => {
    const pct = disc({ id: "p", percentageBps: 5000, ...combinesAll });
    const order = disc({ id: "o", discountClass: "ORDER", minimumRequirementType: "SUBTOTAL", minimumSubtotal: 1000, ...combinesAll });
    const r = run({ lines: [line("a", 1000)], codes: [code("P", pct), code("O", order)] });
    expect(r.rejected).toEqual([]);
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([500, 50]);
  });
});

describe("review: buy X get Y", () => {
  const spend = (o: Partial<DiscountDefinition> = {}) =>
    bxgy({
      id: "s",
      customerBuysValueType: "PURCHASE_AMOUNT",
      customerBuysQuantity: null,
      customerBuysAmount: 5000,
      items: [{ role: "CUSTOMER_BUYS", collectionId: "x" }, { role: "CUSTOMER_GETS", collectionId: "x" }],
      ...o,
    });
  const inX = { collectionIds: ["x"] };

  it("purchase amount: a rewarded unit that is also bought does not count toward the amount", () => {
    expect(run({ lines: [line("a", 5000, 1, inX), line("b", 1000, 1, inX)], codes: [code("S", spend())] }).allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 1000 }]);
    expect(run({ lines: [line("a", 4500, 1, inX), line("b", 1000, 1, inX)], codes: [code("S", spend())] }).rejected[0].reason).toBe("BXGY_PREREQ");
  });

  it("purchase amount: repeats per multiple while leaving enough paid, capped by usesPerOrderLimit", () => {
    const cart = [line("a", 20000, 1, inX), line("b", 1000, 5, inX)];
    expect(run({ lines: cart, codes: [code("S", spend())] }).allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 4000 }]);
    expect(run({ lines: cart, codes: [code("S", spend({ usesPerOrderLimit: 1 }))] }).allocations).toEqual([{ applicationIndex: 0, target: "b", amount: 1000 }]);
  });

  it("the customer needs the full get quantity in the cart (DiscountOnQuantity semantics)", () => {
    const d = bxgy({
      id: "g2",
      customerBuysItemsType: "PRODUCTS",
      customerBuysQuantity: 1,
      customerGetsItemsType: "PRODUCTS",
      customerGetsQuantity: 2,
      items: [{ role: "CUSTOMER_BUYS", productId: "shirt" }, { role: "CUSTOMER_GETS", productId: "socks" }],
    });
    const shirt = line("s", 3000, 1, { productId: "shirt" });
    expect(run({ lines: [shirt, line("k", 500, 1, { productId: "socks" })], codes: [code("G", d)] }).rejected[0].reason).toBe("BXGY_PREREQ");
    expect(run({ lines: [shirt, line("k", 500, 2, { productId: "socks" })], codes: [code("G", d)] }).totals.productDiscountTotal).toBe(1000);
  });

  it("gift cards in the get collection are never rewarded nor counted", () => {
    const r = run({ lines: [line("g", 100, 5, { isGiftCard: true, collectionIds: ["sale"] }), line("a", 1000, 3, inSale)], codes: [code("X", bxgy({ id: "x" }))] });
    expect(r.allocations).toEqual([{ applicationIndex: 0, target: "a", amount: 1000 }]);
  });

  /** Exhaustive oracle: most sets first, then the cheapest rewards; zero-priced units neither bought nor rewarded. */
  function oracle(units: { price: number; buys: boolean; gets: boolean }[], byAmount: boolean, perSet: number, getQty: number, limit: number): number | null {
    const paid = units.filter((u) => u.price > 0);
    let best: { sets: number; value: number } | null = null;
    for (let mask = 1; mask < 1 << paid.length; mask++) {
      const rewards = paid.filter((_, k) => mask & (1 << k));
      if (rewards.some((u) => !u.gets) || rewards.length % getQty !== 0) continue;
      const sets = rewards.length / getQty;
      if (sets > limit) continue;
      const bought = paid.filter((u, k) => u.buys && !(mask & (1 << k)));
      if ((byAmount ? bought.reduce((s, u) => s + u.price, 0) : bought.length) < sets * perSet) continue;
      const value = rewards.reduce((s, u) => s + u.price, 0);
      if (!best || sets > best.sets || (sets === best.sets && value < best.value)) best = { sets, value };
    }
    return best?.value ?? null;
  }

  it("matches an exhaustive search for the most sets and the cheapest rewards", () => {
    const r = prng(424242);
    for (let iteration = 0; iteration < 400; iteration++) {
      const byAmount = r.int(0, 2) === 0;
      const lines = Array.from({ length: r.int(1, 4) }, (_, i) =>
        line(`l${i}`, r.pick([0, 300, 500, 500, 800, 1200]), r.int(0, 3), { productId: r.pick(["pa", "pb"]), collectionIds: r.bool() ? ["c"] : [] }),
      );
      const perSet = byAmount ? r.pick([500, 1000, 1500]) : r.int(1, 3);
      const getQty = r.int(1, 2);
      const limit = r.bool() ? null : r.int(1, 3);
      const buysProduct = r.bool();
      const d = bxgy({
        id: "o",
        customerBuysItemsType: buysProduct ? "PRODUCTS" : "COLLECTIONS",
        customerBuysValueType: byAmount ? "PURCHASE_AMOUNT" : "QUANTITY",
        customerBuysQuantity: byAmount ? null : perSet,
        customerBuysAmount: byAmount ? perSet : null,
        customerGetsQuantity: getQty,
        usesPerOrderLimit: limit,
        items: [buysProduct ? { role: "CUSTOMER_BUYS", productId: "pa" } : { role: "CUSTOMER_BUYS", collectionId: "c" }, { role: "CUSTOMER_GETS", collectionId: "c" }],
      });
      const units = lines.flatMap((l) =>
        Array.from({ length: l.quantity }, () => ({ price: l.unitPrice, buys: buysProduct ? l.productId === "pa" : l.collectionIds.includes("c"), gets: l.collectionIds.includes("c") })),
      );
      const expected = oracle(units, byAmount, perSet, getQty, limit ?? Number.POSITIVE_INFINITY);
      const result = run({ lines, codes: [code("O", d)] });
      expectConsistent(result);
      if (expected === null) expect(result.applications).toEqual([]);
      else expect(result.totals.productDiscountTotal).toBe(expected);
    }
  });
});

describe("review: free shipping", () => {
  const cart = [line("a", 5000)];

  it("a maximumShippingPrice of 0 only covers free rates", () => {
    const d = freeShip({ id: "s", maximumShippingPrice: 0 });
    expect(run({ lines: cart, codes: [code("S", d)], context: { selectedShippingPrice: 1 } }).totals.shippingDiscount).toBe(0);
    expect(run({ lines: cart, codes: [code("S", d)], context: { selectedShippingPrice: 0 } }).allocations).toEqual([]);
  });

  it("compares destination countries ignoring case and whitespace on both sides", () => {
    const d = freeShip({ id: "s", destinationSelectionType: "COUNTRIES", destinationCountryCodes: [" us", "ca "] });
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: " US ", selectedShippingPrice: 700 } }).totals.shippingDiscount).toBe(700);
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: "   " } }).rejected).toEqual([]);
  });

  it("includeRestOfWorld needs the caller to flag the destination as rest-of-world", () => {
    const d = freeShip({ id: "s", destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["US"], includeRestOfWorld: true });
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: "DE" } }).rejected[0].reason).toBe("DESTINATION");
    expect(run({ lines: cart, codes: [code("S", d)], context: { shippingCountryCode: "DE", shippingCountryIsRestOfWorld: false } }).rejected[0].reason).toBe("DESTINATION");
  });

  // "free shipping to Britain, and overseas too" — the flag is read off the store's own zones, so
  // "rest of the world" here means exactly what the delivery engine means by it
  it("covers a rest-of-world country but not one the store has a zone for", () => {
    const profiles = [
      {
        id: "p-general",
        isDefault: true,
        locationGroups: [
          {
            id: "g-general",
            locationIds: ["L1"],
            zones: [
              { id: "z-us", position: 0, countries: [{ countryCode: "US", restOfWorld: false, provinceCodes: [] }], methodDefinitions: [] },
              { id: "z-gb", position: 1, countries: [{ countryCode: "GB", restOfWorld: false, provinceCodes: [] }], methodDefinitions: [] },
              { id: "z-row", position: 2, countries: [{ countryCode: null, restOfWorld: true, provinceCodes: [] }], methodDefinitions: [] },
            ],
          },
        ],
      },
    ];
    const at = (countryCode: string) => ({
      shippingCountryCode: countryCode,
      shippingCountryIsRestOfWorld: destinationIsRestOfWorld(profiles, { countryCode, provinceCode: null }),
      selectedShippingPrice: 1200,
    });
    const overseas = freeShip({ id: "s", destinationSelectionType: "COUNTRIES", destinationCountryCodes: ["GB"], includeRestOfWorld: true });
    const gbOnly = freeShip({ ...overseas, includeRestOfWorld: false });

    expect(run({ lines: cart, codes: [code("S", overseas)], context: at("GB") }).totals.shippingDiscount).toBe(1200);
    expect(run({ lines: cart, codes: [code("S", overseas)], context: at("JP") }).totals.shippingDiscount).toBe(1200);
    expect(run({ lines: cart, codes: [code("S", overseas)], context: at("US") }).rejected[0].reason).toBe("DESTINATION");
    expect(run({ lines: cart, codes: [code("S", gbOnly)], context: at("JP") }).rejected[0].reason).toBe("DESTINATION");
    expect(run({ lines: cart, codes: [code("S", gbOnly)], context: at("GB") }).totals.shippingDiscount).toBe(1200);
  });

  it("an automatic free shipping that the entered code does not combine with is dropped", () => {
    const productCode = disc({ id: "p", combinesWithOrderDiscounts: true, combinesWithProductDiscounts: true });
    const autoShip = freeShip({ id: "ship", method: "AUTOMATIC", ...combinesAll });
    const r = run({ lines: cart, codes: [code("P", productCode)], automatic: [autoShip], context: { selectedShippingPrice: 900 } });
    expect(r.applications.map((a) => a.discountId)).toEqual(["p"]);
    expect(r.totals.shippingDiscount).toBe(0);
  });
});

describe("review: combinations", () => {
  const FLAGS = Array.from({ length: 8 }, (_, m) => ({
    combinesWithProductDiscounts: Boolean(m & 1),
    combinesWithOrderDiscounts: Boolean(m & 2),
    combinesWithShippingDiscounts: Boolean(m & 4),
  }));
  type Flags = (typeof FLAGS)[number];
  const KINDS: { cls: "PRODUCT" | "ORDER" | "SHIPPING"; make: (id: string, f: Flags) => DiscountDefinition }[] = [
    { cls: "PRODUCT", make: (id, f) => disc({ id, ...f }) },
    { cls: "PRODUCT", make: (id, f) => bxgy({ id, ...f }) },
    { cls: "ORDER", make: (id, f) => disc({ id, discountClass: "ORDER", ...f }) },
    { cls: "SHIPPING", make: (id, f) => freeShip({ id, ...f }) },
  ];
  const allows = (f: Flags, cls: string) => (cls === "PRODUCT" ? f.combinesWithProductDiscounts : cls === "ORDER" ? f.combinesWithOrderDiscounts : f.combinesWithShippingDiscounts);
  const cart = [line("a", 1000, 3, inSale), line("b", 2000, 1, inSale)];

  it("two codes coexist iff each allows the other's class, whichever is entered first", () => {
    for (const ka of KINDS)
      for (const fa of FLAGS)
        for (const kb of KINDS)
          for (const fb of FLAGS) {
            const a = ka.make("a", fa);
            const b = kb.make("b", fb);
            const expected = allows(fa, kb.cls) && allows(fb, ka.cls);
            expect(canCombine(a, b)).toBe(expected);
            expect(canCombine(b, a)).toBe(expected);
            for (const [first, second] of [[a, b], [b, a]]) {
              const r = run({ lines: cart, codes: [code(first.id.toUpperCase(), first), code(second.id.toUpperCase(), second)], context: { selectedShippingPrice: 500 } });
              expect(r.applications.map((x) => x.discountId).sort()).toEqual(expected ? ["a", "b"] : [first.id]);
              expect(r.rejected).toEqual(expected ? [] : [{ code: second.id.toUpperCase(), discountId: second.id, reason: "NOT_COMBINABLE" }]);
            }
          }
  });

  it("an automatic discount joins an entered code iff they are mutually combinable; the code always stays", () => {
    for (const ka of KINDS)
      for (const fa of FLAGS)
        for (const kb of KINDS)
          for (const fb of FLAGS) {
            const a = ka.make("a", fa);
            const b = { ...kb.make("b", fb), method: "AUTOMATIC" as const };
            const r = run({ lines: cart, codes: [code("A", a)], automatic: [b], context: { selectedShippingPrice: 500 } });
            expect(r.applications.map((x) => x.discountId).sort()).toEqual(allows(fa, kb.cls) && allows(fb, ka.cls) ? ["a", "b"] : ["a"]);
            expect(r.rejected).toEqual([]);
          }
  });

  it("the class comes from the type, whatever discountClass says", () => {
    // as PRODUCT (its type) it combines with a product-only discount; read as ORDER it would not
    const mislabelled = bxgy({ id: "b", discountClass: "ORDER", combinesWithProductDiscounts: true });
    const productOnly = disc({ id: "p", combinesWithProductDiscounts: true });
    expect(canCombine(mislabelled, productOnly)).toBe(true);
    const r = run({ lines: [line("a", 1000, 3, inSale)], codes: [code("B", mislabelled)] });
    expect(r.applications[0].discountClass).toBe("PRODUCT");
  });

  it("a discount is applied at most once even when it also arrives as an automatic discount", () => {
    const d = disc({ id: "dup", ...combinesAll });
    const r = run({ lines: [line("a", 1000)], codes: [code("DUP", d)], automatic: [{ ...d, method: "AUTOMATIC" }, { ...d, method: "AUTOMATIC" }] });
    expect(r.applications.map((a) => [a.discountId, a.type])).toEqual([["dup", "DISCOUNT_CODE"]]);
    expect(r.totals.productDiscountTotal).toBe(100);
    const autoTwice = run({ lines: [line("a", 1000)], automatic: [{ ...d, method: "AUTOMATIC" }, { ...d, method: "AUTOMATIC" }] });
    expect(autoTwice.applications).toHaveLength(1);
  });
});

describe("review: date window for automatic discounts", () => {
  const cart = [line("a", 1000)];
  const auto = (o: Partial<DiscountDefinition>) => disc({ id: "a", method: "AUTOMATIC", ...o });

  it("startsAt is inclusive and endsAt exclusive, also for automatic discounts", () => {
    expect(run({ lines: cart, automatic: [auto({ startsAt: NOW })] }).applications).toHaveLength(1);
    expect(run({ lines: cart, automatic: [auto({ startsAt: new Date(NOW.getTime() + 1) })] }).applications).toHaveLength(0);
    expect(run({ lines: cart, automatic: [auto({ endsAt: NOW })] }).applications).toHaveLength(0);
    expect(run({ lines: cart, automatic: [auto({ endsAt: new Date(NOW.getTime() + 1) })] }).applications).toHaveLength(1);
    expect(run({ lines: cart, automatic: [auto({ startsAt: NOW, endsAt: NOW })] }).applications).toHaveLength(0);
  });
});

describe("review: determinism", () => {
  function deepFreeze<T>(value: T): T {
    if (value && typeof value === "object" && !(value instanceof Date)) {
      Object.values(value).forEach(deepFreeze);
      Object.freeze(value);
    }
    return value;
  }

  it("does not mutate its input and returns the same result twice", () => {
    const input = deepFreeze({
      lines: [line("a", 1000, 3, inSale), line("b", 499, 2, inSale), line("g", 2500, 1, { isGiftCard: true })],
      codes: [code("B", bxgy({ id: "b", customerBuysQuantity: 1, ...combinesAll })), code("F", disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 777, ...combinesAll }))],
      automatic: [disc({ id: "o", method: "AUTOMATIC", discountClass: "ORDER", ...combinesAll }), freeShip({ id: "s", method: "AUTOMATIC", ...combinesAll })],
      context: { now: NOW, customerId: null, email: null, usedDiscountIds: [] as string[], shippingCountryCode: "US", selectedShippingPrice: 900 },
    });
    const first = evaluateDiscounts(input);
    expect(evaluateDiscounts(input)).toEqual(first);
    expectConsistent(first);
  });
});

// ───────────────────────── adversarial review 2 ─────────────────────────

describe("review 2: per-unit discounts after a BXGY reward stay on their own units", () => {
  const perItem = (o: Partial<DiscountDefinition> & { id: string }) =>
    disc({ valueType: "FIXED_AMOUNT", percentageBps: null, amount: 300, appliesOnEachItem: true, ...combinesAll, ...o });
  const b1g1 = (id: string, o: Partial<DiscountDefinition> = {}) => bxgy({ id, customerBuysQuantity: 1, ...combinesAll, ...o });

  it("$3 off each item takes $3 from the paid unit only, not $6 because the free unit had nothing left", () => {
    const cart = [line("a", 1000, 2, inSale)];
    const bogoFirst = run({ lines: cart, codes: [code("B", b1g1("b")), code("E", perItem({ id: "e" }))] });
    expect(bogoFirst.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["b", 1000], ["e", 300]]);
    expect(lineOf(bogoFirst, "a").discountedTotal).toBe(700);
    expectConsistent(bogoFirst);
    // same two discounts entered the other way round: same price for the buyer
    const perItemFirst = run({ lines: cart, codes: [code("E", perItem({ id: "e" })), code("B", b1g1("b"))] });
    expect(perItemFirst.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["e", 600], ["b", 700]]);
    expect(lineOf(perItemFirst, "a").discountedTotal).toBe(700);
  });

  it("a second overlapping BXGY cannot re-reward a unit that is already free by moving its value onto a paid unit", () => {
    for (const quantity of [2, 3]) {
      const r = run({ lines: [line("a", 1000, quantity, inSale)], codes: [code("A", b1g1("a")), code("B", b1g1("b"))] });
      expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["a", 1000], ["b", 0]]);
      expect(lineOf(r, "a").discountedTotal).toBe(1000 * (quantity - 1));
      expectConsistent(r);
    }
    const fixedEach = run({ lines: [line("a", 1000, 2, inSale)], codes: [code("A", b1g1("a")), code("B", b1g1("b", { valueType: "FIXED_AMOUNT", percentageBps: null, amount: 500 }))] });
    expect(fixedEach.applications.map((a) => a.totalAllocated)).toEqual([1000, 0]);
  });

  it("a partial BXGY reward compounds on the rewarded unit itself", () => {
    // 50% off the reward twice: the reward unit goes 1000 → 500 → 250, the paid unit keeps its price
    const half = (id: string) => b1g1(id, { percentageBps: 5000 });
    const r = run({ lines: [line("a", 1000, 2, inSale)], codes: [code("A", half("a")), code("B", half("b"))] });
    expect(r.applications.map((a) => a.totalAllocated)).toEqual([500, 250]);
    expect(lineOf(r, "a").discountedTotal).toBe(1250);
    expectConsistent(r);
  });

  it("percentage and split-across discounts after a BXGY keep treating the line's remaining value proportionally", () => {
    const pct = disc({ id: "p", ...combinesAll });
    const across = disc({ id: "f", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 900, ...combinesAll });
    const r = run({ lines: [line("a", 1000, 2, inSale), line("b", 2000)], codes: [code("B", b1g1("bx")), code("P", pct), code("F", across)] });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["bx", 1000], ["p", 300], ["f", 900]]);
    expect(allocationsOf(r, 2).map((a) => [a.target, a.amount])).toEqual([["a", 300], ["b", 600]]);
    expectConsistent(r);
  });

  it("a 100% BXGY and a fixed amount per item give the same price in either order (random carts)", () => {
    const g = prng(9001);
    for (let iteration = 0; iteration < 300; iteration++) {
      const lines = Array.from({ length: g.int(1, 4) }, (_, i) => line(`l${i}`, g.pick([0, 150, 400, 400, 900]), g.int(1, 5), { collectionIds: g.bool() ? ["sale"] : [] }));
      const b = bxgy({ id: "b", customerBuysQuantity: g.int(1, 2), customerGetsQuantity: g.int(1, 2), usesPerOrderLimit: g.bool() ? null : g.int(1, 2), ...combinesAll });
      const e = perItem({ id: "e", amount: g.pick([100, 300, 1000]), customerGetsItemsType: g.bool() ? "ALL" : "COLLECTIONS", items: [{ role: "CUSTOMER_GETS", collectionId: "sale" }] });
      const one = run({ lines, codes: [code("B", b), code("E", e)] });
      const two = run({ lines, codes: [code("E", e), code("B", b)] });
      expectConsistent(one);
      expectConsistent(two);
      expect(two.lines).toEqual(one.lines);
    }
  });
});

describe("review 2: a purchase-amount BXGY without an amount still needs a purchase", () => {
  it("a missing or zero customerBuysAmount counts as one minor unit, so one paid unit is always bought", () => {
    for (const customerBuysAmount of [null, 0]) {
      const d = bxgy({ id: "s", customerBuysValueType: "PURCHASE_AMOUNT", customerBuysQuantity: null, customerBuysAmount });
      const r = run({ lines: [line("a", 1000, 3, inSale)], codes: [code("S", d)] });
      expect(r.totals.productDiscountTotal).toBe(2000);
      expect(lineOf(r, "a").discountedTotal).toBe(1000);
      expectConsistent(r);
    }
  });
});

describe("review 2: automatic discounts are ranked by what they add to the entered codes", () => {
  it("an automatic free shipping made redundant by a free-shipping code does not knock out an automatic percentage", () => {
    const codeShip = freeShip({ id: "code-ship", ...combinesAll });
    const autoShip = freeShip({ id: "auto-ship", method: "AUTOMATIC", combinesWithShippingDiscounts: true });
    const autoPct = disc({ id: "auto-pct", method: "AUTOMATIC", ...combinesAll });
    const r = run({ lines: [line("a", 5000)], codes: [code("FREESHIP", codeShip)], automatic: [autoShip, autoPct], context: { selectedShippingPrice: 800 } });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["auto-pct", 500], ["code-ship", 800]]);
    expect(r.totals).toMatchObject({ productDiscountTotal: 500, shippingDiscount: 800 });
    expectConsistent(r);
    // without the code the automatic free shipping is worth more than the percentage and wins as before
    const alone = run({ lines: [line("a", 5000)], automatic: [autoShip, autoPct], context: { selectedShippingPrice: 800 } });
    expect(alone.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["auto-ship", 800]]);
  });

  it("an automatic order discount with nothing left after an order code does not knock out automatic free shipping", () => {
    const big = disc({ id: "big", discountClass: "ORDER", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 5000, ...combinesAll });
    const autoOrder = disc({ id: "auto-order", method: "AUTOMATIC", discountClass: "ORDER", combinesWithOrderDiscounts: true });
    const autoShip = freeShip({ id: "auto-ship", method: "AUTOMATIC", ...combinesAll });
    const r = run({ lines: [line("a", 4000)], codes: [code("BIG", big)], automatic: [autoOrder, autoShip], context: { selectedShippingPrice: 300 } });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["big", 4000], ["auto-ship", 300]]);
    expectConsistent(r);
  });

  it("automatic discounts are valued on the lines a product code already reduced", () => {
    // code: 50% off shirts. Automatic A: 40% off shirts. Automatic B: 15% off the order. A refuses order discounts, so only one of them applies.
    // Alone: A = 400 > B = 300. After the code: A = 40% of 500 = 200 < B = 15% of (500 + 1000) = 225, so B gives the buyer more.
    const onShirts = { customerGetsItemsType: "PRODUCTS" as const, items: [{ role: "CUSTOMER_GETS" as const, productId: "shirt" }] };
    const codeHalf = disc({ id: "half", percentageBps: 5000, ...onShirts, ...combinesAll });
    const autoA = disc({ id: "auto-a", method: "AUTOMATIC", percentageBps: 4000, ...onShirts, combinesWithProductDiscounts: true });
    const autoB = disc({ id: "auto-b", method: "AUTOMATIC", discountClass: "ORDER", percentageBps: 1500, combinesWithProductDiscounts: true });
    expect(canCombine(autoA, autoB)).toBe(false);
    const r = run({ lines: [line("s", 1000, 1, { productId: "shirt" }), line("o", 1000)], codes: [code("HALF", codeHalf)], automatic: [autoA, autoB] });
    expect(r.applications.map((a) => [a.discountId, a.totalAllocated])).toEqual([["half", 500], ["auto-b", 225]]);
    expectConsistent(r);
  });
});
