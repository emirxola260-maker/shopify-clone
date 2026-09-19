import { describe, expect, it } from "vitest";
import { namesSentence, unshippedCountries } from "@/app/(platform)/store/[handle]/settings/markets/shipping-gap";

/**
 * Settings › Markets warns when a market prices a country the store never ships to (docs/PLAN.md
 * Phase 7, wave B). Which countries those are, and how they are read out, are the two pure rules
 * behind that warning — pinned here because the screen itself is a client component, and a filter
 * written inline in JSX is one nothing can fail on.
 *
 * The store-wide half of the rule (what "ships everywhere" means) is the checkout's own, tested in
 * tests/unit/commerce/shipping.test.ts and read through `shippingCountryCodesForStore` in
 * tests/integration/markets.test.ts.
 */

const country = (code: string, name = code) => ({ code, name });

describe("the countries a market names and no zone covers", () => {
  it("is empty when the store ships everywhere, whatever the market names", () => {
    // null is not the empty set: it is every store with a rest-of-world zone, and it warns about
    // nothing. Reading it as "covers nothing" would flag every country of every market instead.
    expect(unshippedCountries([country("NO", "Norway"), country("IS", "Iceland")], null)).toEqual([]);
  });

  it("names exactly the countries outside the zones, in the market's own order", () => {
    const shipsTo = new Set(["US", "NO"]);
    const gap = unshippedCountries([country("NO", "Norway"), country("IS", "Iceland"), country("DK", "Denmark")], shipsTo);
    expect(gap.map((c) => c.code)).toEqual(["IS", "DK"]);
  });

  it("is empty when every country the market names is covered", () => {
    expect(unshippedCountries([country("NO"), country("IS")], new Set(["IS", "NO", "US"]))).toEqual([]);
    expect(unshippedCountries([], new Set(["US"]))).toEqual([]);
  });

  it("compares codes as they are stored, never case-folded", () => {
    // the zone codes come back from the database unnormalized on purpose (src/lib/commerce/shipping.ts),
    // and the market's codes are written the same way, so folding one side here would invent a match
    expect(unshippedCountries([country("NO", "Norway")], new Set(["no"])).map((c) => c.code)).toEqual(["NO"]);
  });
});

describe("how the warning reads the countries out", () => {
  it("names up to three and counts the rest", () => {
    expect(namesSentence([{ name: "Norway" }])).toBe("Norway");
    expect(namesSentence([{ name: "Iceland" }, { name: "Norway" }])).toBe("Iceland and Norway");
    expect(namesSentence([{ name: "Iceland" }, { name: "Norway" }, { name: "Denmark" }])).toBe("Iceland, Norway and Denmark");
    expect(namesSentence([{ name: "Iceland" }, { name: "Norway" }, { name: "Denmark" }, { name: "Sweden" }])).toBe("Iceland, Norway, Denmark and 1 more");
    expect(namesSentence([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }, { name: "E" }])).toBe("A, B, C and 2 more");
  });

  it("says nothing for no countries, which is the case the screen never renders", () => {
    expect(namesSentence([])).toBe("");
  });
});
