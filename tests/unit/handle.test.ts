import { describe, expect, it } from "vitest";
import { isValidStoreHandle, toHandle } from "@/lib/handle";

describe("handles", () => {
  it("slugifies", () => {
    expect(toHandle("Olive's Store!")).toBe("olive-s-store");
    expect(toHandle("  Café Ünïcode ")).toBe("cafe-unicode");
  });
  it("validates store handles", () => {
    expect(isValidStoreHandle("my-shop")).toBe(true);
    expect(isValidStoreHandle("admin")).toBe(false);
    expect(isValidStoreHandle("-bad")).toBe(false);
    expect(isValidStoreHandle("a")).toBe(false);
  });
});
