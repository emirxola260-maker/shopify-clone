import { describe, expect, it } from "vitest";
import { hashStorefrontPassword, unlockToken, verifyStorefrontPassword } from "@/server/modules/online-store";
import { preferencesInputSchema } from "@/lib/schemas/online-store";

/** The password that closes a store while it is being built. */

describe("the storefront password", () => {
  it("never stores what was typed", () => {
    const stored = hashStorefrontPassword("open-sesame");
    expect(stored).toMatch(/^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(stored).not.toContain("open-sesame");
  });

  it("salts, so the same password hashes differently every time", () => {
    expect(hashStorefrontPassword("same")).not.toBe(hashStorefrontPassword("same"));
  });

  it("accepts the password and refuses everything else", () => {
    const stored = hashStorefrontPassword("open-sesame");
    expect(verifyStorefrontPassword(stored, "open-sesame")).toBe(true);
    expect(verifyStorefrontPassword(stored, "Open-Sesame")).toBe(false);
    expect(verifyStorefrontPassword(stored, "")).toBe(false);
    expect(verifyStorefrontPassword(null, "open-sesame")).toBe(false);
    expect(verifyStorefrontPassword("plain-text", "plain-text")).toBe(false);
  });

  it("gives every store its own unlock cookie, and a new one when the password changes", () => {
    const a = hashStorefrontPassword("one");
    const b = hashStorefrontPassword("two");
    expect(unlockToken("store-1", a)).toBe(unlockToken("store-1", a));
    expect(unlockToken("store-1", a)).not.toBe(unlockToken("store-2", a));
    expect(unlockToken("store-1", a)).not.toBe(unlockToken("store-1", b));
    expect(unlockToken("store-1", a)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("preferences input", () => {
  const parse = (over: Record<string, unknown> = {}) => preferencesInputSchema.safeParse({ passwordEnabled: false, ...over });

  it("turns empty fields into null", () => {
    const parsed = parse({ seoTitle: "  ", seoDescription: "", password: "   ", storefrontPasswordMessage: "" });
    expect(parsed.success && parsed.data).toMatchObject({ seoTitle: null, seoDescription: null, password: null, storefrontPasswordMessage: null });
  });

  it("wants a password of at least four characters, when one is given", () => {
    expect(parse({ password: "abc" }).success).toBe(false);
    expect(parse({ password: "abcd" }).success).toBe(true);
  });

  it("holds the SEO fields to what search results show", () => {
    expect(parse({ seoTitle: "x".repeat(71) }).success).toBe(false);
    expect(parse({ seoDescription: "x".repeat(321) }).success).toBe(false);
  });
});
