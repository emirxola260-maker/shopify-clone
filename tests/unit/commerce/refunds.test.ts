import { describe, expect, it } from "vitest";
import {
  cumulativeShare,
  distributeRefundAcrossTransactions,
  suggestRefund,
  type RefundOrderState,
  type RefundableLineItem,
  type RefundableShippingLine,
  type RefundRequest,
} from "@/lib/commerce/refunds";

/** Build a line item with sensible defaults (nothing refunded yet). */
function line(overrides: Partial<RefundableLineItem> & { id: string }): RefundableLineItem {
  const quantity = overrides.quantity ?? 1;
  const refundedQuantity = overrides.refundedQuantity ?? 0;
  return {
    quantity,
    refundedQuantity,
    currentQuantity: overrides.currentQuantity ?? quantity - refundedQuantity,
    discountedTotal: 0,
    taxLines: [],
    orderLevelAllocations: [],
    ...overrides,
  };
}

/** Build a shipping line with defaults (nothing refunded yet). */
function ship(overrides: Partial<RefundableShippingLine> & { id: string }): RefundableShippingLine {
  return { currentDiscountedPrice: 0, taxLines: [], alreadyRefunded: 0, ...overrides };
}

/** Build an order money state; received defaults to "plenty" so the cap does not interfere. */
function order(overrides: Partial<RefundOrderState> = {}): RefundOrderState {
  return { lineItems: [], shippingLines: [], totalReceived: 1_000_000_000, totalRefunded: 0, ...overrides };
}

/** Exact round-half-up reference using BigInt, independent of the implementation. */
function refRound(value: bigint, num: bigint, den: bigint): bigint {
  const n = BigInt(2) * value * num + den;
  const d = BigInt(2) * den;
  const q = n / d;
  return n % d !== BigInt(0) && n < BigInt(0) ? q - BigInt(1) : q;
}

describe("cumulativeShare", () => {
  it("is round(total*(already+q)/Q) − round(total*already/Q)", () => {
    expect(cumulativeShare(1000, 0, 1, 3)).toBe(333);
    expect(cumulativeShare(1000, 1, 1, 3)).toBe(334);
    expect(cumulativeShare(1000, 2, 1, 3)).toBe(333);
  });

  it("returns 0 for zero quantity, zero total or a zero base", () => {
    expect(cumulativeShare(1000, 0, 0, 3)).toBe(0);
    expect(cumulativeShare(0, 0, 3, 3)).toBe(0);
    expect(cumulativeShare(1000, 0, 0, 0)).toBe(0);
  });

  it("rounds exact halves up", () => {
    expect(cumulativeShare(1, 0, 1, 2)).toBe(1); // 0.5 → 1
    expect(cumulativeShare(1, 1, 1, 2)).toBe(0); // 1 − 1
    expect(cumulativeShare(5, 0, 1, 2)).toBe(3); // 2.5 → 3
  });

  it("successive partial shares always add up exactly to the total", () => {
    for (const total of [0, 1, 2, 7, 99, 100, 101, 999, 1000, 12345, 1_000_001]) {
      for (const Q of [1, 2, 3, 4, 6, 7, 11, 13]) {
        // refund one unit at a time
        let sumOnes = 0;
        for (let already = 0; already < Q; already++) sumOnes += cumulativeShare(total, already, 1, Q);
        expect(sumOnes).toBe(total);
        // refund in uneven chunks: 1, 2, 3, ...
        let sumChunks = 0;
        let already = 0;
        for (let chunk = 1; already < Q; chunk++) {
          const q = Math.min(chunk, Q - already);
          sumChunks += cumulativeShare(total, already, q, Q);
          already += q;
        }
        expect(sumChunks).toBe(total);
      }
    }
  });

  it("stays exact for amounts and quantities beyond 2^53 intermediate products", () => {
    const total = 987_654_321_987; // ~9.9 billion in major units
    const Q = 1_000_000;
    const got = cumulativeShare(total, 123_456, 333_333, Q);
    const want =
      refRound(BigInt(total), BigInt(123_456 + 333_333), BigInt(Q)) - refRound(BigInt(total), BigInt(123_456), BigInt(Q));
    expect(got).toBe(Number(want));
    const parts = [333_333, 333_333, 333_334];
    let already = 0;
    let sum = 0;
    for (const q of parts) {
      sum += cumulativeShare(total, already, q, Q);
      already += q;
    }
    expect(sum).toBe(total);
  });
});

describe("suggestRefund — line items", () => {
  it("refunds a whole line with its tax", () => {
    const o = order({
      lineItems: [line({ id: "a", quantity: 2, discountedTotal: 2000, taxLines: [{ price: 400 }] })],
    });
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 2 }] });
    expect(s.errors).toEqual([]);
    expect(s.lineItems).toEqual([
      {
        lineItemId: "a",
        quantity: 2,
        discountedSubtotal: 2000,
        orderLevelDiscount: 0,
        subtotal: 2000,
        price: 1000,
        totalTax: 400,
        allocations: [],
      },
    ]);
    expect(s.subtotal).toBe(2000);
    expect(s.tax).toBe(400);
    expect(s.total).toBe(2400);
  });

  it("uses cumulative proration so three one-unit refunds add up to the line exactly", () => {
    const base = { id: "a", quantity: 3, discountedTotal: 1000, taxLines: [{ price: 200 }] };
    const r1 = suggestRefund(order({ lineItems: [line({ ...base, refundedQuantity: 0 })] }), {
      refundLineItems: [{ lineItemId: "a", quantity: 1 }],
    });
    const r2 = suggestRefund(order({ lineItems: [line({ ...base, refundedQuantity: 1 })] }), {
      refundLineItems: [{ lineItemId: "a", quantity: 1 }],
    });
    const r3 = suggestRefund(order({ lineItems: [line({ ...base, refundedQuantity: 2 })] }), {
      refundLineItems: [{ lineItemId: "a", quantity: 1 }],
    });
    expect([r1.subtotal, r2.subtotal, r3.subtotal]).toEqual([333, 334, 333]);
    expect([r1.tax, r2.tax, r3.tax]).toEqual([67, 66, 67]);
    expect(r1.subtotal + r2.subtotal + r3.subtotal).toBe(1000);
    expect(r1.tax + r2.tax + r3.tax).toBe(200);
  });

  it("prorates each tax line separately", () => {
    const o = order({
      lineItems: [
        line({ id: "a", quantity: 3, discountedTotal: 999, taxLines: [{ price: 50 }, { price: 70 }] }),
      ],
    });
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    // round(50/3)=17, round(70/3)=23
    expect(s.lineItems[0].totalTax).toBe(40);
  });

  it("subtracts the prorated ORDER-level allocations and reports the updated refundedAmount", () => {
    const li = line({
      id: "a",
      quantity: 3,
      discountedTotal: 900,
      orderLevelAllocations: [{ applicationIndex: 1, allocatedAmount: 90, refundedAmount: 0 }],
    });
    const first = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    expect(first.lineItems[0]).toMatchObject({
      discountedSubtotal: 300,
      orderLevelDiscount: 30,
      subtotal: 270,
      price: 270,
      allocations: [{ applicationIndex: 1, amount: 30, refundedAmount: 30 }],
    });
    expect(first.orderLevelDiscount).toBe(30);

    const after = line({
      ...li,
      refundedQuantity: 1,
      currentQuantity: 2,
      orderLevelAllocations: [{ applicationIndex: 1, allocatedAmount: 90, refundedAmount: 30 }],
    });
    const rest = suggestRefund(order({ lineItems: [after] }), { refundLineItems: [{ lineItemId: "a", quantity: 2 }] });
    expect(rest.lineItems[0]).toMatchObject({
      discountedSubtotal: 600,
      orderLevelDiscount: 60,
      subtotal: 540,
      price: 270,
      allocations: [{ applicationIndex: 1, amount: 60, refundedAmount: 90 }],
    });
  });

  it("prorates several allocations and returns them in application order", () => {
    const li = line({
      id: "a",
      quantity: 4,
      discountedTotal: 1000,
      orderLevelAllocations: [
        { applicationIndex: 3, allocatedAmount: 11, refundedAmount: 0 },
        { applicationIndex: 2, allocatedAmount: 101, refundedAmount: 0 },
      ],
    });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    // round(101/4)=25, round(11/4)=3
    expect(s.lineItems[0].allocations).toEqual([
      { applicationIndex: 2, amount: 25, refundedAmount: 25 },
      { applicationIndex: 3, amount: 3, refundedAmount: 3 },
    ]);
    expect(s.lineItems[0].subtotal).toBe(250 - 28);
  });

  it("catches up on an allocation's outstanding amount on the final units", () => {
    // refundedAmount lags behind the cumulative target (e.g. an earlier refund was capped)
    const li = line({
      id: "a",
      quantity: 2,
      refundedQuantity: 1,
      discountedTotal: 1000,
      orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 100, refundedAmount: 20 }],
    });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    expect(s.lineItems[0].allocations).toEqual([{ applicationIndex: 0, amount: 80, refundedAmount: 100 }]);
    expect(s.lineItems[0].subtotal).toBe(500 - 80);
  });

  it("never lets an order-level share push a line subtotal below zero", () => {
    // tiny per-unit amounts: line share for unit 2 rounds to 0 while the discount share rounds to 1
    const li = line({
      id: "a",
      quantity: 4,
      refundedQuantity: 1,
      discountedTotal: 2,
      orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 1, refundedAmount: 0 }],
    });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    expect(s.lineItems[0]).toMatchObject({
      discountedSubtotal: 0,
      orderLevelDiscount: 0,
      subtotal: 0,
      allocations: [{ applicationIndex: 0, amount: 0, refundedAmount: 0 }],
    });
    // the deferred cent is picked up by the last refund
    const last = suggestRefund(
      order({
        lineItems: [
          line({
            ...li,
            refundedQuantity: 2,
            currentQuantity: 2,
            orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 1, refundedAmount: 0 }],
          }),
        ],
      }),
      { refundLineItems: [{ lineItemId: "a", quantity: 2 }] },
    );
    expect(last.lineItems[0].allocations).toEqual([{ applicationIndex: 0, amount: 1, refundedAmount: 1 }]);
    expect(last.lineItems[0].subtotal).toBe(0);
  });

  it("successive partial refunds with an order discount sum to discountedTotal − allocation", () => {
    const Q = 7;
    const discountedTotal = 12_345;
    const allocatedAmount = 1_234;
    let refundedAmount = 0;
    let already = 0;
    let subtotal = 0;
    for (const q of [2, 1, 3, 1]) {
      const li = line({
        id: "a",
        quantity: Q,
        refundedQuantity: already,
        discountedTotal,
        orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount, refundedAmount }],
      });
      const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: q }] });
      expect(s.errors).toEqual([]);
      subtotal += s.lineItems[0].subtotal;
      refundedAmount = s.lineItems[0].allocations[0].refundedAmount;
      already += q;
    }
    expect(already).toBe(Q);
    expect(refundedAmount).toBe(allocatedAmount);
    expect(subtotal).toBe(discountedTotal - allocatedAmount);
  });

  it("rounds the unit price half-up from the subtotal", () => {
    const o = order({ lineItems: [line({ id: "a", quantity: 3, discountedTotal: 1001 })] });
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 3 }] });
    expect(s.lineItems[0].subtotal).toBe(1001);
    expect(s.lineItems[0].price).toBe(334); // 333.67
  });

  it("handles a free (zero-priced) line", () => {
    const o = order({ lineItems: [line({ id: "a", quantity: 5, discountedTotal: 0 })] });
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 5 }] });
    expect(s.errors).toEqual([]);
    expect(s.lineItems[0]).toMatchObject({ subtotal: 0, price: 0, totalTax: 0 });
    expect(s.total).toBe(0);
  });

  it("does not mutate the order input", () => {
    const allocation = { applicationIndex: 0, allocatedAmount: 90, refundedAmount: 0 };
    const li = line({ id: "a", quantity: 3, discountedTotal: 900, orderLevelAllocations: [allocation] });
    const o = order({ lineItems: [li] });
    const snapshot = JSON.stringify(o);
    suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 3 }] });
    expect(JSON.stringify(o)).toBe(snapshot);
    expect(allocation.refundedAmount).toBe(0);
  });

  it("handles large quantities exactly", () => {
    const Q = 2_000_000;
    const discountedTotal = 7_999_999_999_989;
    const li = line({ id: "a", quantity: Q, refundedQuantity: 1_234_567, discountedTotal, taxLines: [{ price: 1_600_000_000_001 }] });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 765_433 }] });
    expect(s.errors).toEqual([]);
    const expected = BigInt(discountedTotal) - refRound(BigInt(discountedTotal), BigInt(1_234_567), BigInt(Q));
    expect(s.lineItems[0].subtotal).toBe(Number(expected));
  });

  it("skips zero-quantity lines without an error", () => {
    const o = order({
      lineItems: [line({ id: "a", quantity: 1, discountedTotal: 500 }), line({ id: "b", quantity: 1, discountedTotal: 700 })],
    });
    const s = suggestRefund(o, {
      refundLineItems: [
        { lineItemId: "a", quantity: 0 },
        { lineItemId: "b", quantity: 1 },
      ],
    });
    expect(s.errors).toEqual([]);
    expect(s.lineItems.map((l) => l.lineItemId)).toEqual(["b"]);
    expect(s.subtotal).toBe(700);
  });

  it("returns an all-zero suggestion for an empty request", () => {
    const s = suggestRefund(order({ lineItems: [line({ id: "a", discountedTotal: 100 })] }), { refundLineItems: [] });
    expect(s).toMatchObject({ lineItems: [], subtotal: 0, tax: 0, total: 0, orderLevelDiscount: 0, errors: [] });
    expect(s.shipping).toEqual({ lines: [], subtotal: 0, tax: 0, maximumRefundable: 0 });
  });
});

describe("suggestRefund — validation", () => {
  const o = order({
    lineItems: [
      line({ id: "a", quantity: 3, refundedQuantity: 1, discountedTotal: 900 }),
      line({ id: "b", quantity: 1, discountedTotal: 100 }),
    ],
  });

  it("accepts a quantity equal to the remaining quantity (boundary)", () => {
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 2 }] });
    expect(s.errors).toEqual([]);
    expect(s.subtotal).toBe(600);
  });

  it("rejects a quantity above currentQuantity", () => {
    const s = suggestRefund(o, { refundLineItems: [{ lineItemId: "a", quantity: 3 }] });
    expect(s.errors).toEqual([
      expect.objectContaining({ code: "QUANTITY_EXCEEDS_REFUNDABLE", field: "refundLineItems", index: 0, lineItemId: "a" }),
    ]);
    expect(s.lineItems).toEqual([]);
    expect(s.subtotal).toBe(0);
  });

  it("uses the stricter of currentQuantity and quantity − refundedQuantity", () => {
    const inconsistent = order({ lineItems: [line({ id: "a", quantity: 3, refundedQuantity: 2, currentQuantity: 3, discountedTotal: 900 })] });
    const s = suggestRefund(inconsistent, { refundLineItems: [{ lineItemId: "a", quantity: 2 }] });
    expect(s.errors.map((e) => e.code)).toEqual(["QUANTITY_EXCEEDS_REFUNDABLE"]);
  });

  it("rejects negative and non-integer quantities", () => {
    const s = suggestRefund(o, {
      refundLineItems: [
        { lineItemId: "a", quantity: -1 },
        { lineItemId: "b", quantity: 0.5 },
      ],
    });
    expect(s.errors.map((e) => e.code)).toEqual(["NEGATIVE_QUANTITY", "NON_INTEGER_QUANTITY"]);
    expect(s.errors.map((e) => e.index)).toEqual([0, 1]);
  });

  it("rejects unknown and duplicate line items but still prices the valid ones", () => {
    const s = suggestRefund(o, {
      refundLineItems: [
        { lineItemId: "zzz", quantity: 1 },
        { lineItemId: "b", quantity: 1 },
        { lineItemId: "b", quantity: 1 },
      ],
    });
    expect(s.errors.map((e) => [e.code, e.index])).toEqual([
      ["UNKNOWN_LINE_ITEM", 0],
      ["DUPLICATE_LINE_ITEM", 2],
    ]);
    expect(s.lineItems.map((l) => l.lineItemId)).toEqual(["b"]);
    expect(s.subtotal).toBe(100);
  });

  it("throws on non-integer money in the order state (programmer error)", () => {
    const bad = order({ lineItems: [line({ id: "a", discountedTotal: 10.5 })] });
    expect(() => suggestRefund(bad, { refundLineItems: [{ lineItemId: "a", quantity: 1 }] })).toThrow(TypeError);
    expect(() => suggestRefund(order({ totalReceived: 1.25 }), { refundLineItems: [] })).toThrow(TypeError);
  });
});

describe("suggestRefund — shipping", () => {
  const taxed = ship({ id: "s1", currentDiscountedPrice: 1000, taxLines: [{ price: 200, ratePpm: 200_000 }] });

  it("refunds the remaining shipping and its tax on fullRefund", () => {
    const s = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping: { fullRefund: true } });
    expect(s.errors).toEqual([]);
    expect(s.shipping).toEqual({
      lines: [{ shippingLineId: "s1", subtotal: 1000, tax: 200 }],
      subtotal: 1000,
      tax: 200,
      maximumRefundable: 1000,
    });
    expect(s.total).toBe(1200);
  });

  it("refunds a custom amount with proportional tax", () => {
    const s = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping: { amount: 500 } });
    expect(s.shipping.lines).toEqual([{ shippingLineId: "s1", subtotal: 500, tax: 100 }]);
  });

  it("partial shipping refunds never refund more tax than was charged", () => {
    let current = 1000;
    let already = 0;
    let taxSum = 0;
    let subSum = 0;
    for (const step of [{ amount: 333 }, { amount: 333 }, { fullRefund: true as const }]) {
      const sl = ship({ id: "s1", currentDiscountedPrice: current, alreadyRefunded: already, taxLines: [{ price: 200, ratePpm: 200_000 }] });
      const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: step });
      expect(s.errors).toEqual([]);
      subSum += s.shipping.subtotal;
      taxSum += s.shipping.tax;
      current -= s.shipping.subtotal;
      already += s.shipping.subtotal;
    }
    expect(subSum).toBe(1000);
    expect(taxSum).toBe(200);
  });

  it("accepts an amount equal to the remaining shipping (boundary)", () => {
    const sl = ship({ id: "s1", currentDiscountedPrice: 400, alreadyRefunded: 600, taxLines: [{ price: 200, ratePpm: 200_000 }] });
    const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: { amount: 400 } });
    expect(s.errors).toEqual([]);
    expect(s.shipping.lines).toEqual([{ shippingLineId: "s1", subtotal: 400, tax: 80 }]);
  });

  it("rejects a shipping amount above the remaining shipping", () => {
    const sl = ship({ id: "s1", currentDiscountedPrice: 400, alreadyRefunded: 600 });
    const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: { amount: 401 } });
    expect(s.errors).toEqual([expect.objectContaining({ code: "SHIPPING_EXCEEDS_REFUNDABLE", field: "shipping" })]);
    expect(s.shipping).toEqual({ lines: [], subtotal: 0, tax: 0, maximumRefundable: 400 });
  });

  it("rejects negative and non-integer shipping amounts", () => {
    const a = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping: { amount: -1 } });
    expect(a.errors.map((e) => e.code)).toEqual(["NEGATIVE_SHIPPING_AMOUNT"]);
    const b = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping: { amount: 1.5 } });
    expect(b.errors.map((e) => e.code)).toEqual(["NON_INTEGER_SHIPPING_AMOUNT"]);
  });

  it("treats a zero amount, null and a missing shipping request as no shipping refund", () => {
    for (const shipping of [{ amount: 0 }, null, undefined]) {
      const s = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping });
      expect(s.errors).toEqual([]);
      expect(s.shipping).toEqual({ lines: [], subtotal: 0, tax: 0, maximumRefundable: 1000 });
    }
  });

  it("honours Shopify's { fullRefund: false, amount } shape and ignores { fullRefund: false } alone", () => {
    const withAmount = suggestRefund(order({ shippingLines: [taxed] }), {
      refundLineItems: [],
      shipping: { fullRefund: false, amount: 250 },
    });
    expect(withAmount.shipping.lines).toEqual([{ shippingLineId: "s1", subtotal: 250, tax: 50 }]);
    const bare = suggestRefund(order({ shippingLines: [taxed] }), { refundLineItems: [], shipping: { fullRefund: false } });
    expect(bare.errors).toEqual([]);
    expect(bare.shipping.subtotal).toBe(0);
  });

  it("returns nothing for a fullRefund on already-refunded shipping", () => {
    const sl = ship({ id: "s1", currentDiscountedPrice: 0, alreadyRefunded: 1000, taxLines: [{ price: 200, ratePpm: 200_000 }] });
    const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: { fullRefund: true } });
    expect(s.errors).toEqual([]);
    expect(s.shipping).toEqual({ lines: [], subtotal: 0, tax: 0, maximumRefundable: 0 });
  });

  it("refunds no tax on untaxed shipping", () => {
    const sl = ship({ id: "s1", currentDiscountedPrice: 1000 });
    const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: { amount: 250 } });
    expect(s.shipping.lines).toEqual([{ shippingLineId: "s1", subtotal: 250, tax: 0 }]);
  });

  it("splits an amount across several shipping lines by their remaining price", () => {
    const s = suggestRefund(
      order({
        shippingLines: [
          ship({ id: "s1", currentDiscountedPrice: 600, taxLines: [{ price: 60, ratePpm: 100_000 }] }),
          ship({ id: "s2", currentDiscountedPrice: 400 }),
        ],
      }),
      { refundLineItems: [], shipping: { amount: 500 } },
    );
    expect(s.shipping.lines).toEqual([
      { shippingLineId: "s1", subtotal: 300, tax: 30 },
      { shippingLineId: "s2", subtotal: 200, tax: 0 },
    ]);
    expect(s.shipping.maximumRefundable).toBe(1000);
  });

  it("refunds every shipping line on fullRefund", () => {
    const s = suggestRefund(
      order({ shippingLines: [ship({ id: "s1", currentDiscountedPrice: 600 }), ship({ id: "s2", currentDiscountedPrice: 400 })] }),
      { refundLineItems: [], shipping: { fullRefund: true } },
    );
    expect(s.shipping.subtotal).toBe(1000);
    expect(s.shipping.lines.map((l) => l.shippingLineId)).toEqual(["s1", "s2"]);
  });
});

describe("suggestRefund — totals", () => {
  const o = order({
    lineItems: [line({ id: "a", quantity: 2, discountedTotal: 2000, taxLines: [{ price: 400 }] })],
    shippingLines: [ship({ id: "s1", currentDiscountedPrice: 500, taxLines: [{ price: 100, ratePpm: 200_000 }] })],
  });
  const request: RefundRequest = { refundLineItems: [{ lineItemId: "a", quantity: 2 }], shipping: { fullRefund: true } };

  it("sums lines and shipping into subtotal, tax and total", () => {
    const s = suggestRefund(o, request);
    expect(s.subtotal).toBe(2500);
    expect(s.tax).toBe(500);
    expect(s.uncappedTotal).toBe(3000);
    expect(s.total).toBe(3000);
    expect(s.maxRefundable).toBe(1_000_000_000);
  });

  it("caps the total at totalReceived − totalRefunded", () => {
    const s = suggestRefund({ ...o, totalReceived: 3000, totalRefunded: 800 }, request);
    expect(s.maxRefundable).toBe(2200);
    expect(s.uncappedTotal).toBe(3000);
    expect(s.total).toBe(2200);
  });

  it("does not cap when subtotal + tax equals maxRefundable exactly (boundary)", () => {
    const s = suggestRefund({ ...o, totalReceived: 3000, totalRefunded: 0 }, request);
    expect(s.total).toBe(3000);
  });

  it("clamps maxRefundable at zero when nothing was received", () => {
    const s = suggestRefund({ ...o, totalReceived: 0, totalRefunded: 0 }, request);
    expect(s.maxRefundable).toBe(0);
    expect(s.total).toBe(0);
    const over = suggestRefund({ ...o, totalReceived: 100, totalRefunded: 150 }, request);
    expect(over.maxRefundable).toBe(0);
  });

  it("does not add included tax on a taxes-included order", () => {
    const s = suggestRefund({ ...o, taxesIncluded: true }, request);
    expect(s.subtotal).toBe(2500);
    expect(s.tax).toBe(500);
    expect(s.uncappedTotal).toBe(2500);
    expect(s.total).toBe(2500);
  });
});

describe("distributeRefundAcrossTransactions", () => {
  it("fills from a single parent", () => {
    expect(distributeRefundAcrossTransactions(500, [{ id: "t1", gateway: "stripe", refundableAmount: 1000 }])).toEqual({
      transactions: [{ parentTransactionId: "t1", gateway: "stripe", amount: 500 }],
      allocated: 500,
      shortfall: 0,
    });
  });

  it("uses the most recent capture first when no dates are given (later in the list = newer)", () => {
    const d = distributeRefundAcrossTransactions(1200, [
      { id: "old", gateway: "stripe", refundableAmount: 1000 },
      { id: "new", gateway: "manual", refundableAmount: 1000 },
    ]);
    expect(d.transactions).toEqual([
      { parentTransactionId: "new", gateway: "manual", amount: 1000 },
      { parentTransactionId: "old", gateway: "stripe", amount: 200 },
    ]);
    expect(d.shortfall).toBe(0);
  });

  it("orders by processedAt descending when dates are given", () => {
    const d = distributeRefundAcrossTransactions(1500, [
      { id: "b", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("2026-01-02T00:00:00Z") },
      { id: "c", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("2026-01-01T00:00:00Z") },
      { id: "a", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("2026-01-03T00:00:00Z") },
    ]);
    expect(d.transactions.map((t) => [t.parentTransactionId, t.amount])).toEqual([
      ["a", 1000],
      ["b", 500],
    ]);
  });

  it("refunds gift-card parents in full first, then stripe/manual ones (Shopify's suggested split)", () => {
    // Shopify Help Center, "Refunding orders": the suggestion tries to refund the gift card in full first.
    const d = distributeRefundAcrossTransactions(1500, [
      { id: "card", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("2026-02-01T00:00:00Z") },
      { id: "gc", gateway: "gift_card", refundableAmount: 1000, processedAt: new Date("2026-01-01T00:00:00Z") },
    ]);
    expect(d.transactions).toEqual([
      { parentTransactionId: "gc", gateway: "gift_card", amount: 1000 },
      { parentTransactionId: "card", gateway: "stripe", amount: 500 },
    ]);
  });

  it("sends a partial refund smaller than the gift card entirely to the gift card", () => {
    const d = distributeRefundAcrossTransactions(300, [
      { id: "card", gateway: "stripe", refundableAmount: 5000 },
      { id: "gc", gateway: "gift_card", refundableAmount: 400 },
      { id: "cash", gateway: "manual", refundableAmount: 5000 },
    ]);
    expect(d.transactions).toEqual([{ parentTransactionId: "gc", gateway: "gift_card", amount: 300 }]);
  });

  it("uses a gift card that was already partly refunded only up to what is left on it", () => {
    const d = distributeRefundAcrossTransactions(700, [
      { id: "card", gateway: "stripe", refundableAmount: 5000 },
      { id: "gc", gateway: "gift_card", refundableAmount: 250 },
    ]);
    expect(d.transactions).toEqual([
      { parentTransactionId: "gc", gateway: "gift_card", amount: 250 },
      { parentTransactionId: "card", gateway: "stripe", amount: 450 },
    ]);
  });

  it("reports a shortfall when the parents cannot cover the amount", () => {
    const d = distributeRefundAcrossTransactions(2500, [
      { id: "t1", gateway: "stripe", refundableAmount: 1000 },
      { id: "t2", gateway: "gift_card", refundableAmount: 700 },
    ]);
    expect(d.allocated).toBe(1700);
    expect(d.shortfall).toBe(800);
    expect(d.transactions.reduce((a, t) => a + t.amount, 0)).toBe(1700);
  });

  it("covers an amount equal to the total refundable exactly (boundary)", () => {
    const d = distributeRefundAcrossTransactions(1700, [
      { id: "t1", gateway: "stripe", refundableAmount: 1000 },
      { id: "t2", gateway: "manual", refundableAmount: 700 },
    ]);
    expect(d.shortfall).toBe(0);
    expect(d.allocated).toBe(1700);
  });

  it("skips parents with nothing left to refund", () => {
    const d = distributeRefundAcrossTransactions(300, [
      { id: "t1", gateway: "stripe", refundableAmount: 400 },
      { id: "t2", gateway: "stripe", refundableAmount: 0 },
      { id: "t3", gateway: "stripe", refundableAmount: -5 },
    ]);
    expect(d.transactions).toEqual([{ parentTransactionId: "t1", gateway: "stripe", amount: 300 }]);
  });

  it("returns nothing for a zero amount or no parents", () => {
    expect(distributeRefundAcrossTransactions(0, [{ id: "t1", gateway: "stripe", refundableAmount: 400 }])).toEqual({
      transactions: [],
      allocated: 0,
      shortfall: 0,
    });
    expect(distributeRefundAcrossTransactions(250, [])).toEqual({ transactions: [], allocated: 0, shortfall: 250 });
  });

  it("throws on a negative or non-integer amount", () => {
    expect(() => distributeRefundAcrossTransactions(-1, [])).toThrow(RangeError);
    expect(() => distributeRefundAcrossTransactions(1.5, [])).toThrow(RangeError);
    expect(() => distributeRefundAcrossTransactions(1, [{ id: "t", gateway: "stripe", refundableAmount: 0.5 }])).toThrow(TypeError);
  });
});

// ---------------------------------------------------------------------------
// Adversarial review: invariants across successive partial refunds and corrupt order state
// ---------------------------------------------------------------------------

/** Deterministic PRNG (LCG) so the property tests are reproducible without Math.random. */
function prng(seed: number): (lo: number, hi: number) => number {
  let s = seed;
  return (lo, hi) => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return lo + Math.floor((s / 0x7fffffff) * (hi - lo + 1));
  };
}

/** Refund one line in the given chunks, feeding each result back as the next order state. */
function refundInChunks(discountedTotal: number, allocated: number[], Q: number, chunks: number[]) {
  let already = 0;
  let refunded = allocated.map(() => 0);
  const subtotals: number[] = [];
  for (const q of chunks) {
    const li = line({
      id: "a",
      quantity: Q,
      refundedQuantity: already,
      discountedTotal,
      orderLevelAllocations: allocated.map((allocatedAmount, i) => ({
        applicationIndex: i,
        allocatedAmount,
        refundedAmount: refunded[i],
      })),
    });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: q }] });
    expect(s.errors).toEqual([]);
    subtotals.push(s.lineItems[0].subtotal);
    refunded = s.lineItems[0].allocations.map((a) => a.refundedAmount);
    already += q;
  }
  return { subtotals, refunded };
}

describe("suggestRefund — several ORDER-class allocations across partial refunds", () => {
  it("never refunds money for a line two order discounts made free (unit-by-unit refunds)", () => {
    // $10 × 3, two "$5 off the order" discounts (automatic + code) allocated 500 + 500 to this line.
    // Per-allocation rounding alone gives subtotals 0, 1, 0: one cent the customer never paid,
    // and the second allocation stuck at 499/500 forever.
    const { subtotals, refunded } = refundInChunks(1000, [500, 500], 3, [1, 1, 1]);
    expect(subtotals).toEqual([0, 0, 0]);
    expect(refunded).toEqual([500, 500]);
  });

  it("restores every allocation and refunds exactly the net line amount (three discounts, one cent paid)", () => {
    const { subtotals, refunded } = refundInChunks(5358, [2759, 1929, 669], 5, [1, 1, 1, 1, 1]);
    expect(subtotals.reduce((a, b) => a + b, 0)).toBe(1);
    expect(refunded).toEqual([2759, 1929, 669]);
  });

  it("keeps the spec's per-allocation formula when the line has money left to cover the rounding", () => {
    // realistic line: nothing is clamped, so parts are exactly round(A·(already+q)/Q) − refundedAmount
    const li = line({
      id: "a",
      quantity: 3,
      refundedQuantity: 1,
      discountedTotal: 3000,
      orderLevelAllocations: [
        { applicationIndex: 0, allocatedAmount: 500, refundedAmount: 167 },
        { applicationIndex: 1, allocatedAmount: 250, refundedAmount: 83 },
      ],
    });
    const s = suggestRefund(order({ lineItems: [li] }), { refundLineItems: [{ lineItemId: "a", quantity: 1 }] });
    // round(500·2/3)=333 → 166; round(250·2/3)=167 → 84
    expect(s.lineItems[0].allocations).toEqual([
      { applicationIndex: 0, amount: 166, refundedAmount: 333 },
      { applicationIndex: 1, amount: 84, refundedAmount: 167 },
    ]);
    expect(s.lineItems[0].subtotal).toBe(1000 - 250);
  });

  it("property: subtotals are never negative, never exceed the net paid, and telescope exactly", () => {
    const r = prng(20260913);
    for (let iter = 0; iter < 3000; iter++) {
      const Q = r(1, 12);
      const discountedTotal = r(0, 1) === 0 ? r(0, 30) : r(0, 50_000);
      const n = r(1, 4);
      const allocated: number[] = [];
      let left = discountedTotal;
      for (let i = 0; i < n; i++) {
        const a = r(0, left);
        allocated.push(a);
        left -= a;
      }
      // bias toward (nearly) fully discounted lines, where rounding slop matters most
      if (r(0, 2) > 0) allocated[n - 1] += Math.max(0, left - r(0, 3 * Q));
      const net = discountedTotal - allocated.reduce((a, b) => a + b, 0);
      const chunks: number[] = [];
      for (let rem = Q; rem > 0; ) {
        const q = r(1, rem);
        chunks.push(q);
        rem -= q;
      }
      const { subtotals, refunded } = refundInChunks(discountedTotal, allocated, Q, chunks);
      let cumulative = 0;
      for (const sub of subtotals) {
        expect(sub).toBeGreaterThanOrEqual(0);
        cumulative += sub;
        expect(cumulative).toBeLessThanOrEqual(net);
      }
      expect(cumulative).toBe(net);
      expect(refunded).toEqual(allocated);
    }
  });
});

describe("suggestRefund — property: tax telescopes across mixed line and shipping refunds", () => {
  it("line tax and shipping tax add up to the stored tax, each step non-negative", () => {
    const r = prng(42);
    for (let iter = 0; iter < 500; iter++) {
      const Q = r(1, 9);
      const lineTax = r(0, 5000);
      const shipPrice = r(0, 3000);
      const shipTax = r(0, 600);
      let already = 0;
      let shipLeft = shipPrice;
      let taxSum = 0;
      let shipSum = 0;
      while (already < Q || shipLeft > 0) {
        const q = already < Q ? r(1, Q - already) : 0;
        const amount = shipLeft > 0 ? r(0, shipLeft) : 0;
        const last = already + q === Q;
        const s = suggestRefund(
          order({
            lineItems: [line({ id: "a", quantity: Q, refundedQuantity: already, discountedTotal: 10_000, taxLines: [{ price: lineTax }] })],
            shippingLines: [
              ship({ id: "s", currentDiscountedPrice: shipLeft, alreadyRefunded: shipPrice - shipLeft, taxLines: [{ price: shipTax }] }),
            ],
          }),
          { refundLineItems: q > 0 ? [{ lineItemId: "a", quantity: q }] : [], shipping: last ? { fullRefund: true } : { amount } },
        );
        expect(s.errors).toEqual([]);
        expect(s.tax).toBeGreaterThanOrEqual(0);
        taxSum += s.tax;
        shipSum += s.shipping.subtotal;
        shipLeft -= s.shipping.subtotal;
        already += q;
      }
      expect(shipSum).toBe(shipPrice);
      expect(taxSum).toBe(lineTax + (shipPrice > 0 ? shipTax : 0));
    }
  });
});

describe("suggestRefund — corrupt order state is rejected, never silently over-refunded", () => {
  const li = (overrides: Partial<RefundableLineItem>) =>
    order({ lineItems: [line({ id: "a", quantity: 2, discountedTotal: 1000, taxLines: [{ price: 200 }], ...overrides })] });
  const req: RefundRequest = { refundLineItems: [{ lineItemId: "a", quantity: 1 }] };

  it("throws on a negative refundedQuantity (would let 3 units of a 2-unit line be refunded at 150%)", () => {
    const bad = li({ refundedQuantity: -1, currentQuantity: 3 });
    expect(() => suggestRefund(bad, { refundLineItems: [{ lineItemId: "a", quantity: 3 }] })).toThrow(RangeError);
  });

  it("throws on negative quantity counters", () => {
    expect(() => suggestRefund(li({ quantity: -1, currentQuantity: 0 }), req)).toThrow(RangeError);
    expect(() => suggestRefund(li({ currentQuantity: -1 }), req)).toThrow(RangeError);
  });

  it("throws on a negative allocation refundedAmount or allocatedAmount", () => {
    const negRefunded = li({ orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 100, refundedAmount: -50 }] });
    expect(() => suggestRefund(negRefunded, req)).toThrow(RangeError);
    const negAllocated = li({ orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: -1, refundedAmount: 0 }] });
    expect(() => suggestRefund(negAllocated, req)).toThrow(RangeError);
  });

  it("throws on negative line money (discountedTotal, tax)", () => {
    expect(() => suggestRefund(li({ discountedTotal: -1000 }), req)).toThrow(RangeError);
    expect(() => suggestRefund(li({ taxLines: [{ price: -5 }] }), req)).toThrow(RangeError);
  });

  it("throws on a negative shipping alreadyRefunded (would refund more shipping tax than was charged)", () => {
    const bad = order({ shippingLines: [ship({ id: "s", currentDiscountedPrice: 1000, alreadyRefunded: -100, taxLines: [{ price: 200 }] })] });
    expect(() => suggestRefund(bad, { refundLineItems: [], shipping: { fullRefund: true } })).toThrow(RangeError);
    const badTax = order({ shippingLines: [ship({ id: "s", currentDiscountedPrice: 1000, taxLines: [{ price: -1 }] })] });
    expect(() => suggestRefund(badTax, { refundLineItems: [], shipping: { fullRefund: true } })).toThrow(RangeError);
  });

  it("throws on negative payment aggregates (a negative totalRefunded would lift the cap above totalReceived)", () => {
    expect(() => suggestRefund(order({ totalReceived: 500, totalRefunded: -500 }), { refundLineItems: [] })).toThrow(RangeError);
    expect(() => suggestRefund(order({ totalReceived: -1 }), { refundLineItems: [] })).toThrow(RangeError);
  });

  it("still accepts refundedQuantity above quantity by refunding nothing more", () => {
    const s = suggestRefund(li({ refundedQuantity: 3, currentQuantity: 0 }), req);
    expect(s.errors.map((e) => e.code)).toEqual(["QUANTITY_EXCEEDS_REFUNDABLE"]);
  });
});

describe("adversarial review — boundary hardening", () => {
  it("only a literal fullRefund: true refunds all shipping (an unparsed form string never does)", () => {
    const o = order({ shippingLines: [ship({ id: "s1", currentDiscountedPrice: 1000, taxLines: [{ price: 200 }] })] });
    const loose = { fullRefund: "false" } as unknown as RefundRequest["shipping"];
    const s = suggestRefund(o, { refundLineItems: [], shipping: loose });
    expect(s.shipping.subtotal).toBe(0);
    expect(s.total).toBe(0);
  });

  it("cumulativeShare refuses to share more units than exist or negative units", () => {
    expect(() => cumulativeShare(1000, 0, 5, 3)).toThrow(RangeError); // would return 1667 > total
    expect(() => cumulativeShare(1000, 2, 2, 3)).toThrow(RangeError);
    expect(() => cumulativeShare(1000, -1, 1, 3)).toThrow(RangeError);
    expect(() => cumulativeShare(1000, 0, -1, 3)).toThrow(RangeError);
    expect(cumulativeShare(1000, 3, 0, 3)).toBe(0); // nothing more to share at the end
    expect(cumulativeShare(1000, 2, 1, 3)).toBe(333); // boundary: already + q == Q
  });
});

describe("adversarial review — end-to-end merchant scenario", () => {
  // 3 × $25 tee, $5 PRODUCT discount → discountedTotal 7000; 10% ORDER discount → allocation 700;
  // 20% VAT on 6300 → 1260; shipping $5 with 20% VAT → 500 + 100. Customer paid 7000 − 700 + 1260 + 600 = 8160.
  const state = (refundedQuantity: number, refundedAmount: number, shipLeft: number): RefundOrderState => ({
    lineItems: [
      line({
        id: "tee",
        quantity: 3,
        refundedQuantity,
        discountedTotal: 7000,
        taxLines: [{ price: 1260, ratePpm: 200_000 }],
        orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 700, refundedAmount }],
      }),
    ],
    shippingLines: [ship({ id: "ship", currentDiscountedPrice: shipLeft, alreadyRefunded: 500 - shipLeft, taxLines: [{ price: 100, ratePpm: 200_000 }] })],
    totalReceived: 8160,
    totalRefunded: 0,
  });

  it("two partial refunds (1 unit + shipping, then 2 units) give back exactly what was paid", () => {
    const first = suggestRefund(state(0, 0, 500), { refundLineItems: [{ lineItemId: "tee", quantity: 1 }], shipping: { fullRefund: true } });
    expect(first.errors).toEqual([]);
    // line: round(7000/3)=2333, alloc round(700/3)=233 → 2100; tax round(1260/3)=420; shipping 500 + 100
    expect(first.lineItems[0]).toMatchObject({ discountedSubtotal: 2333, orderLevelDiscount: 233, subtotal: 2100, price: 2100, totalTax: 420 });
    expect(first.total).toBe(2100 + 420 + 600);

    const second = suggestRefund(
      { ...state(1, first.lineItems[0].allocations[0].refundedAmount, 0), totalRefunded: first.total },
      { refundLineItems: [{ lineItemId: "tee", quantity: 2 }], shipping: { fullRefund: true } },
    );
    expect(second.errors).toEqual([]);
    expect(second.lineItems[0].allocations[0].refundedAmount).toBe(700);
    expect(second.shipping.subtotal).toBe(0);
    expect(first.total + second.total).toBe(8160);
    expect(second.total).toBe(second.maxRefundable); // exactly used up, not capped below the suggestion
    expect(second.uncappedTotal).toBe(second.total);
  });
});

describe("adversarial review — transaction distribution edge cases", () => {
  it("treats undated and invalid-date parents as the oldest", () => {
    const d = distributeRefundAcrossTransactions(1500, [
      { id: "undated", gateway: "stripe", refundableAmount: 1000 },
      { id: "invalid", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("not a date") },
      { id: "dated", gateway: "stripe", refundableAmount: 1000, processedAt: new Date("2026-01-01T00:00:00Z") },
    ]);
    // dated first; undated/invalid tie → later list position counts as newer
    expect(d.transactions.map((t) => [t.parentTransactionId, t.amount])).toEqual([
      ["dated", 1000],
      ["invalid", 500],
    ]);
  });

  it("refunds a gift-card-only order back to the gift card", () => {
    const d = distributeRefundAcrossTransactions(800, [{ id: "gc", gateway: "gift_card", refundableAmount: 800 }]);
    expect(d).toEqual({ transactions: [{ parentTransactionId: "gc", gateway: "gift_card", amount: 800 }], allocated: 800, shortfall: 0 });
  });
});

describe("adversarial review — large quantities with several allocations", () => {
  it("restores both allocations and refunds exactly discountedTotal − Σ allocations (products beyond 2^53)", () => {
    const discountedTotal = 7_999_999_999_989;
    const allocated = [1_000_000_000_001, 999_999_999_999];
    const { subtotals, refunded } = refundInChunks(discountedTotal, allocated, 2_000_000, [1_234_567, 1, 765_431, 1]);
    expect(refunded).toEqual(allocated);
    expect(subtotals.reduce((a, b) => a + b, 0)).toBe(discountedTotal - 2_000_000_000_000);
    subtotals.forEach((s) => expect(s).toBeGreaterThanOrEqual(0));
  });
});

describe("second adversarial review — merchant-facing validation messages", () => {
  // createRefund shows errors[0].message to the merchant as-is, so it must not contain raw minor
  // units (the engine has no currency to format them) or internal line-item ids.
  it("does not print raw minor units in the shipping-exceeds message", () => {
    const sl = ship({ id: "s1", currentDiscountedPrice: 400, alreadyRefunded: 600 });
    const s = suggestRefund(order({ shippingLines: [sl] }), { refundLineItems: [], shipping: { amount: 401 } });
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0].message).not.toMatch(/\d/);
    expect(s.shipping.maximumRefundable).toBe(400); // the UI formats this with the order currency
  });

  it("does not print internal line-item ids in line messages, but keeps them on the error", () => {
    const id = "0190f3a2-7c1e-7d4b-9a55-1b2c3d4e5f60";
    const o = order({ lineItems: [line({ id, quantity: 2, refundedQuantity: 1, discountedTotal: 200 })] });
    const s = suggestRefund(o, {
      refundLineItems: [
        { lineItemId: id, quantity: 2 },
        { lineItemId: id, quantity: 1 },
      ],
    });
    expect(s.errors.map((e) => e.code)).toEqual(["QUANTITY_EXCEEDS_REFUNDABLE", "DUPLICATE_LINE_ITEM"]);
    for (const e of s.errors) {
      expect(e.lineItemId).toBe(id);
      expect(e.message).not.toContain(id);
    }
    expect(s.errors[0].message).toContain("1"); // units are unambiguous, so the count stays
  });
});
