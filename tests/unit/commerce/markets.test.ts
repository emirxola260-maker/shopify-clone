import { describe, expect, it } from "vitest";
import {
  applyMarketToCard,
  applyMarketToProduct,
  baseMarket,
  formatChargedMoney,
  formatMarketMoney,
  isPresenting,
  marketPrice,
  marketPricing,
  pickCountry,
  pickMarket,
  presentAmount,
  toBaseAmount,
  type MarketPricing,
  type RoutableMarket,
} from "@/lib/commerce/markets";
import { marketInputSchema } from "@/lib/schemas/market";

// ---------------------------------------------------------------- fixtures

function market(over: Partial<RoutableMarket> = {}): RoutableMarket {
  return {
    id: "m-nordics",
    name: "Nordics",
    status: "ACTIVE",
    isPrimary: false,
    priceAdjustmentBps: 1000,
    currencyCode: "EUR",
    displayRate: "1.085",
    countryCodes: ["IS", "NO", "DK"],
    ...over,
  };
}

const PRIMARY: RoutableMarket = { id: "m-primary", name: "Primary market", status: "ACTIVE", isPrimary: true, priceAdjustmentBps: 0, currencyCode: null, displayRate: null, countryCodes: [] };

const EUR_AT_10: MarketPricing = marketPricing(market(), "USD");

// ---------------------------------------------------------------- the adjustment

describe("marketPrice", () => {
  it("rounds half up, per unit", () => {
    // 4999 × 1.1 = 5498.9
    expect(marketPrice(4999, 1000)).toBe(5499);
    // the rule the line total relies on: round the unit, then multiply
    expect(marketPrice(999, 1000) * 3).toBe(1099 * 3);
  });

  it("is the identity at 0 bps and floors at 0", () => {
    expect(marketPrice(4999, 0)).toBe(4999);
    expect(marketPrice(0, 1000)).toBe(0);
    expect(marketPrice(4999, -9000)).toBe(500);
    expect(marketPrice(4, -9000)).toBe(0);
  });

  it("doubles a price at the top of the range", () => {
    expect(marketPrice(5000, 10_000)).toBe(10_000);
  });
});

// ---------------------------------------------------------------- routing

describe("pickMarket", () => {
  it("prefers an ACTIVE market that claims the country", () => {
    expect(pickMarket([PRIMARY, market()], "IS")?.id).toBe("m-nordics");
    expect(pickMarket([PRIMARY, market()], "is")?.id).toBe("m-nordics");
  });

  it("ignores a DRAFT market, so its countries fall back to the primary one", () => {
    expect(pickMarket([PRIMARY, market({ status: "DRAFT" })], "IS")?.id).toBe("m-primary");
  });

  it("gives an unclaimed country, and a request with no country, the primary market", () => {
    expect(pickMarket([PRIMARY, market()], "FR")?.id).toBe("m-primary");
    expect(pickMarket([PRIMARY, market()], null)?.id).toBe("m-primary");
  });

  it("answers null for a store with no markets at all", () => {
    expect(pickMarket([], "IS")).toBeNull();
  });
});

describe("pickCountry", () => {
  it("takes the checkout cookie first, then the edge header, then the store", () => {
    expect(pickCountry({ cookie: "IS", header: "DE", storeCountry: "US" })).toBe("IS");
    expect(pickCountry({ cookie: null, header: "de", storeCountry: "US" })).toBe("DE");
    expect(pickCountry({ cookie: null, header: null, storeCountry: "US" })).toBe("US");
    expect(pickCountry({})).toBeNull();
  });

  it("ignores a malformed cookie and the XX placeholder, and falls through", () => {
    expect(pickCountry({ cookie: "not-a-country", header: "DE" })).toBe("DE");
    expect(pickCountry({ cookie: "XX", header: "DE" })).toBe("DE");
    expect(pickCountry({ header: "XX", storeCountry: "US" })).toBe("US");
  });
});

// ---------------------------------------------------------------- presentment

describe("presentAmount", () => {
  it("converts USD to EUR at the merchant's rate, half up", () => {
    // the doneWhen example: $50.00 in a +10% market, shown in EUR at 1.085
    expect(presentAmount(marketPrice(5000, 1000), EUR_AT_10)).toBe(5968);
    expect(formatMarketMoney(marketPrice(5000, 1000), EUR_AT_10)).toBe("€59.68 EUR");
    expect(formatChargedMoney(marketPrice(5000, 1000), EUR_AT_10)).toBe("$55.00 USD");
  });

  it("crosses minor-unit digits in both directions", () => {
    const jpy = marketPricing(market({ currencyCode: "JPY", displayRate: "147.5", priceAdjustmentBps: 0 }), "USD");
    // $50.00 × 147.5 = ¥7375, and yen have no minor unit
    expect(presentAmount(5000, jpy)).toBe(7375);
    expect(formatMarketMoney(5000, jpy)).toBe("¥7,375 JPY");

    const kwd = marketPricing(market({ currencyCode: "KWD", displayRate: "0.307", priceAdjustmentBps: 0 }), "USD");
    // $50.00 × 0.307 = 15.350 KWD, three decimals
    expect(presentAmount(5000, kwd)).toBe(15_350);

    // a rate an Int in micros could not have held at all
    const vnd = marketPricing(market({ currencyCode: "VND", displayRate: "25000", priceAdjustmentBps: 0 }), "USD");
    expect(presentAmount(5000, vnd)).toBe(1_250_000);
  });

  it("does nothing without a display currency, or when it is the store's own", () => {
    expect(isPresenting(baseMarket("USD"))).toBe(false);
    expect(presentAmount(5000, baseMarket("USD"))).toBe(5000);
    expect(formatMarketMoney(5000, baseMarket("USD"))).toBe("$50.00");

    const same = marketPricing(market({ currencyCode: "USD", displayRate: "1" }), "USD");
    expect(isPresenting(same)).toBe(false);
    expect(same.displayCurrency).toBeNull();
  });
});

describe("toBaseAmount", () => {
  it("round-trips a filter bound back to a catalogue price, within one minor unit", () => {
    for (const base of [999, 1000, 2599, 5000, 12_345]) {
      const shown = presentAmount(marketPrice(base, EUR_AT_10.priceAdjustmentBps), EUR_AT_10);
      expect(Math.abs(toBaseAmount(shown, EUR_AT_10) - base)).toBeLessThanOrEqual(1);
    }
  });

  it("undoes the adjustment on its own when nothing is converted", () => {
    const usdPlus10 = marketPricing(market({ currencyCode: null, displayRate: null }), "USD");
    expect(toBaseAmount(5500, usdPlus10)).toBe(5000);
    expect(toBaseAmount(5000, baseMarket("USD"))).toBe(5000);
  });
});

// ---------------------------------------------------------------- mappers

describe("mappers", () => {
  it("prices a card and every variant of a product in the market", () => {
    const card = applyMarketToCard({ id: "p1", price: 5000, compareAtPrice: 6000 }, EUR_AT_10);
    expect(card).toEqual({ id: "p1", price: 5500, compareAtPrice: 6600 });

    const product = applyMarketToProduct({ title: "Tee", variants: [{ price: 5000, compareAtPrice: null }, { price: 999, compareAtPrice: 1299 }] }, EUR_AT_10);
    expect(product.variants).toEqual([
      { price: 5500, compareAtPrice: null },
      { price: 1099, compareAtPrice: 1429 },
    ]);
    expect(product.title).toBe("Tee");
  });

  it("hands back the very same object when the market adjusts nothing", () => {
    const card = { id: "p1", price: 5000, compareAtPrice: null };
    expect(applyMarketToCard(card, baseMarket("USD"))).toBe(card);
  });
});

// ---------------------------------------------------------------- the form's rules

describe("marketInputSchema", () => {
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Nordics",
    countryCodes: ["IS"],
    status: "ACTIVE",
    priceAdjustmentPercent: 10,
    displayCurrencyCode: "EUR",
    displayRate: "1.085",
    ...over,
  });

  it("derives the handle and stores the adjustment in basis points", () => {
    const parsed = marketInputSchema.parse(input({ name: "  Nordic Countries  " }));
    expect(parsed).toMatchObject({ name: "Nordic Countries", handle: "nordic-countries", priceAdjustmentBps: 1000, displayCurrencyCode: "EUR", displayRate: "1.085" });
    expect(marketInputSchema.parse(input({ priceAdjustmentPercent: -2.5 })).priceAdjustmentBps).toBe(-250);
  });

  const problem = (over: Record<string, unknown>) => {
    const result = marketInputSchema.safeParse(input(over));
    expect(result.success, "expected this input to be refused").toBe(false);
    return result.error!.issues.map((i) => i.message).join(" | ");
  };

  it("refuses a display currency without a rate, and a rate without a currency", () => {
    expect(problem({ displayRate: null })).toContain("Set an exchange rate for EUR");
    expect(problem({ displayCurrencyCode: null })).toContain("Choose the currency this rate is for");
    expect(marketInputSchema.parse(input({ displayCurrencyCode: null, displayRate: null })).displayCurrencyCode).toBeNull();
  });

  it("refuses a market with no countries and an adjustment outside the range", () => {
    expect(problem({ countryCodes: [] })).toContain("Give this market at least one country");
    expect(problem({ countryCodes: ["ZZ"] })).toContain("isn't a country");
    expect(problem({ priceAdjustmentPercent: 100.5 })).toContain("-90% and 100%");
    expect(problem({ priceAdjustmentPercent: -90.5 })).toContain("-90% and 100%");
    expect(problem({ priceAdjustmentPercent: 10.125 })).toContain("up to 2 decimals");
  });

  it("refuses a rate that isn't a positive decimal", () => {
    expect(problem({ displayRate: "0" })).toContain("more than 0");
    expect(problem({ displayRate: "1.0000005" })).toContain("up to 6 decimals");
    expect(problem({ displayRate: "one" })).toContain("up to 6 decimals");
    // a comma is a decimal separator where rates are written that way
    expect(marketInputSchema.parse(input({ displayRate: "1,085" })).displayRate).toBe("1.085");
  });
});
