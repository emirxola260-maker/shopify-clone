import { describe, expect, it } from "vitest";
import { generateCombinations, normalizeOptions, optionValuesKey, reconcileVariants, variantTitle } from "@/lib/catalog/variants";

describe("variants", () => {
  it("normalizes options: trims, dedupes, drops empties, caps at 3", () => {
    expect(
      normalizeOptions([
        { name: " Size ", values: ["S", "M", " m ", ""] },
        { name: "size", values: ["X"] },
        { name: "Color", values: [] },
        { name: "Color", values: ["Red"] },
        { name: "A", values: ["1"] },
        { name: "B", values: ["1"] },
      ]),
    ).toEqual([
      { name: "Size", values: ["S", "M"] },
      { name: "Color", values: ["Red"] },
      { name: "A", values: ["1"] },
    ]);
  });

  it("generates the cartesian product with the first option varying slowest", () => {
    expect(generateCombinations([{ name: "Size", values: ["S", "M"] }, { name: "Color", values: ["Red", "Blue"] }])).toEqual([
      ["S", "Red"],
      ["S", "Blue"],
      ["M", "Red"],
      ["M", "Blue"],
    ]);
    expect(generateCombinations([])).toEqual([[]]);
  });

  it("titles and keys", () => {
    expect(variantTitle([])).toBe("Default Title");
    expect(variantTitle(["S", "Red"])).toBe("S / Red");
    expect(optionValuesKey(["S", "Red"])).toBe(optionValuesKey([" s", "RED "]));
    expect(optionValuesKey(["ab", "c"])).not.toBe(optionValuesKey(["a", "bc"]));
  });

  it("reconciles variants: keeps surviving combos, creates new, removes stale", () => {
    const existing = [
      { id: "a", optionValues: ["S", "Red"] },
      { id: "b", optionValues: ["M", "Red"] },
      { id: "c", optionValues: ["L", "Red"] },
    ];
    const r = reconcileVariants(existing, [{ name: "Size", values: ["S", "M"] }, { name: "Color", values: ["Red", "Blue"] }], (ov) => ({ id: "new", optionValues: ov }));
    expect(r.keep.map((v) => v.id)).toEqual(["a", "b"]);
    expect(r.create.map((v) => v.optionValues)).toEqual([["S", "Blue"], ["M", "Blue"]]);
    expect(r.remove.map((v) => v.id)).toEqual(["c"]);
    expect(r.ordered.map((v) => v.optionValues.join("/"))).toEqual(["S/Red", "S/Blue", "M/Red", "M/Blue"]);
  });
});
