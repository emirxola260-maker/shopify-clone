import { describe, expect, it } from "vitest";
import { loginRequiredForCheckout, safeNext } from "@/storefront/account/gate";

/**
 * The login page's one line of explanation. A shopper on a REQUIRED store who clicks Checkout is
 * redirected to /account/login?next=…/checkout and otherwise arrives at a form that says nothing
 * about why they are there. The predicate is kept pure and beside `safeNext` — the value it reads
 * is exactly what `safeNext` returned — so it can be asserted without a request.
 */
describe("why the login page is asking", () => {
  it("explains itself only when the store requires an account to check out", () => {
    expect(loginRequiredForCheckout("REQUIRED", "/checkout", "")).toBe(true);
    expect(loginRequiredForCheckout("OPTIONAL", "/checkout", "")).toBe(false);
    expect(loginRequiredForCheckout("DISABLED", "/checkout", "")).toBe(false);
  });

  it("says nothing when the buyer was on their way somewhere else", () => {
    // safeNext's own fallback, which is where a bare /account/login lands
    expect(loginRequiredForCheckout("REQUIRED", "/account", "")).toBe(false);
    expect(loginRequiredForCheckout("REQUIRED", "/account/orders", "")).toBe(false);
    // the page after the card is paid, not the checkout the buyer is being stopped from
    expect(loginRequiredForCheckout("REQUIRED", "/checkout/processing", "")).toBe(false);
  });

  it("is scoped to this storefront, in both link shapes", () => {
    expect(loginRequiredForCheckout("REQUIRED", "/s/demo/checkout", "/s/demo")).toBe(true);
    expect(loginRequiredForCheckout("REQUIRED", "/s/other/checkout", "/s/demo")).toBe(false);
    expect(loginRequiredForCheckout("REQUIRED", "/checkout", "/s/demo")).toBe(false);
  });

  it("reads the path, not the query string the checkout link may carry", () => {
    expect(loginRequiredForCheckout("REQUIRED", "/checkout?step=contact", "")).toBe(true);
    expect(loginRequiredForCheckout("REQUIRED", "/checkout#summary", "")).toBe(true);
  });

  it("agrees with what safeNext hands it", () => {
    const base = "/s/demo";
    expect(loginRequiredForCheckout("REQUIRED", safeNext(`${base}/checkout`, base), base)).toBe(true);
    // safeNext refuses another site and falls back to the account page, which is not a reason to explain
    expect(loginRequiredForCheckout("REQUIRED", safeNext("https://evil.example/checkout", base), base)).toBe(false);
  });
});
