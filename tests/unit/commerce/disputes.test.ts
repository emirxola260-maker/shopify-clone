import { describe, expect, it } from "vitest";
import { disputeNeedsAttention, disputeOutcome, disputeReasonLabel, disputeStageLabel, disputeStatusLabel, isDisputeInquiry } from "@/lib/commerce/disputes";

/**
 * The pure half of the chargeback work. What matters here is the collapse of Stripe's eight
 * statuses into the three the admin cares about, and that an unknown status never disappears.
 */

describe("disputeOutcome", () => {
  it("treats an inquiry that closed, a win and a prevented charge as settled money", () => {
    expect(disputeOutcome("warning_closed")).toBe("WON");
    expect(disputeOutcome("won")).toBe("WON");
    expect(disputeOutcome("prevented")).toBe("WON");
  });

  it("calls only `lost` lost — the case where the order is still PAID and the money is gone", () => {
    expect(disputeOutcome("lost")).toBe("LOST");
    expect(disputeNeedsAttention("lost")).toBe(true);
    expect(disputeNeedsAttention("won")).toBe(false);
  });

  it("holds every live status open, including one Stripe has not invented yet", () => {
    for (const status of ["needs_response", "under_review", "warning_needs_response", "warning_under_review"]) {
      expect(disputeOutcome(status)).toBe("OPEN");
    }
    // Stripe's Status type ends in `OtherString`: a new value must read as needing attention,
    // because the alternative is an open chargeback the order screen quietly settles
    expect(disputeOutcome("bank_escalated_it")).toBe("OPEN");
    expect(disputeNeedsAttention("bank_escalated_it")).toBe(true);
  });
});

describe("isDisputeInquiry", () => {
  it("is true for every warning_* status and false for a real chargeback", () => {
    for (const status of ["warning_needs_response", "warning_under_review", "warning_closed"]) expect(isDisputeInquiry(status)).toBe(true);
    for (const status of ["needs_response", "under_review", "won", "lost", "prevented"]) expect(isDisputeInquiry(status)).toBe(false);
  });

  it("reads a status Stripe has not invented yet as a chargeback, the side that assumes money moved", () => {
    expect(isDisputeInquiry("bank_escalated_it")).toBe(false);
  });
});

describe("labels", () => {
  it("drops the phase from a status the sentence has already named", () => {
    expect(disputeStageLabel("warning_needs_response")).toBe("response needed");
    expect(disputeStageLabel("under_review")).toBe("under review");
    expect(disputeStageLabel("bank_escalated_it")).toBe("bank escalated it");
  });

  it("names the statuses the merchant will actually see", () => {
    expect(disputeStatusLabel("needs_response")).toBe("Chargeback — response needed");
    expect(disputeStatusLabel("warning_needs_response")).toBe("Inquiry — response needed");
    expect(disputeStatusLabel("lost")).toBe("Chargeback lost");
  });

  it("shows an unmapped status rather than hiding it", () => {
    expect(disputeStatusLabel("bank_escalated_it")).toBe("Chargeback — bank escalated it");
    expect(disputeReasonLabel("some_new_reason")).toBe("Some new reason");
  });

  it("puts Stripe's reason codes into words", () => {
    expect(disputeReasonLabel("fraudulent")).toBe("Reported as fraudulent");
    expect(disputeReasonLabel("product_not_received")).toBe("Product not received");
  });
});
