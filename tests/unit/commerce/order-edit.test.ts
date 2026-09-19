import { describe, expect, it } from "vitest";
import { planOrderEdit, removableUnits, type OrderEditLineState, type OrderEditState, type OrderEditVariantState } from "@/lib/commerce/order-edit";
import { suggestRefund, type RefundOrderState } from "@/lib/commerce/refunds";
import { taxForAmount } from "@/lib/commerce/tax";
import { orderEditRequestSchema } from "@/lib/schemas/order-edit";

/**
 * The order-edit engine (docs/PLAN.md Appendix Q). Every number here is minor units, and the point
 * of most of these is the same one: what is added and what is removed are two independent figures,
 * priced by two engines that must agree with themselves — `computeTax` for the added lines and
 * `suggestRefund` for the removed ones.
 *
 * The order under test is a $100.00 line of 4 units ("Tee"), paid in full, nothing shipped.
 */

const RATE = { id: "rate-1", countryCode: "US", provinceCode: "IL", title: "State tax", ratePpm: 62_500 };

const line = (over: Partial<OrderEditLineState> = {}): OrderEditLineState => ({
  id: "line-1",
  name: "Tee",
  currentQuantity: 4,
  openRemaining: 4,
  heldByReturns: 0,
  ...over,
});

const variant = (over: Partial<OrderEditVariantState> = {}): OrderEditVariantState => ({
  id: "variant-1",
  name: "Mug",
  price: 1200,
  taxable: true,
  isGiftCard: false,
  collectionIds: [],
  requiresShipping: true,
  weightGrams: 300,
  tracked: true,
  inventoryPolicy: "DENY",
  available: 10,
  ...over,
});

/** The refund engine's view of the same order: one line of 4 × $25.00, no discounts, $6.25 tax. */
function refundState(over: Partial<RefundOrderState> = {}): RefundOrderState {
  return {
    lineItems: [
      {
        id: "line-1",
        quantity: 4,
        currentQuantity: 4,
        refundedQuantity: 0,
        discountedTotal: 10_000,
        taxLines: [{ price: 625, ratePpm: 62_500 }],
        orderLevelAllocations: [],
      },
    ],
    shippingLines: [],
    totalReceived: 10_625,
    totalRefunded: 0,
    taxesIncluded: false,
    ...over,
  };
}

function state(over: Partial<OrderEditState> = {}): OrderEditState {
  return {
    cancelled: false,
    archived: false,
    taxesIncluded: false,
    taxExempt: false,
    marketPriceAdjustmentBps: 0,
    taxAddress: { countryCode: "US", provinceCode: "IL" },
    rates: [RATE],
    overrides: [],
    // the store taxes postage, and the order is an ordinary posted one with one shipping line on it
    taxShipping: true,
    shippingLineCount: 1,
    isPickupOrder: false,
    hasShippingDiscount: false,
    lines: [line()],
    variants: [variant()],
    refundState: refundState(),
    totalPrice: 10_625,
    currentTotalPrice: 10_625,
    netPayment: 10_625,
    refundDiscrepancy: 0,
    ...over,
  };
}

/** The same order with nothing paid on it (a manual/COD order waiting to be collected). */
const unpaid = (over: Partial<OrderEditState> = {}) => state({ netPayment: 0, refundState: refundState({ totalReceived: 0 }), ...over });

const add = (quantity = 1, variantId = "variant-1") => ({ additions: [{ variantId, quantity }], removals: [], shippingAdditions: [] });
const remove = (quantity = 1, lineItemId = "line-1") => ({ additions: [], removals: [{ lineItemId, quantity }], shippingAdditions: [] });
const addShipping = (price = 800, title = "Express post") => ({ additions: [], removals: [], shippingAdditions: [{ title, price }] });

describe("removableUnits", () => {
  it("is what is neither shipped, already off the order, nor promised to a return", () => {
    expect(removableUnits(line())).toBe(4);
    expect(removableUnits(line({ openRemaining: 1 }))).toBe(1);
    // a refund took two units off: the fulfillment order is what still knows the truth
    expect(removableUnits(line({ currentQuantity: 2, openRemaining: 2 }))).toBe(2);
    expect(removableUnits(line({ heldByReturns: 3 }))).toBe(1);
    expect(removableUnits(line({ openRemaining: 0 }))).toBe(0);
  });

  it("still counts the unshipped units of a line whose shipped ones were refunded", () => {
    // 3 ordered, 2 shipped, those 2 refunded: `currentQuantity - fulfilledQuantity` is −1 here, and
    // measuring the window with it refused a unit that never shipped and is still waiting to
    // (the state every settled return leaves behind)
    expect(removableUnits(line({ currentQuantity: 1, openRemaining: 1 }))).toBe(1);
    // a return that has been refunded holds nothing more: those units left currentQuantity with it
    expect(removableUnits(line({ currentQuantity: 1, openRemaining: 1, heldByReturns: 0 }))).toBe(1);
    // …while one that has not is still spoken for
    expect(removableUnits(line({ currentQuantity: 3, openRemaining: 1, heldByReturns: 2 }))).toBe(1);
    expect(removableUnits(line({ currentQuantity: 2, openRemaining: 2, heldByReturns: 2 }))).toBe(0);
  });
});

describe("added lines", () => {
  it("taxes them the way the tax engine does, on top when the order excludes tax", () => {
    const plan = planOrderEdit(state(), add(2));
    expect(plan.errors).toEqual([]);
    expect(plan.added.subtotal).toBe(2400);
    expect(plan.added.tax).toBe(taxForAmount(2400, RATE.ratePpm, false));
    expect(plan.added.total).toBe(2400 + plan.added.tax);
    expect(plan.amountDue).toBe(plan.added.total);
    expect(plan.newOrderTotal).toBe(10_625 + plan.added.total);
  });

  it("extracts the tax from the price when the order includes it", () => {
    const plan = planOrderEdit(state({ taxesIncluded: true, refundState: refundState({ taxesIncluded: true }) }), add(1));
    expect(plan.added.subtotal).toBe(1200);
    expect(plan.added.tax).toBe(taxForAmount(1200, RATE.ratePpm, true));
    // tax-inclusive: the customer owes the price, not the price plus the tax
    expect(plan.added.total).toBe(1200);
  });

  it("prices them in the order's market, not at the raw catalogue price", () => {
    const plan = planOrderEdit(state({ marketPriceAdjustmentBps: 1000 }), add(2));
    expect(plan.additions[0].unitPrice).toBe(1320);
    expect(plan.added.subtotal).toBe(2640);
  });

  it("never taxes a gift card, and never taxes a tax-exempt order", () => {
    expect(planOrderEdit(state({ variants: [variant({ isGiftCard: true })] }), add(1)).added.tax).toBe(0);
    expect(planOrderEdit(state({ taxExempt: true }), add(1)).added.tax).toBe(0);
    expect(planOrderEdit(state({ variants: [variant({ taxable: false })] }), add(1)).added.tax).toBe(0);
  });

  it("refuses a DENY variant with too little stock, and lets a CONTINUE one oversell", () => {
    const short = planOrderEdit(state({ variants: [variant({ available: 1 })] }), add(3));
    expect(short.errors.map((e) => e.code)).toEqual(["INSUFFICIENT_STOCK"]);
    expect(short.errors[0].message).toBe("Only 1 of Mug available");
    expect(short.additions).toEqual([]);
    expect(planOrderEdit(state({ variants: [variant({ available: 1, inventoryPolicy: "CONTINUE" })] }), add(3)).errors).toEqual([]);
    expect(planOrderEdit(state({ variants: [variant({ available: 0, tracked: false })] }), add(3)).errors).toEqual([]);
  });
});

describe("removed units", () => {
  it("reports exactly what a refund of the same units would", () => {
    const plan = planOrderEdit(state(), remove(2));
    const suggested = suggestRefund(refundState(), { refundLineItems: [{ lineItemId: "line-1", quantity: 2 }], shipping: null });
    expect(plan.removed.subtotal).toBe(suggested.subtotal);
    expect(plan.removed.tax).toBe(suggested.tax);
    expect(plan.removed.total).toBe(suggested.uncappedTotal);
    expect(plan.amountToRefund).toBe(suggested.total);
  });

  it("matches the refund engine across a second, partial removal of a discounted line", () => {
    // an order-level discount is prorated cumulatively: taking one unit off, then another, must add
    // up to exactly what taking two off at once does
    const discounted = refundState({
      lineItems: [
        {
          id: "line-1",
          quantity: 3,
          currentQuantity: 3,
          refundedQuantity: 0,
          discountedTotal: 3000,
          taxLines: [{ price: 150, ratePpm: 50_000 }],
          orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 1000, refundedAmount: 0 }],
        },
      ],
      totalReceived: 2150,
    });
    const first = planOrderEdit(state({ refundState: discounted, lines: [line({ currentQuantity: 3, openRemaining: 3 })] }), remove(1));
    const after = refundState({
      lineItems: [
        {
          id: "line-1",
          quantity: 3,
          currentQuantity: 2,
          refundedQuantity: 1,
          discountedTotal: 3000,
          taxLines: [{ price: 150, ratePpm: 50_000 }],
          orderLevelAllocations: [{ applicationIndex: 0, allocatedAmount: 1000, refundedAmount: first.removals[0] ? 333 : 0 }],
        },
      ],
      totalReceived: 2150,
      totalRefunded: first.amountToRefund,
    });
    const second = planOrderEdit(state({ refundState: after, lines: [line({ currentQuantity: 2, openRemaining: 2 })] }), remove(1));
    const both = suggestRefund(refundState({ ...discounted, totalReceived: 2150 }), { refundLineItems: [{ lineItemId: "line-1", quantity: 2 }], shipping: null });
    expect(first.removed.subtotal + second.removed.subtotal).toBe(both.subtotal);
    expect(first.removed.tax + second.removed.tax).toBe(both.tax);
  });

  it("refuses more than the units that are neither shipped nor spoken for", () => {
    const shipped = planOrderEdit(state({ lines: [line({ openRemaining: 1 })] }), remove(2));
    expect(shipped.errors.map((e) => e.code)).toEqual(["QUANTITY_EXCEEDS_REMOVABLE"]);
    expect(shipped.errors[0].message).toBe("Only 1 of Tee can be removed");
    const allShipped = planOrderEdit(state({ lines: [line({ openRemaining: 0 })] }), remove(1));
    expect(allShipped.errors[0].message).toBe("Tee can't be removed: it has shipped or is on a return");
  });

  it("reports what the order can still send back, and caps the refund at it", () => {
    // half the money has already gone back: removing the rest takes the items off but not the money
    const plan = planOrderEdit(state({ refundState: refundState({ totalRefunded: 10_000 }) }), remove(4));
    expect(plan.removed.total).toBe(10_625);
    expect(plan.removed.refundable).toBe(625);
    expect(plan.amountToRefund).toBe(625);
  });
});

describe("the two halves are independent", () => {
  it("owes for what was added and refunds for what was removed, on the same save", () => {
    const plan = planOrderEdit(state(), { additions: [{ variantId: "variant-1", quantity: 1 }], removals: [{ lineItemId: "line-1", quantity: 1 }], shippingAdditions: [] });
    expect(plan.errors).toEqual([]);
    // never netted: both figures are non-zero at once on a paid order
    expect(plan.amountDue).toBe(1200 + taxForAmount(1200, RATE.ratePpm, false));
    const oneUnit = suggestRefund(refundState(), { refundLineItems: [{ lineItemId: "line-1", quantity: 1 }], shipping: null });
    expect(plan.amountToRefund).toBe(oneUnit.total);
    expect(plan.removed.subtotal).toBe(2500);
    expect(plan.newOrderTotal).toBe(10_625 + plan.amountDue);
    expect(plan.newCurrentTotal).toBe(10_625 + plan.amountDue - plan.removed.total);
  });
});

describe("what the customer owes after the edit", () => {
  it("is the old balance plus everything that was added", () => {
    const plan = planOrderEdit(state(), add(2));
    // paid in full before the edit, so the added items are the whole of the new balance
    expect(plan.newTotalOutstanding).toBe(plan.amountDue);
  });

  it("is unchanged by a removal whose money goes back on the card", () => {
    const plan = planOrderEdit(state(), remove(2));
    expect(plan.amountToRefund).toBe(plan.removed.total);
    // the items came off and the money went back: nothing is owed either way
    expect(plan.newTotalOutstanding).toBe(0);
  });

  it("drops by the removal when there is no money to send back", () => {
    const plan = planOrderEdit(unpaid(), remove(2));
    expect(plan.amountToRefund).toBe(0);
    expect(plan.removed.total).toBeGreaterThan(0);
    // the old balance plus what was added would say 10_625: the removed units never come off it
    expect(plan.newTotalOutstanding).toBe(10_625 - plan.removed.total);
  });

  it("drops by the part of a removal the order cannot refund, and no more", () => {
    // $10.00 taken as a deposit: that much comes back, the rest simply stops being owed
    const deposit = state({ netPayment: 1000, refundState: refundState({ totalReceived: 1000 }) });
    const plan = planOrderEdit(deposit, remove(2));
    expect(plan.amountToRefund).toBe(1000);
    expect(plan.newTotalOutstanding).toBe(10_625 - plan.removed.total);
  });

  it("counts both halves at once, and money an earlier refund sent back for no item", () => {
    const both = planOrderEdit(unpaid(), { additions: [{ variantId: "variant-1", quantity: 1 }], removals: [{ lineItemId: "line-1", quantity: 1 }], shippingAdditions: [] });
    expect(both.newTotalOutstanding).toBe(10_625 + both.amountDue - both.removed.total);
    // a goodwill refund already lowered what this order owes; the edit must not hand it back
    const goodwill = planOrderEdit(unpaid({ refundDiscrepancy: 500 }), add(1));
    expect(goodwill.newTotalOutstanding).toBe(10_625 + goodwill.amountDue - 500);
  });
});

describe("an added shipping charge", () => {
  it("is taxed at the order's own stored rates, exactly as the tax engine would tax postage", () => {
    const plan = planOrderEdit(state(), addShipping(800));
    expect(plan.errors).toEqual([]);
    expect(plan.shippingAdditions).toHaveLength(1);
    expect(plan.shippingAdditions[0]).toMatchObject({ title: "Express post", price: 800 });
    // the same figure computeTax gives for 800 at the order's rate, nothing rounded a second time
    expect(plan.addedShipping.tax).toBe(taxForAmount(800, RATE.ratePpm, false));
    expect(plan.addedShipping.total).toBe(800 + plan.addedShipping.tax);
    expect(plan.shippingAdditions[0].taxLines.map((t) => [t.lineId, t.ratePpm, t.price])).toEqual([[null, RATE.ratePpm, plan.addedShipping.tax]]);
    // it is money the customer owes, and it is not part of the item half
    expect(plan.added).toEqual({ subtotal: 0, tax: 0, total: 0 });
    expect(plan.amountDue).toBe(plan.addedShipping.total);
    expect(plan.newOrderTotal).toBe(10_625 + plan.addedShipping.total);
    expect(plan.newCurrentTotal).toBe(10_625 + plan.addedShipping.total);
    expect(plan.newTotalOutstanding).toBe(plan.addedShipping.total);
  });

  it("extracts the tax from the price when the order includes it, and charges nothing extra", () => {
    const plan = planOrderEdit(state({ taxesIncluded: true, refundState: refundState({ taxesIncluded: true }) }), addShipping(800));
    expect(plan.addedShipping.tax).toBe(taxForAmount(800, RATE.ratePpm, true));
    expect(plan.addedShipping.total).toBe(800);
    expect(plan.amountDue).toBe(800);
  });

  it("carries no tax at all when the store does not tax postage, or the order is exempt", () => {
    expect(planOrderEdit(state({ taxShipping: false }), addShipping(800)).addedShipping).toEqual({ price: 800, tax: 0, total: 800 });
    expect(planOrderEdit(state({ taxExempt: true }), addShipping(800)).addedShipping.tax).toBe(0);
  });

  it("is owed on top of what an item addition owes, and independently of what a removal sends back", () => {
    const plan = planOrderEdit(state(), { additions: [{ variantId: "variant-1", quantity: 1 }], removals: [{ lineItemId: "line-1", quantity: 1 }], shippingAdditions: [{ title: "Express post", price: 800 }] });
    expect(plan.errors).toEqual([]);
    expect(plan.added.total).toBe(1200 + taxForAmount(1200, RATE.ratePpm, false));
    expect(plan.amountDue).toBe(plan.added.total + plan.addedShipping.total);
    // never netted: the removal still goes back in full
    const oneUnit = suggestRefund(refundState(), { refundLineItems: [{ lineItemId: "line-1", quantity: 1 }], shipping: null });
    expect(plan.amountToRefund).toBe(oneUnit.total);
    expect(plan.newCurrentTotal).toBe(10_625 + plan.amountDue - plan.removed.total);
  });

  it("is refused rather than priced on an order carrying a free-shipping discount", () => {
    const plan = planOrderEdit(state({ hasShippingDiscount: true }), addShipping(800));
    expect(plan.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(plan.shippingAdditions).toEqual([]);
    expect(plan.addedShipping).toEqual({ price: 0, tax: 0, total: 0 });
    expect(plan.amountDue).toBe(0);
    expect(plan.newOrderTotal).toBe(10_625);
    // the screen is told before anything is chosen, so the control is never offered
    expect(plan.shippingBlocked).toBe(plan.errors[0].message);
  });

  it("is refused rather than priced on an order that already has more than one shipping line", () => {
    const plan = planOrderEdit(state({ shippingLineCount: 2 }), addShipping(800));
    expect(plan.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(plan.shippingAdditions).toEqual([]);
    expect(plan.addedShipping.total).toBe(0);
    expect(plan.shippingBlocked).toBe(plan.errors[0].message);
  });

  it("is refused rather than priced on an order the customer collects in person", () => {
    const plan = planOrderEdit(state({ isPickupOrder: true }), addShipping(800));
    expect(plan.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(plan.shippingAdditions).toEqual([]);
    expect(plan.addedShipping.total).toBe(0);
    expect(plan.shippingBlocked).toBe(plan.errors[0].message);
  });

  it("says why before anything is asked for, and says nothing when a charge may be added", () => {
    expect(planOrderEdit(state(), { additions: [], removals: [], shippingAdditions: [] }).shippingBlocked).toBeNull();
    expect(planOrderEdit(state({ isPickupOrder: true }), { additions: [], removals: [], shippingAdditions: [] }).shippingBlocked).toBeTruthy();
  });

  it("refuses an unusable title or price, and more than one charge in one edit", () => {
    expect(planOrderEdit(state(), addShipping(800, "   ")).errors[0].code).toBe("INVALID_SHIPPING_TITLE");
    expect(planOrderEdit(state(), addShipping(-1)).errors[0].code).toBe("INVALID_SHIPPING_PRICE");
    expect(planOrderEdit(state(), addShipping(12.5)).errors[0].code).toBe("INVALID_SHIPPING_PRICE");
    const two = planOrderEdit(state(), { additions: [], removals: [], shippingAdditions: [{ title: "Post", price: 500 }, { title: "Extra", price: 200 }] });
    expect(two.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(two.shippingAdditions).toEqual([]);
  });

  it("is a real edit on its own: it is neither empty nor an EMPTY_EDIT", () => {
    const plan = planOrderEdit(state(), addShipping(800));
    expect(plan.empty).toBe(false);
    expect(plan.errors).toEqual([]);
  });
});

describe("what it refuses outright", () => {
  it("rejects an empty edit", () => {
    const plan = planOrderEdit(state(), { additions: [], removals: [], shippingAdditions: [] });
    expect(plan.empty).toBe(true);
    expect(plan.amountDue).toBe(0);
    expect(plan.amountToRefund).toBe(0);
  });

  it("rejects a cancelled or archived order", () => {
    expect(planOrderEdit(state({ cancelled: true }), add()).errors[0].code).toBe("ORDER_CANCELLED");
    expect(planOrderEdit(state({ archived: true }), add()).errors[0].code).toBe("ORDER_ARCHIVED");
  });

  it("rejects an unknown line or variant, a repeat, and a quantity that is not a whole number above zero", () => {
    expect(planOrderEdit(state(), remove(1, "nope")).errors[0].code).toBe("UNKNOWN_LINE");
    expect(planOrderEdit(state(), add(1, "nope")).errors[0].code).toBe("UNKNOWN_VARIANT");
    expect(planOrderEdit(state(), { additions: [], removals: [{ lineItemId: "line-1", quantity: 1 }, { lineItemId: "line-1", quantity: 1 }], shippingAdditions: [] }).errors[0].code).toBe("DUPLICATE_LINE");
    expect(planOrderEdit(state(), { additions: [{ variantId: "variant-1", quantity: 1 }, { variantId: "variant-1", quantity: 1 }], removals: [], shippingAdditions: [] }).errors[0].code).toBe("DUPLICATE_VARIANT");
    expect(planOrderEdit(state(), remove(0)).errors[0].code).toBe("INVALID_QUANTITY");
    expect(planOrderEdit(state(), add(1.5)).errors[0].code).toBe("INVALID_QUANTITY");
  });
});

describe("the request schema's money ceiling", () => {
  /*
   * A shipping charge lands in `ShippingLine.originalPrice` and `Order.totalPrice`, both INTEGER.
   * The cap has to be a number those columns can hold: above 2,147,483,647 zod said yes, the preview
   * showed the merchant a price and a tax, and the save then died on a Prisma P2020 that `guarded()`
   * rethrows — an unexplained server-action failure rather than a message on the field. 1,000,000,000
   * is the ceiling the rest of the app's money fields use (src/lib/schemas/product.ts).
   */
  const INT4_MAX = 2_147_483_647;
  const charge = (price: number) => orderEditRequestSchema.safeParse({ additions: [], removals: [], shippingAdditions: [{ title: "Courier", price }] });

  it("refuses an amount no Int column could hold", () => {
    expect(charge(1_000_000_000).success).toBe(true);
    expect(charge(1_000_000_001).success).toBe(false);
    expect(charge(INT4_MAX).success, "int4's own maximum is already past the cap").toBe(false);
    expect(charge(INT4_MAX + 1).success).toBe(false);
    expect(charge(9_999_999_999).error?.issues[0]?.message).toBe("Amount is too large");
  });

  it("still refuses a negative charge and a fractional one", () => {
    expect(charge(-1).error?.issues[0]?.message).toBe("A shipping charge can't be negative");
    expect(charge(12.5).error?.issues[0]?.message).toBe("Enter a whole amount");
  });
});
