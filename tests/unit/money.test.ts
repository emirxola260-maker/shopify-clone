import { describe, expect, it } from "vitest";
import { applyBps, formatMoney, minorUnitDigits, parseMoney, splitProportionally, toMajorString } from "@/lib/money";

describe("money", () => {
  it("knows minor unit digits per currency", () => {
    expect(minorUnitDigits("USD")).toBe(2);
    expect(minorUnitDigits("JPY")).toBe(0);
    expect(minorUnitDigits("KWD")).toBe(3);
  });
  it("formats minor units", () => {
    expect(formatMoney(1250, "USD")).toBe("$12.50");
    expect(formatMoney(1250, "JPY")).toBe("¥1,250");
  });
  it("parses user input into minor units", () => {
    expect(parseMoney("12.50", "USD")).toBe(1250);
    expect(parseMoney("$1,234.5", "USD")).toBe(123450);
    expect(parseMoney("12.505", "USD")).toBeNull();
    expect(parseMoney("abc", "USD")).toBeNull();
    expect(parseMoney("1200", "JPY")).toBe(1200);
    expect(toMajorString(1250, "USD")).toBe("12.50");
  });
  it("splits proportionally without losing a cent", () => {
    expect(splitProportionally(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitProportionally(1000, [500, 250, 250])).toEqual([500, 250, 250]);
    expect(splitProportionally(7, [0, 0])).toEqual([0, 0]);
    const parts = splitProportionally(999, [333, 333, 333]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(999);
  });
  it("applies basis points with half-up rounding", () => {
    expect(applyBps(1000, 1500)).toBe(150);
    expect(applyBps(1001, 1000)).toBe(100);
    expect(applyBps(1005, 1000)).toBe(101);
  });
});
