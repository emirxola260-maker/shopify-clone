import { describe, expect, it } from "vitest";
import { describeDiscount, type SummaryInput } from "@/app/(platform)/store/[handle]/discounts/summary";

/**
 * The Summary card's free-shipping line, and the one thing it used to leave out.
 *
 * "Include the rest of the world" makes a discount reach destinations the line does not name — every
 * address that falls into the store's rest-of-world shipping zone — and the card described such a
 * discount exactly like one that stops at the countries listed. The checkbox was then the only place
 * in the admin that said so, on one screen, before saving.
 */

const base: SummaryInput = {
  kind: "FREE_SHIPPING",
  valueType: "PERCENTAGE",
  percentageBps: null,
  amount: null,
  appliesOnEachItem: false,
  gets: { type: "ALL", products: 0, collections: 0 },
  getsQuantity: null,
  buys: null,
  buysValueType: "QUANTITY",
  buysQuantity: null,
  buysAmount: null,
  usesPerOrderLimit: null,
  minimumRequirementType: "NONE",
  minimumSubtotal: null,
  minimumQuantity: null,
  customerSelectionType: "ALL",
  customers: 0,
  usageLimit: null,
  appliesOncePerCustomer: false,
  destinationSelectionType: "COUNTRIES",
  countries: ["GB", "FR"],
  includeRestOfWorld: false,
  maximumShippingPrice: null,
  combinesWithProductDiscounts: false,
  combinesWithOrderDiscounts: false,
  combinesWithShippingDiscounts: false,
};

const firstLine = (over: Partial<SummaryInput>) => describeDiscount({ ...base, ...over }, "USD")[0];

describe("the free-shipping summary line", () => {
  it("names the countries when the discount stops at them", () => {
    expect(firstLine({})).toBe("Free shipping to 2 countries");
    expect(firstLine({ countries: ["GB"] })).toBe("Free shipping to United Kingdom");
  });

  it("says so when it also covers the rest of the world", () => {
    expect(firstLine({ includeRestOfWorld: true })).toBe("Free shipping to 2 countries and the rest of the world");
    expect(firstLine({ countries: ["GB"], includeRestOfWorld: true })).toBe("Free shipping to United Kingdom and the rest of the world");
    // countries not chosen yet: the card still says the discount reaches past them
    expect(firstLine({ countries: [], includeRestOfWorld: true })).toBe("Free shipping to selected countries and the rest of the world");
  });

  it("leaves 'all countries' alone, where there is no rest to include", () => {
    // the schema and saveDiscount both force the flag off here, so this is belt and braces
    expect(firstLine({ destinationSelectionType: "ALL", countries: [], includeRestOfWorld: true })).toBe("Free shipping to all countries");
  });
});
