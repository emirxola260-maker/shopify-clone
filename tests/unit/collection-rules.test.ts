import { describe, expect, it } from "vitest";
import { productMatchesRuleSet, ruleMatches, type ProductSnapshot } from "@/lib/catalog/collection-rules";

const shirt: ProductSnapshot = {
  title: "Organic Cotton T-Shirt",
  productType: "Shirts",
  vendor: "Acme",
  tags: ["summer", "Cotton"],
  variants: [
    { title: "S / Red", price: 2500, compareAtPrice: 3000, weightGrams: 200, inventory: 5 },
    { title: "M / Red", price: 2500, compareAtPrice: null, weightGrams: 220, inventory: 0 },
  ],
};

describe("collection rules", () => {
  it("matches text columns case-insensitively", () => {
    expect(ruleMatches(shirt, { column: "TITLE", relation: "CONTAINS", condition: "cotton" })).toBe(true);
    expect(ruleMatches(shirt, { column: "TYPE", relation: "EQUALS", condition: "shirts" })).toBe(true);
    expect(ruleMatches(shirt, { column: "VENDOR", relation: "NOT_EQUALS", condition: "acme" })).toBe(false);
    expect(ruleMatches(shirt, { column: "TITLE", relation: "STARTS_WITH", condition: "Organic" })).toBe(true);
  });
  it("tag equality against any tag", () => {
    expect(ruleMatches(shirt, { column: "TAG", relation: "EQUALS", condition: "cotton" })).toBe(true);
    expect(ruleMatches(shirt, { column: "TAG", relation: "EQUALS", condition: "winter" })).toBe(false);
  });
  it("variant numeric columns match if any variant matches", () => {
    expect(ruleMatches(shirt, { column: "VARIANT_PRICE", relation: "LESS_THAN", condition: "3000" })).toBe(true);
    expect(ruleMatches(shirt, { column: "VARIANT_WEIGHT", relation: "GREATER_THAN", condition: "210" })).toBe(true);
    expect(ruleMatches(shirt, { column: "VARIANT_INVENTORY", relation: "GREATER_THAN", condition: "10" })).toBe(false);
  });
  it("price reduced and compare-at set", () => {
    expect(ruleMatches(shirt, { column: "IS_PRICE_REDUCED", relation: "IS_SET", condition: "" })).toBe(true);
    expect(ruleMatches(shirt, { column: "VARIANT_COMPARE_AT_PRICE", relation: "IS_SET", condition: "" })).toBe(true);
  });
  it("all vs any", () => {
    const rules = [
      { column: "TAG" as const, relation: "EQUALS" as const, condition: "summer" },
      { column: "VENDOR" as const, relation: "EQUALS" as const, condition: "Other" },
    ];
    expect(productMatchesRuleSet(shirt, rules, false)).toBe(false);
    expect(productMatchesRuleSet(shirt, rules, true)).toBe(true);
    expect(productMatchesRuleSet(shirt, [], true)).toBe(false);
  });
});
