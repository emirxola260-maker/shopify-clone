import { describe, expect, it } from "vitest";
import {
  aggregateTaxLines,
  computeTax,
  computeTotalPrice,
  pickTaxAddress,
  resolveLineRates,
  resolveShippingRates,
  taxForAmount,
  type ComputeTaxInput,
  type ComputedTaxLine,
  type TaxAddress,
  type TaxLineInput,
  type TaxOverrideInput,
  type TaxRateInput,
} from "@/lib/commerce/tax";

// ---------------------------------------------------------------- fixtures

const GB_VAT: TaxRateInput = { id: "r-gb-vat", countryCode: "GB", provinceCode: null, title: "VAT", ratePpm: 200_000 };
const CA_GST: TaxRateInput = { id: "r-ca-gst", countryCode: "CA", provinceCode: null, title: "GST", ratePpm: 50_000 };
const BC_GST: TaxRateInput = { id: "r-bc-gst", countryCode: "CA", provinceCode: "BC", title: "GST", ratePpm: 50_000 };
const BC_PST: TaxRateInput = { id: "r-bc-pst", countryCode: "CA", provinceCode: "BC", title: "PST", ratePpm: 70_000 };
const ALL_RATES = [GB_VAT, CA_GST, BC_GST, BC_PST];

function line(lineId: string, amount: number, extra: Partial<TaxLineInput> = {}): TaxLineInput {
  return { lineId, amount, taxable: true, isGiftCard: false, collectionIds: [], ...extra };
}

function input(extra: Partial<ComputeTaxInput> = {}): ComputeTaxInput {
  return {
    taxesIncluded: false,
    taxShipping: false,
    taxExempt: false,
    address: { countryCode: "GB", provinceCode: null },
    rates: ALL_RATES,
    overrides: [],
    lines: [],
    shipping: null,
    ...extra,
  };
}

const sum = (xs: ComputedTaxLine[]) => xs.reduce((a, t) => a + t.price, 0);

// ---------------------------------------------------------------- taxForAmount

describe("taxForAmount", () => {
  it("exclusive: round(P × r / 1_000_000)", () => {
    expect(taxForAmount(1000, 200_000, false)).toBe(200);
    expect(taxForAmount(1999, 200_000, false)).toBe(400); // 399.8 → 400
    expect(taxForAmount(1234, 75_000, false)).toBe(93); // 92.55 → 93
  });

  it("exclusive rounds half up at the .5 boundary", () => {
    expect(taxForAmount(25, 20_000, false)).toBe(1); // 0.5 → 1
    expect(taxForAmount(24, 20_000, false)).toBe(0); // 0.48 → 0
    expect(taxForAmount(1, 500_000, false)).toBe(1); // 0.5 → 1
    expect(taxForAmount(1, 499_999, false)).toBe(0); // 0.499999 → 0
    expect(taxForAmount(3, 500_000, false)).toBe(2); // 1.5 → 2
  });

  it("inclusive: round(P × r / (1_000_000 + r))", () => {
    expect(taxForAmount(1200, 200_000, true)).toBe(200);
    expect(taxForAmount(100, 200_000, true)).toBe(17); // 16.67 → 17
    expect(taxForAmount(1050, 50_000, true)).toBe(50);
  });

  it("inclusive rounds half up at the .5 boundary", () => {
    expect(taxForAmount(1, 1_000_000, true)).toBe(1); // 0.5 → 1
    expect(taxForAmount(3, 1_000_000, true)).toBe(2); // 1.5 → 2
    expect(taxForAmount(2, 1_000_000, true)).toBe(1); // exactly 1
  });

  it("inclusive with several non-compounded rates divides by the combined rate", () => {
    // 1120 = 1000 × (1 + 5% + 7%) → GST 50, PST 70
    expect(taxForAmount(1120, 50_000, true, 120_000)).toBe(50);
    expect(taxForAmount(1120, 70_000, true, 120_000)).toBe(70);
    // the combined rate does not matter for exclusive prices
    expect(taxForAmount(1000, 70_000, false, 120_000)).toBe(70);
  });

  it("returns 0 for a zero amount or a zero rate", () => {
    expect(taxForAmount(0, 200_000, false)).toBe(0);
    expect(taxForAmount(0, 200_000, true)).toBe(0);
    expect(taxForAmount(5000, 0, false)).toBe(0);
    expect(taxForAmount(5000, 0, true)).toBe(0);
  });

  it("stays exact for amounts whose product with the rate exceeds 2^53", () => {
    // 3_000_000_000_000_001 × 0.5 = 1_500_000_000_000_000.5 → half up
    expect(taxForAmount(3_000_000_000_000_001, 500_000, false)).toBe(1_500_000_000_000_001);
    expect(taxForAmount(5_000_000_000_000, 250_000, false)).toBe(1_250_000_000_000);
    expect(taxForAmount(6_000_000_000_000, 200_000, true)).toBe(1_000_000_000_000);
  });

  it("supports rates above 100%", () => {
    expect(taxForAmount(1000, 1_500_000, false)).toBe(1500);
    expect(taxForAmount(2500, 1_500_000, true)).toBe(1500);
  });

  it("rejects non-integer, negative or unsafe amounts and rates", () => {
    expect(() => taxForAmount(-1, 200_000, false)).toThrow(RangeError);
    expect(() => taxForAmount(10.5, 200_000, false)).toThrow(RangeError);
    expect(() => taxForAmount(Number.NaN, 200_000, false)).toThrow(RangeError);
    expect(() => taxForAmount(Number.MAX_SAFE_INTEGER + 1, 1, false)).toThrow(RangeError);
    expect(() => taxForAmount(100, -1, false)).toThrow(RangeError);
    expect(() => taxForAmount(100, 0.2, false)).toThrow(RangeError);
    expect(() => taxForAmount(100, 50_000, true, 10_000)).toThrow(RangeError); // combined < own rate
  });

  it("rejects a result that is no longer a safe integer", () => {
    expect(() => taxForAmount(Number.MAX_SAFE_INTEGER, 2_000_000, false)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------- gating rules

describe("computeTax — when nothing is taxed", () => {
  it("no address → no tax", () => {
    const r = computeTax(input({ address: null, lines: [line("l1", 1000)], taxShipping: true, shipping: { amount: 500 } }));
    expect(r).toEqual({ taxLines: [], totalTax: 0, taxAddedToTotal: 0, taxesIncluded: false });
  });

  it("an address without a country counts as no address", () => {
    const blankRate: TaxRateInput = { id: "blank", countryCode: "", provinceCode: null, title: "X", ratePpm: 100_000 };
    const r = computeTax(input({ address: { countryCode: " ", provinceCode: null }, rates: [blankRate], lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([]);
  });

  it("tax-exempt customer → no tax on lines or shipping", () => {
    const r = computeTax(input({ taxExempt: true, lines: [line("l1", 1000)], taxShipping: true, shipping: { amount: 500 } }));
    expect(r.taxLines).toEqual([]);
    expect(r.totalTax).toBe(0);
    expect(r.taxAddedToTotal).toBe(0);
  });

  it("gift cards are never taxed, even when flagged taxable", () => {
    const r = computeTax(input({ lines: [line("gc", 5000, { isGiftCard: true, taxable: true })] }));
    expect(r.taxLines).toEqual([]);
    expect(r.totalTax).toBe(0);
  });

  it("non-taxable lines are never taxed", () => {
    const r = computeTax(input({ lines: [line("l1", 1000, { taxable: false }), line("l2", 1000)] }));
    expect(r.taxLines.map((t) => t.lineId)).toEqual(["l2"]);
    expect(r.totalTax).toBe(200);
  });

  it("a destination with no tax rate rows → no tax", () => {
    const r = computeTax(input({ address: { countryCode: "US", provinceCode: "NY" }, lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([]);
    expect(r.totalTax).toBe(0);
  });

  it("empty cart and no shipping → empty result", () => {
    expect(computeTax(input())).toEqual({ taxLines: [], totalTax: 0, taxAddedToTotal: 0, taxesIncluded: false });
  });

  it("still validates money on exempt carts", () => {
    expect(() => computeTax(input({ taxExempt: true, lines: [line("l1", -5)] }))).toThrow(RangeError);
    expect(() => computeTax(input({ address: null, shipping: { amount: 1.5 } }))).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------- basic computation

describe("computeTax — exclusive and inclusive prices", () => {
  it("exclusive: tax is added on top of the price", () => {
    const r = computeTax(input({ lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([{ lineId: "l1", title: "VAT", ratePpm: 200_000, price: 200, taxRateId: "r-gb-vat" }]);
    expect(r.totalTax).toBe(200);
    expect(r.taxAddedToTotal).toBe(200);
    expect(r.taxesIncluded).toBe(false);
  });

  it("inclusive: tax is extracted from the price and not added again", () => {
    const r = computeTax(input({ taxesIncluded: true, lines: [line("l1", 1200)] }));
    expect(r.taxLines).toEqual([{ lineId: "l1", title: "VAT", ratePpm: 200_000, price: 200, taxRateId: "r-gb-vat" }]);
    expect(r.totalTax).toBe(200);
    expect(r.taxAddedToTotal).toBe(0);
    expect(r.taxesIncluded).toBe(true);
  });

  it("taxes the amount passed in (already net of every line-level discount)", () => {
    const r = computeTax(input({ lines: [line("l1", 850)] }));
    expect(r.taxLines[0].price).toBe(170);
  });

  it("a zero-amount taxable line still records its rate with price 0", () => {
    const r = computeTax(input({ lines: [line("free", 0)] }));
    expect(r.taxLines).toEqual([{ lineId: "free", title: "VAT", ratePpm: 200_000, price: 0, taxRateId: "r-gb-vat" }]);
    expect(r.totalTax).toBe(0);
  });

  it("rounds half up per tax line, not on the total", () => {
    // 5 × 10% = 0.5 per line → 1 each → 3 (a single rounding of 1.5 would give 2)
    const rates = [{ id: "r", countryCode: "GB", provinceCode: null, title: "VAT", ratePpm: 100_000 }];
    const r = computeTax(input({ rates, lines: [line("a", 5), line("b", 5), line("c", 5)] }));
    expect(r.taxLines.map((t) => t.price)).toEqual([1, 1, 1]);
    expect(r.totalTax).toBe(3);
  });

  it("handles large quantities exactly", () => {
    const r = computeTax(input({ lines: [line("bulk", 123_456_789_012)] }));
    expect(r.totalTax).toBe(24_691_357_802); // 24_691_357_802.4 → down
  });

  it("totalTax equals the sum of all tax lines", () => {
    const r = computeTax(
      input({
        address: { countryCode: "CA", provinceCode: "BC" },
        lines: [line("a", 999), line("b", 1), line("c", 12_345)],
        taxShipping: true,
        shipping: { amount: 777 },
      }),
    );
    expect(r.totalTax).toBe(sum(r.taxLines));
  });
});

// ---------------------------------------------------------------- rate lookup

describe("computeTax — rate lookup", () => {
  it("province rows replace country rows (several rows = several tax lines)", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "BC" }, lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([
      { lineId: "l1", title: "GST", ratePpm: 50_000, price: 50, taxRateId: "r-bc-gst" },
      { lineId: "l1", title: "PST", ratePpm: 70_000, price: 70, taxRateId: "r-bc-pst" },
    ]);
    expect(r.totalTax).toBe(120);
  });

  it("several rows are not compounded (exclusive)", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "BC" }, lines: [line("l1", 1000)] }));
    // compounded PST would be round(1050 × 7%) = 74; non-compounded is 70
    expect(r.taxLines[1].price).toBe(70);
  });

  it("several inclusive rows split the included tax on the combined rate", () => {
    const r = computeTax(
      input({ taxesIncluded: true, address: { countryCode: "CA", provinceCode: "BC" }, lines: [line("l1", 1120)] }),
    );
    expect(r.taxLines.map((t) => [t.title, t.price])).toEqual([
      ["GST", 50],
      ["PST", 70],
    ]);
    expect(r.totalTax).toBe(120);
    expect(r.taxAddedToTotal).toBe(0);
  });

  it("falls back to country rows when the province has none", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "ON" }, lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([{ lineId: "l1", title: "GST", ratePpm: 50_000, price: 50, taxRateId: "r-ca-gst" }]);
  });

  it("an address without a province only uses country rows", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: null }, lines: [line("l1", 1000)] }));
    expect(r.taxLines.map((t) => t.taxRateId)).toEqual(["r-ca-gst"]);
  });

  it("matches country and province codes case-insensitively and treats '' as no province", () => {
    const lower = computeTax(input({ address: { countryCode: "ca", provinceCode: "bc" }, lines: [line("l1", 1000)] }));
    expect(lower.taxLines.map((t) => t.taxRateId)).toEqual(["r-bc-gst", "r-bc-pst"]);
    const blank = computeTax(input({ address: { countryCode: "CA", provinceCode: "" }, lines: [line("l1", 1000)] }));
    expect(blank.taxLines.map((t) => t.taxRateId)).toEqual(["r-ca-gst"]);
  });

  it("keeps rate rows in input order within a line and lines in input order", () => {
    const rates = [BC_PST, BC_GST];
    const r = computeTax(
      input({ rates, address: { countryCode: "CA", provinceCode: "BC" }, lines: [line("b", 100), line("a", 100)] }),
    );
    expect(r.taxLines.map((t) => `${t.lineId}:${t.title}`)).toEqual(["b:PST", "b:GST", "a:PST", "a:GST"]);
  });
});

// ---------------------------------------------------------------- overrides

describe("computeTax — collection overrides", () => {
  const booksBC: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "CA", provinceCode: "BC", ratePpm: 30_000 };
  const booksCA: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "CA", provinceCode: null, ratePpm: 10_000 };
  const book = line("book", 1000, { collectionIds: ["books"] });

  it("a (country, province) collection override wins over everything", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksCA, booksBC], lines: [book] }));
    expect(r.taxLines).toEqual([{ lineId: "book", title: "GST + PST", ratePpm: 30_000, price: 30, taxRateId: null }]);
  });

  it("a (country, null) collection override wins over province and country rows", () => {
    const bcOnlyRates = computeTax(
      input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksCA], lines: [book] }),
    );
    expect(bcOnlyRates.taxLines).toEqual([{ lineId: "book", title: "GST + PST", ratePpm: 10_000, price: 10, taxRateId: null }]);
    const on = computeTax(input({ address: { countryCode: "CA", provinceCode: "ON" }, overrides: [booksCA, booksBC], lines: [book] }));
    expect(on.taxLines).toEqual([{ lineId: "book", title: "GST", ratePpm: 10_000, price: 10, taxRateId: null }]);
  });

  it("a province override never applies to an address without that province", () => {
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: null }, overrides: [booksBC], lines: [book] }));
    expect(r.taxLines.map((t) => t.taxRateId)).toEqual(["r-ca-gst"]);
  });

  it("lines outside the collection keep the regular rates", () => {
    const r = computeTax(
      input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksBC], lines: [book, line("pen", 1000)] }),
    );
    expect(r.taxLines.map((t) => `${t.lineId}:${t.ratePpm}`)).toEqual(["book:30000", "pen:50000", "pen:70000"]);
  });

  it("an override in another country does not apply", () => {
    const r = computeTax(input({ address: { countryCode: "GB", provinceCode: null }, overrides: [booksCA], lines: [book] }));
    expect(r.taxLines.map((t) => t.taxRateId)).toEqual(["r-gb-vat"]);
  });

  it("a 0% override wins and records a zero tax line", () => {
    const zero: TaxOverrideInput = { collectionId: "kids", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 0 };
    const r = computeTax(input({ overrides: [zero], lines: [line("kid", 1000, { collectionIds: ["kids"] })] }));
    expect(r.taxLines).toEqual([{ lineId: "kid", title: "VAT", ratePpm: 0, price: 0, taxRateId: null }]);
    expect(r.totalTax).toBe(0);
  });

  it("with several matching collection overrides at the same level the lowest rate wins", () => {
    const a: TaxOverrideInput = { collectionId: "a", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 150_000 };
    const b: TaxOverrideInput = { collectionId: "b", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 50_000 };
    const r = computeTax(input({ overrides: [a, b], lines: [line("x", 1000, { collectionIds: ["a", "b"] })] }));
    expect(r.taxLines).toEqual([{ lineId: "x", title: "VAT", ratePpm: 50_000, price: 50, taxRateId: null }]);
  });

  it("the province level wins over the country level even when its rate is higher", () => {
    const high: TaxOverrideInput = { ...booksBC, ratePpm: 90_000 };
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksCA, high], lines: [book] }));
    expect(r.taxLines[0].ratePpm).toBe(90_000);
  });

  it("titles an override line 'Tax' when the destination has no rate rows", () => {
    const us: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "US", provinceCode: null, ratePpm: 40_000 };
    const r = computeTax(input({ address: { countryCode: "US", provinceCode: "NY" }, overrides: [us], lines: [book] }));
    expect(r.taxLines).toEqual([{ lineId: "book", title: "Tax", ratePpm: 40_000, price: 40, taxRateId: null }]);
  });

  it("shipping overrides and collection-less overrides never apply to product lines", () => {
    const ship: TaxOverrideInput = { collectionId: "books", isShipping: true, countryCode: "GB", provinceCode: null, ratePpm: 1 };
    const bare: TaxOverrideInput = { collectionId: null, isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 1 };
    const r = computeTax(input({ overrides: [ship, bare], lines: [book] }));
    expect(r.taxLines.map((t) => t.taxRateId)).toEqual(["r-gb-vat"]);
  });

  it("inclusive override extracts tax at the override rate", () => {
    const r = computeTax(
      input({ taxesIncluded: true, address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksBC], lines: [line("book", 1030, { collectionIds: ["books"] })] }),
    );
    expect(r.taxLines[0].price).toBe(30);
    expect(r.taxAddedToTotal).toBe(0);
  });
});

// ---------------------------------------------------------------- shipping

describe("computeTax — shipping", () => {
  const shipBC: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: "BC", ratePpm: 20_000 };
  const shipCA: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: null, ratePpm: 10_000 };

  it("shipping is not taxed when the store does not tax shipping", () => {
    const r = computeTax(input({ taxShipping: false, shipping: { amount: 500 }, overrides: [shipCA] }));
    expect(r.taxLines).toEqual([]);
  });

  it("shipping uses the destination rates and appears as lineId null, after product lines", () => {
    const r = computeTax(input({ taxShipping: true, shipping: { amount: 500 }, lines: [line("l1", 1000)] }));
    expect(r.taxLines).toEqual([
      { lineId: "l1", title: "VAT", ratePpm: 200_000, price: 200, taxRateId: "r-gb-vat" },
      { lineId: null, title: "VAT", ratePpm: 200_000, price: 100, taxRateId: "r-gb-vat" },
    ]);
    expect(r.totalTax).toBe(300);
  });

  it("shipping uses province rows when present", () => {
    const r = computeTax(input({ taxShipping: true, address: { countryCode: "CA", provinceCode: "BC" }, shipping: { amount: 1000 } }));
    expect(r.taxLines.map((t) => [t.lineId, t.title, t.price])).toEqual([
      [null, "GST", 50],
      [null, "PST", 70],
    ]);
  });

  it("a (country, province) shipping override wins, then (country, null)", () => {
    const bc = computeTax(
      input({ taxShipping: true, address: { countryCode: "CA", provinceCode: "BC" }, overrides: [shipCA, shipBC], shipping: { amount: 1000 } }),
    );
    expect(bc.taxLines).toEqual([{ lineId: null, title: "GST + PST", ratePpm: 20_000, price: 20, taxRateId: null }]);
    const on = computeTax(
      input({ taxShipping: true, address: { countryCode: "CA", provinceCode: "ON" }, overrides: [shipCA, shipBC], shipping: { amount: 1000 } }),
    );
    expect(on.taxLines).toEqual([{ lineId: null, title: "GST", ratePpm: 10_000, price: 10, taxRateId: null }]);
  });

  it("collection overrides never apply to shipping", () => {
    const coll: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 1 };
    const r = computeTax(input({ taxShipping: true, overrides: [coll], shipping: { amount: 500 } }));
    expect(r.taxLines).toEqual([{ lineId: null, title: "VAT", ratePpm: 200_000, price: 100, taxRateId: "r-gb-vat" }]);
  });

  it("inclusive shipping extracts the tax from the shipping price", () => {
    const r = computeTax(input({ taxesIncluded: true, taxShipping: true, shipping: { amount: 600 } }));
    expect(r.taxLines).toEqual([{ lineId: null, title: "VAT", ratePpm: 200_000, price: 100, taxRateId: "r-gb-vat" }]);
    expect(r.taxAddedToTotal).toBe(0);
  });

  it("free shipping records a zero tax line; no shipping line records none", () => {
    const free = computeTax(input({ taxShipping: true, shipping: { amount: 0 } }));
    expect(free.taxLines).toEqual([{ lineId: null, title: "VAT", ratePpm: 200_000, price: 0, taxRateId: "r-gb-vat" }]);
    const none = computeTax(input({ taxShipping: true, shipping: null }));
    expect(none.taxLines).toEqual([]);
  });
});

// ---------------------------------------------------------------- rate resolution helpers

describe("resolveLineRates / resolveShippingRates", () => {
  it("returns the applied rates with their origin", () => {
    const bc = { countryCode: "CA", provinceCode: "BC" };
    expect(resolveLineRates(bc, ["x"], ALL_RATES, [])).toEqual([
      { title: "GST", ratePpm: 50_000, taxRateId: "r-bc-gst" },
      { title: "PST", ratePpm: 70_000, taxRateId: "r-bc-pst" },
    ]);
    const ship: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: null, ratePpm: 1000 };
    expect(resolveShippingRates(bc, ALL_RATES, [ship])).toEqual([{ title: "GST + PST", ratePpm: 1000, taxRateId: null }]);
    expect(resolveShippingRates({ countryCode: "FR", provinceCode: null }, ALL_RATES, [ship])).toEqual([]);
  });

  it("dedupes titles when joining an override title", () => {
    const rates: TaxRateInput[] = [
      { id: "1", countryCode: "US", provinceCode: "CA", title: "Sales tax", ratePpm: 60_000 },
      { id: "2", countryCode: "US", provinceCode: "CA", title: "Sales tax", ratePpm: 10_000 },
    ];
    const o: TaxOverrideInput = { collectionId: "c", isShipping: false, countryCode: "US", provinceCode: "CA", ratePpm: 0 };
    expect(resolveLineRates({ countryCode: "US", provinceCode: "CA" }, ["c"], rates, [o])).toEqual([
      { title: "Sales tax", ratePpm: 0, taxRateId: null },
    ]);
  });
});

// ---------------------------------------------------------------- grand total

describe("computeTotalPrice", () => {
  it("adds tax on top for exclusive prices", () => {
    expect(computeTotalPrice({ subtotal: 1000, shipping: 500, totalTax: 300, taxesIncluded: false })).toBe(1800);
  });

  it("does not add tax again for inclusive prices", () => {
    expect(computeTotalPrice({ subtotal: 1200, shipping: 600, totalTax: 300, taxesIncluded: true })).toBe(1800);
  });

  it("works with a computeTax result end to end", () => {
    const lines = [line("l1", 1000), line("gc", 2500, { isGiftCard: true })];
    const r = computeTax(input({ lines, taxShipping: true, shipping: { amount: 500 } }));
    const subtotal = lines.reduce((a, l) => a + l.amount, 0);
    expect(computeTotalPrice({ subtotal, shipping: 500, totalTax: r.totalTax, taxesIncluded: r.taxesIncluded })).toBe(4300);
    expect(subtotal + 500 + r.taxAddedToTotal).toBe(4300);
  });

  it("zero everything → 0", () => {
    expect(computeTotalPrice({ subtotal: 0, shipping: 0, totalTax: 0, taxesIncluded: false })).toBe(0);
  });
});

// ---------------------------------------------------------------- aggregation

describe("aggregateTaxLines", () => {
  it("returns [] for no tax lines", () => {
    expect(aggregateTaxLines([])).toEqual([]);
  });

  it("sums by (title, ratePpm) in order of first appearance, shipping included", () => {
    const r = computeTax(
      input({
        address: { countryCode: "CA", provinceCode: "BC" },
        lines: [line("a", 1000), line("b", 2000)],
        taxShipping: true,
        shipping: { amount: 500 },
      }),
    );
    expect(aggregateTaxLines(r.taxLines)).toEqual([
      { title: "GST", ratePpm: 50_000, price: 50 + 100 + 25 },
      { title: "PST", ratePpm: 70_000, price: 70 + 140 + 35 },
    ]);
  });

  it("keeps the same title at different rates, and different titles at the same rate, apart", () => {
    const lines: ComputedTaxLine[] = [
      { lineId: "a", title: "VAT", ratePpm: 200_000, price: 200, taxRateId: "1" },
      { lineId: "b", title: "VAT", ratePpm: 50_000, price: 5, taxRateId: null },
      { lineId: "c", title: "GST", ratePpm: 50_000, price: 7, taxRateId: "2" },
      { lineId: null, title: "VAT", ratePpm: 200_000, price: 100, taxRateId: "1" },
    ];
    expect(aggregateTaxLines(lines)).toEqual([
      { title: "VAT", ratePpm: 200_000, price: 300 },
      { title: "VAT", ratePpm: 50_000, price: 5 },
      { title: "GST", ratePpm: 50_000, price: 7 },
    ]);
  });

  it("keeps zero-price groups and does not mutate its input", () => {
    const lines: ComputedTaxLine[] = [{ lineId: "a", title: "VAT", ratePpm: 0, price: 0, taxRateId: null }];
    const copy = structuredClone(lines);
    expect(aggregateTaxLines(lines)).toEqual([{ title: "VAT", ratePpm: 0, price: 0 }]);
    expect(lines).toEqual(copy);
  });

  it("aggregated total equals totalTax", () => {
    const r = computeTax(input({ lines: [line("a", 333), line("b", 667)], taxShipping: true, shipping: { amount: 1 } }));
    expect(aggregateTaxLines(r.taxLines).reduce((a, t) => a + t.price, 0)).toBe(r.totalTax);
  });
});

// ---------------------------------------------------------------- tax address

describe("pickTaxAddress", () => {
  const pickup = { countryCode: "FR", provinceCode: null };
  const shipping = { countryCode: "CA", provinceCode: "BC" };
  const billing = { countryCode: "GB", provinceCode: null };
  const store = { countryCode: "US", provinceCode: "NY" };

  it("pickup orders use the pickup location's address", () => {
    expect(pickTaxAddress({ isPickup: true, pickupAddress: pickup, shippingAddress: shipping, billingAddress: billing, storeAddress: store })).toEqual(pickup);
  });

  it("pickup without a location address falls back to the store address", () => {
    expect(pickTaxAddress({ isPickup: true, pickupAddress: null, shippingAddress: shipping, billingAddress: billing, storeAddress: store })).toEqual(store);
  });

  it("otherwise shipping ?? billing ?? store", () => {
    const base = { isPickup: false, pickupAddress: pickup, storeAddress: store };
    expect(pickTaxAddress({ ...base, shippingAddress: shipping, billingAddress: billing })).toEqual(shipping);
    expect(pickTaxAddress({ ...base, shippingAddress: null, billingAddress: billing })).toEqual(billing);
    expect(pickTaxAddress({ ...base, shippingAddress: null, billingAddress: null })).toEqual(store);
  });

  it("skips addresses without a country and returns null when none is usable", () => {
    const blank = { countryCode: "  ", provinceCode: "BC" };
    expect(pickTaxAddress({ isPickup: false, pickupAddress: null, shippingAddress: blank, billingAddress: billing, storeAddress: store })).toEqual(billing);
    expect(pickTaxAddress({ isPickup: false, pickupAddress: null, shippingAddress: null, billingAddress: null, storeAddress: null })).toBeNull();
    expect(pickTaxAddress({ isPickup: true, pickupAddress: blank, shippingAddress: shipping, billingAddress: null, storeAddress: null })).toBeNull();
  });
});

// ---------------------------------------------------------------- adversarial review

describe("review — money safety", () => {
  it("throws instead of silently losing precision when totalTax passes 2^53", () => {
    // each tax line is safe on its own; their sum (2^53 + 1) is not representable
    const rates = [{ id: "r", countryCode: "GB", provinceCode: null, title: "VAT", ratePpm: 1_000_000 }];
    const lines = [line("a", Number.MAX_SAFE_INTEGER), line("b", 2)];
    expect(() => computeTax(input({ rates, lines }))).toThrow(RangeError);
  });

  it("computeTotalPrice rejects fractional, negative, NaN or unsafe money", () => {
    const ok = { subtotal: 1000, shipping: 500, totalTax: 300, taxesIncluded: false };
    expect(() => computeTotalPrice({ ...ok, subtotal: 10.5 })).toThrow(RangeError);
    expect(() => computeTotalPrice({ ...ok, shipping: -1 })).toThrow(RangeError);
    expect(() => computeTotalPrice({ ...ok, totalTax: Number.NaN })).toThrow(RangeError);
    expect(() => computeTotalPrice({ ...ok, subtotal: Number.MAX_SAFE_INTEGER + 2 })).toThrow(RangeError);
    // validated even when the tax is not added (inclusive prices)
    expect(() => computeTotalPrice({ ...ok, totalTax: 0.5, taxesIncluded: true })).toThrow(RangeError);
  });

  it("computeTotalPrice rejects a total that is no longer a safe integer", () => {
    expect(() =>
      computeTotalPrice({ subtotal: Number.MAX_SAFE_INTEGER, shipping: 0, totalTax: 2, taxesIncluded: false }),
    ).toThrow(RangeError);
  });

  it("aggregateTaxLines rejects a group total that is no longer a safe integer", () => {
    const big: ComputedTaxLine[] = [
      { lineId: "a", title: "VAT", ratePpm: 200_000, price: Number.MAX_SAFE_INTEGER, taxRateId: "1" },
      { lineId: "b", title: "VAT", ratePpm: 200_000, price: 2, taxRateId: "1" },
    ];
    expect(() => aggregateTaxLines(big)).toThrow(RangeError);
  });

  it("the sum helper also refuses a fractional running total", () => {
    const frac: ComputedTaxLine[] = [
      { lineId: "a", title: "VAT", ratePpm: 200_000, price: 1, taxRateId: "1" },
      { lineId: "b", title: "VAT", ratePpm: 200_000, price: 0.5, taxRateId: "1" },
    ];
    expect(() => aggregateTaxLines(frac)).toThrow(RangeError);
  });
});

describe("review — rate validation does not depend on input order", () => {
  const good: TaxOverrideInput = { collectionId: "a", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 50_000 };
  const bad: TaxOverrideInput = { collectionId: "b", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: Number.NaN };
  const both = line("x", 1000, { collectionIds: ["a", "b"] });

  it("an invalid override rate that matches the line throws whether it comes first or last", () => {
    expect(() => computeTax(input({ overrides: [bad, good], lines: [both] }))).toThrow(RangeError);
    expect(() => computeTax(input({ overrides: [good, bad], lines: [both] }))).toThrow(RangeError);
  });

  it("an invalid shipping override rate throws whether it comes first or last", () => {
    const s1: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "GB", provinceCode: null, ratePpm: 10_000 };
    const s2: TaxOverrideInput = { ...s1, ratePpm: 0.5 };
    expect(() => computeTax(input({ taxShipping: true, shipping: { amount: 100 }, overrides: [s1, s2] }))).toThrow(RangeError);
    expect(() => computeTax(input({ taxShipping: true, shipping: { amount: 100 }, overrides: [s2, s1] }))).toThrow(RangeError);
  });
});

describe("review — exported rate helpers with an unusable address", () => {
  const blankRate: TaxRateInput = { id: "blank", countryCode: "", provinceCode: null, title: "X", ratePpm: 100_000 };
  const blankOverride: TaxOverrideInput = { collectionId: "c", isShipping: false, countryCode: " ", provinceCode: null, ratePpm: 1 };
  const blankShip: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "", provinceCode: null, ratePpm: 1 };
  const noCountry = { countryCode: "  ", provinceCode: null };

  it("resolveLineRates returns no rates for an address without a country", () => {
    expect(resolveLineRates(noCountry, ["c"], [blankRate], [])).toEqual([]);
    expect(resolveLineRates(noCountry, ["c"], [blankRate], [blankOverride])).toEqual([]);
  });

  it("resolveShippingRates returns no rates for an address without a country", () => {
    expect(resolveShippingRates(noCountry, [blankRate], [])).toEqual([]);
    expect(resolveShippingRates(noCountry, [blankRate], [blankShip])).toEqual([]);
  });
});

describe("review — inclusive prices", () => {
  it("per-line half-up with several rows (pinned): 1000 at 5% + 7% → 45 + 63", () => {
    // exact shares 44.64 and 62.5; each tax line rounds half up on its own (spec), so the sum is 108,
    // one more than rounding the combined 107.14. This is the documented per-tax-line rule.
    const r = computeTax(
      input({ taxesIncluded: true, address: { countryCode: "CA", provinceCode: "BC" }, lines: [line("l1", 1000)] }),
    );
    expect(r.taxLines.map((t) => t.price)).toEqual([45, 63]);
  });

  it("the tax included in a price never exceeds the price, even with extreme stacked rates", () => {
    // 2 at three rows of 100%: each row alone rounds 0.5 up to 1, which would extract 3 from a price of 2
    const rates: TaxRateInput[] = [1, 2, 3].map((i) => ({ id: `r${i}`, countryCode: "XX", provinceCode: null, title: `T${i}`, ratePpm: 1_000_000 }));
    const r = computeTax(input({ taxesIncluded: true, rates, address: { countryCode: "XX", provinceCode: null }, lines: [line("l", 2)] }));
    expect(r.totalTax).toBeLessThanOrEqual(2);
    expect(r.taxLines.map((t) => t.price)).toEqual([1, 1, 0]); // excess trimmed from the last row
    const ship = computeTax(
      input({ taxesIncluded: true, taxShipping: true, rates, address: { countryCode: "XX", provinceCode: null }, shipping: { amount: 2 } }),
    );
    expect(ship.totalTax).toBeLessThanOrEqual(2);
  });

  it("does not trim when the included tax equals the price exactly (boundary)", () => {
    const halves: TaxRateInput[] = [1, 2].map((i) => ({ id: `h${i}`, countryCode: "XX", provinceCode: null, title: `H${i}`, ratePpm: 500_000 }));
    const two = computeTax(input({ taxesIncluded: true, rates: halves, address: { countryCode: "XX", provinceCode: null }, lines: [line("l", 2)] }));
    expect(two.taxLines.map((t) => t.price)).toEqual([1, 1]);
    // single row at 100%: the spec's round(1 × r / (1 + r)) = round(0.5) = 1, equal to the price, kept
    const full: TaxRateInput[] = [{ id: "f", countryCode: "XX", provinceCode: null, title: "F", ratePpm: 1_000_000 }];
    const one = computeTax(input({ taxesIncluded: true, rates: full, address: { countryCode: "XX", provinceCode: null }, lines: [line("l", 1)] }));
    expect(one.taxLines.map((t) => t.price)).toEqual([1]);
  });

  it("with realistic stacked rates the included tax stays within rounding of the exact share and below the price", () => {
    const rates: TaxRateInput[] = [
      { id: "g", countryCode: "CA", provinceCode: "QC", title: "GST", ratePpm: 50_000 },
      { id: "q", countryCode: "CA", provinceCode: "QC", title: "QST", ratePpm: 99_750 },
    ];
    for (let p = 0; p <= 3000; p++) {
      const r = computeTax(input({ taxesIncluded: true, rates, address: { countryCode: "CA", provinceCode: "QC" }, lines: [line("l", p)] }));
      const exact = (p * 149_750) / 1_149_750;
      expect(r.totalTax).toBeLessThanOrEqual(p);
      expect(Math.abs(r.totalTax - exact)).toBeLessThanOrEqual(1);
    }
  });

  it("single rate: extracting tax from net + exclusive tax gives back exactly the exclusive tax", () => {
    for (const rate of [1, 50_000, 70_000, 175_000, 200_000, 250_000, 1_000_000]) {
      for (let net = 0; net <= 2000; net++) {
        const t = taxForAmount(net, rate, false);
        expect(taxForAmount(net + t, rate, true)).toBe(t);
      }
    }
  });
});

describe("review — overlapping rules and structure", () => {
  it("a province-level override for another province does not block the country-level override", () => {
    const booksON: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "CA", provinceCode: "ON", ratePpm: 1 };
    const booksCA: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: "CA", provinceCode: null, ratePpm: 10_000 };
    const r = computeTax(
      input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [booksON, booksCA], lines: [line("b", 1000, { collectionIds: ["books"] })] }),
    );
    expect(r.taxLines).toEqual([{ lineId: "b", title: "GST + PST", ratePpm: 10_000, price: 10, taxRateId: null }]);
  });

  it("override codes are matched trimmed and case-insensitively", () => {
    const o: TaxOverrideInput = { collectionId: "books", isShipping: false, countryCode: " ca", provinceCode: "bc ", ratePpm: 30_000 };
    const r = computeTax(input({ address: { countryCode: "CA", provinceCode: "BC" }, overrides: [o], lines: [line("b", 1000, { collectionIds: ["books"] })] }));
    expect(r.taxLines.map((t) => t.ratePpm)).toEqual([30_000]);
  });

  it("an override never makes a non-taxable line or a gift card taxable", () => {
    const o: TaxOverrideInput = { collectionId: "c", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 100_000 };
    const r = computeTax(
      input({
        overrides: [o],
        lines: [line("nt", 1000, { taxable: false, collectionIds: ["c"] }), line("gc", 1000, { isGiftCard: true, collectionIds: ["c"] })],
      }),
    );
    expect(r.taxLines).toEqual([]);
  });

  it("the same province code in another country does not match", () => {
    const auWA: TaxRateInput = { id: "au-wa", countryCode: "AU", provinceCode: "WA", title: "GST", ratePpm: 100_000 };
    const r = computeTax(input({ rates: [auWA], address: { countryCode: "US", provinceCode: "WA" }, lines: [line("l", 1000)] }));
    expect(r.taxLines).toEqual([]);
  });

  it("taxing lines together equals taxing them one by one (per-line rounding, no cross-line drift)", () => {
    const lines = [line("a", 333), line("b", 1), line("c", 12_345, { collectionIds: ["books"] }), line("d", 0)];
    const overrides: TaxOverrideInput[] = [{ collectionId: "books", isShipping: false, countryCode: "CA", provinceCode: null, ratePpm: 10_000 }];
    const base = { address: { countryCode: "CA", provinceCode: "BC" }, overrides };
    for (const taxesIncluded of [false, true]) {
      const together = computeTax(input({ ...base, taxesIncluded, lines }));
      const apart = lines.flatMap((l) => computeTax(input({ ...base, taxesIncluded, lines: [l] })).taxLines);
      expect(together.taxLines).toEqual(apart);
      expect(together.totalTax).toBe(sum(apart));
    }
  });

  it("is pure: repeated calls give equal results and never mutate the input", () => {
    const i = input({
      taxesIncluded: true,
      taxShipping: true,
      address: { countryCode: "ca", provinceCode: " bc" },
      lines: [line("a", 999, { collectionIds: ["x"] })],
      shipping: { amount: 450 },
    });
    const copy = structuredClone(i);
    const first = computeTax(i);
    expect(computeTax(i)).toEqual(first);
    expect(i).toEqual(copy);
  });

  it("a tax-exempt customer on tax-inclusive prices pays the full listed price (Shopify help center)", () => {
    const r = computeTax(input({ taxesIncluded: true, taxExempt: true, lines: [line("l", 1200)], taxShipping: true, shipping: { amount: 600 } }));
    expect(computeTotalPrice({ subtotal: 1200, shipping: 600, totalTax: r.totalTax, taxesIncluded: true })).toBe(1800);
    expect(r.taxAddedToTotal).toBe(0);
  });
});

// ---------------------------------------------------------------- adversarial review, round 2

describe("review 2 — overrides across several collections of one line", () => {
  const BC = { countryCode: "CA", provinceCode: "BC" };
  const o = (collectionId: string, provinceCode: string | null, ratePpm: number): TaxOverrideInput => ({
    collectionId,
    isShipping: false,
    countryCode: "CA",
    provinceCode,
    ratePpm,
  });

  it("a province override on one collection does not hide a cheaper country override on another collection", () => {
    // books is 9% in BC; sale items are 1% anywhere in Canada. A book on sale gets the lowest rate that
    // applies to one of its collections (1%), not the 9% just because it is written at the province level.
    const r = computeTax(input({ address: BC, overrides: [o("books", "BC", 90_000), o("sale", null, 10_000)], lines: [line("x", 1000, { collectionIds: ["books", "sale"] })] }));
    expect(r.taxLines).toEqual([{ lineId: "x", title: "GST + PST", ratePpm: 10_000, price: 10, taxRateId: null }]);
  });

  it("each collection still prefers its own province override, then the lowest across collections wins", () => {
    // books: BC 9% refines CA 1% → 9%; sale: CA 5% → 5%; lowest of (9%, 5%) = 5%
    const overrides = [o("books", null, 10_000), o("books", "BC", 90_000), o("sale", null, 50_000)];
    const r = computeTax(input({ address: BC, overrides, lines: [line("x", 1000, { collectionIds: ["books", "sale"] })] }));
    expect(r.taxLines.map((t) => [t.ratePpm, t.price])).toEqual([[50_000, 50]]);
  });

  it("a collection whose override is refined upward at the province level does not fall back to its country rate", () => {
    const r = computeTax(input({ address: BC, overrides: [o("books", null, 10_000), o("books", "BC", 90_000)], lines: [line("x", 1000, { collectionIds: ["books"] })] }));
    expect(r.taxLines.map((t) => t.ratePpm)).toEqual([90_000]);
  });

  it("the result does not depend on the order of the override rows (the DB returns them unordered)", () => {
    const overrides = [o("books", null, 10_000), o("books", "BC", 90_000), o("sale", null, 50_000), o("kids", "BC", 70_000), o("kids", "ON", 0)];
    const lines = [line("x", 1000, { collectionIds: ["books", "sale", "kids"] }), line("y", 777, { collectionIds: ["kids"] })];
    const expected = computeTax(input({ address: BC, overrides, lines }));
    expect(expected.taxLines.map((t) => t.ratePpm)).toEqual([50_000, 70_000]);
    const permutations = [[4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [1, 4, 0, 3, 2]];
    for (const order of permutations) {
      expect(computeTax(input({ address: BC, overrides: order.map((i) => overrides[i]), lines }))).toEqual(expected);
    }
  });

  it("an invalid override rate in a competing collection throws, whichever collection it belongs to", () => {
    const bad = o("sale", null, -1);
    expect(() => computeTax(input({ address: BC, overrides: [o("books", "BC", 90_000), bad], lines: [line("x", 1000, { collectionIds: ["books", "sale"] })] }))).toThrow(RangeError);
    expect(() => computeTax(input({ address: BC, overrides: [bad, o("books", "BC", 90_000)], lines: [line("x", 1000, { collectionIds: ["books", "sale"] })] }))).toThrow(RangeError);
  });

  it("a malformed row that is shadowed within its own collection does not compete and does not throw", () => {
    // books' BC row refines its CA row, so the CA row never competes for a BC address (only competing rows are validated)
    const r = computeTax(input({ address: BC, overrides: [o("books", null, -1), o("books", "BC", 90_000)], lines: [line("x", 1000, { collectionIds: ["books"] })] }));
    expect(r.taxLines.map((t) => t.ratePpm)).toEqual([90_000]);
  });

  it("resolveLineRates exposes the same per-collection choice", () => {
    expect(resolveLineRates(BC, ["books", "sale"], ALL_RATES, [o("books", "BC", 90_000), o("sale", null, 10_000)])).toEqual([
      { title: "GST + PST", ratePpm: 10_000, taxRateId: null },
    ]);
  });
});

describe("review 2 — aggregateTaxLines validates every price", () => {
  const t = (price: number, ratePpm = 200_000): ComputedTaxLine => ({ lineId: "a", title: "VAT", ratePpm, price, taxRateId: null });

  it("rejects a fractional price even when it is alone in its group", () => {
    expect(() => aggregateTaxLines([t(0.5)])).toThrow(RangeError);
  });

  it("rejects fractional prices whose running total happens to be an integer", () => {
    // 0.5 + 0.5 = 1 would otherwise pass the sum check and hide two invalid prices
    expect(() => aggregateTaxLines([t(0.5), t(0.5)])).toThrow(RangeError);
  });

  it("rejects negative and NaN prices and invalid rates", () => {
    expect(() => aggregateTaxLines([t(-5)])).toThrow(RangeError);
    expect(() => aggregateTaxLines([t(7), t(-2)])).toThrow(RangeError);
    expect(() => aggregateTaxLines([t(Number.NaN)])).toThrow(RangeError);
    expect(() => aggregateTaxLines([t(1, Number.NaN)])).toThrow(RangeError);
  });
});

describe("review 2 — negative zero", () => {
  it("a -0 amount is taxed as 0 and never yields a -0 tax price", () => {
    for (const taxesIncluded of [false, true]) {
      const r = computeTax(input({ taxesIncluded, lines: [line("z", -0)], taxShipping: true, shipping: { amount: -0 } }));
      expect(r.taxLines).toHaveLength(2);
      for (const x of r.taxLines) expect(Object.is(x.price, 0)).toBe(true);
      expect(Object.is(r.totalTax, 0)).toBe(true);
    }
  });

  it("aggregateTaxLines turns a -0 price into 0", () => {
    const [g] = aggregateTaxLines([{ lineId: "a", title: "VAT", ratePpm: 0, price: -0, taxRateId: null }]);
    expect(Object.is(g.price, 0)).toBe(true);
  });
});

describe("review 2 — missing codes at runtime (JSON snapshots, untyped callers)", () => {
  const GB = { countryCode: "GB", provinceCode: null };

  it("an address without a provinceCode field is treated as having no province", () => {
    const addr = { countryCode: "GB" } as unknown as TaxAddress;
    const r = computeTax(input({ address: addr, lines: [line("l", 1000)] }));
    expect(r.totalTax).toBe(200);
  });

  it("an address without a countryCode field counts as no address", () => {
    const addr = { provinceCode: "BC" } as unknown as TaxAddress;
    expect(computeTax(input({ address: addr, lines: [line("l", 1000)] })).taxLines).toEqual([]);
    expect(pickTaxAddress({ isPickup: false, pickupAddress: null, shippingAddress: addr, billingAddress: null, storeAddress: GB })).toEqual(GB);
  });

  it("rate and override rows without a provinceCode field are country-level rows", () => {
    const rate = { id: "u", countryCode: "GB", title: "VAT", ratePpm: 200_000 } as unknown as TaxRateInput;
    expect(computeTax(input({ rates: [rate], lines: [line("l", 1000)] })).taxLines.map((x) => x.taxRateId)).toEqual(["u"]);
    const ov = { collectionId: "c", isShipping: false, countryCode: "GB", ratePpm: 0 } as unknown as TaxOverrideInput;
    const r = computeTax(input({ overrides: [ov], lines: [line("l", 1000, { collectionIds: ["c"] })] }));
    expect(r.taxLines.map((x) => [x.ratePpm, x.taxRateId])).toEqual([[0, null]]);
  });
});

describe("review 2 — shipping override edge cases", () => {
  it("an override flagged isShipping applies to shipping even when it also names a collection", () => {
    const ship: TaxOverrideInput = { collectionId: "books", isShipping: true, countryCode: "GB", provinceCode: null, ratePpm: 50_000 };
    const r = computeTax(input({ taxShipping: true, overrides: [ship], shipping: { amount: 1000 } }));
    expect(r.taxLines).toEqual([{ lineId: null, title: "VAT", ratePpm: 50_000, price: 50, taxRateId: null }]);
  });

  it("a shipping override for another province does not block the country-level shipping override", () => {
    const shipON: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: "ON", ratePpm: 1 };
    const shipCA: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: null, ratePpm: 10_000 };
    const r = computeTax(input({ taxShipping: true, address: { countryCode: "CA", provinceCode: "BC" }, overrides: [shipON, shipCA], shipping: { amount: 1000 } }));
    expect(r.taxLines.map((t) => t.ratePpm)).toEqual([10_000]);
  });

  it("inclusive shipping with a shipping override extracts at the override rate only", () => {
    const ship: TaxOverrideInput = { collectionId: null, isShipping: true, countryCode: "CA", provinceCode: "BC", ratePpm: 50_000 };
    const r = computeTax(input({ taxesIncluded: true, taxShipping: true, address: { countryCode: "CA", provinceCode: "BC" }, overrides: [ship], shipping: { amount: 1050 } }));
    expect(r.taxLines.map((t) => [t.title, t.price])).toEqual([["GST + PST", 50]]);
    expect(r.taxAddedToTotal).toBe(0);
  });
});

describe("review 2 — boundaries and properties", () => {
  it("a line of MAX_SAFE_INTEGER at 100% is exact; one more minor unit of tax overflows and throws", () => {
    const rates = [{ id: "r", countryCode: "GB", provinceCode: null, title: "VAT", ratePpm: 1_000_000 }];
    const ok = computeTax(input({ rates, lines: [line("big", Number.MAX_SAFE_INTEGER)] }));
    expect(ok.totalTax).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => computeTax(input({ rates, lines: [line("big", Number.MAX_SAFE_INTEGER)], taxShipping: true, shipping: { amount: 1 } }))).toThrow(RangeError);
  });

  it("an inclusive 0% override deducts nothing from the price", () => {
    const zero: TaxOverrideInput = { collectionId: "kids", isShipping: false, countryCode: "GB", provinceCode: null, ratePpm: 0 };
    const r = computeTax(input({ taxesIncluded: true, overrides: [zero], lines: [line("k", 1200, { collectionIds: ["kids"] })] }));
    expect(r.taxLines.map((t) => t.price)).toEqual([0]);
    expect(computeTotalPrice({ subtotal: 1200, shipping: 0, totalTax: r.totalTax, taxesIncluded: true })).toBe(1200);
  });

  it("matches an exact rational reference on seeded random carts", () => {
    // tiny deterministic LCG so the test is reproducible
    let seed = 20260913;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
    const halfUp = (n: bigint, d: bigint) => Number((BigInt(2) * n + d) / (BigInt(2) * d));
    for (let i = 0; i < 400; i++) {
      const rows: TaxRateInput[] = Array.from({ length: int(1, 3) }, (_, k) => ({ id: `r${k}`, countryCode: "XX", provinceCode: null, title: `T${k}`, ratePpm: int(0, 300_000) }));
      const combined = rows.reduce((a, r) => a + r.ratePpm, 0);
      const amounts = Array.from({ length: int(1, 4) }, () => int(0, 5_000_000));
      for (const taxesIncluded of [false, true]) {
        const r = computeTax(input({ taxesIncluded, rates: rows, address: { countryCode: "XX", provinceCode: null }, lines: amounts.map((a, k) => line(`l${k}`, a)) }));
        const expected = amounts.flatMap((a) =>
          rows.map((row) => halfUp(BigInt(a) * BigInt(row.ratePpm), BigInt(taxesIncluded ? 1_000_000 + combined : 1_000_000))),
        );
        expect(r.taxLines.map((t) => t.price)).toEqual(expected);
        expect(r.totalTax).toBe(sum(r.taxLines));
        expect(aggregateTaxLines(r.taxLines).reduce((a, t) => a + t.price, 0)).toBe(r.totalTax);
        if (taxesIncluded) amounts.forEach((a, k) => expect(sum(r.taxLines.filter((t) => t.lineId === `l${k}`))).toBeLessThanOrEqual(a));
      }
    }
  });
});
