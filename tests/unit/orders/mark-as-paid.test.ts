import { describe, expect, it } from "vitest";
import { markAsPaidRequest } from "@/app/(platform)/store/[handle]/orders/[id]/_components/mark-as-paid";

/**
 * What the "Mark as paid" dialog sends and says.
 *
 * The balance the dialog opens with is baked into the page at render time. A number taken from it
 * and sent as the amount is a number that may already be wrong by the time the merchant clicks, and
 * a *message* chosen from it is worse: it tells the merchant the order is settled while the service,
 * reading the real balance under its lock, correctly records a part payment and leaves money owing.
 * Both failures live in this one function, which is why it is a function.
 */
describe("what Mark as paid sends", () => {
  it("sends nothing at all when the merchant left the pre-filled balance alone", () => {
    // the service settles what is owed when it takes the lock, so the message cannot be wrong —
    // this is byte for byte what the button did before part payments existed
    expect(markAsPaidRequest(6000, 6000)).toEqual({ amount: null, success: "Order marked as paid" });
  });

  it("sends the amount the merchant typed when it is less than the balance", () => {
    expect(markAsPaidRequest(2500, 6000)).toEqual({ amount: 2500, success: "Payment recorded" });
  });

  it("never announces a settled order from a number the page was rendered with", () => {
    // the case that named this finding: a merchant taking a deposit must not be told the order is paid
    expect(markAsPaidRequest(1, 6000).success).toBe("Payment recorded");
    // and a box left at a balance that has since grown still sends null, so the claim stays true
    expect(markAsPaidRequest(6000, 6000).amount).toBeNull();
  });

  it("treats a value above the rendered balance as untouched rather than as an overpayment", () => {
    // the input refuses this before `act()` runs; if it ever got through, null is the safe request —
    // the service settles the real balance instead of being handed more than is owed
    expect(markAsPaidRequest(9999, 6000)).toEqual({ amount: null, success: "Order marked as paid" });
  });
});
