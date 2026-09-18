/**
 * Chargebacks — the pure half (docs/PLAN.md Appendix C "Stripe path").
 *
 * A dispute is the one money event the store does not cause and cannot undo: the buyer's bank pulls
 * the charge back, Stripe holds the amount, and the order's `OrderFinancialStatus` stays exactly
 * where it was, because no `OrderTransaction` moves. `OrderFinancialStatus` has no DISPUTED value
 * and is deliberately not given one — it is derived from transactions by `financialAggregates()`,
 * and a status the money does not back would make every total on the order screen a lie. The
 * admin's answer instead is the `Dispute` rows themselves, and this file is how they read.
 *
 * Stripe's `status` is a string union with an `OtherString` escape (see
 * `node_modules/stripe/esm/resources/Disputes.d.ts`), so every function here takes a plain `string`
 * and falls back to humanising whatever arrives. A status Stripe adds next year is displayed, not
 * dropped, and is treated as open — the safe side, because an open chargeback is the one the
 * merchant has to act on.
 *
 * Pure: no I/O, no clock, no Prisma.
 */

/**
 * What a dispute means for the money, once Stripe's eight statuses are collapsed.
 *
 * - `OPEN` — the money is held and the outcome is unknown; evidence may still be due.
 * - `LOST` — the money is gone. The order is still `PAID` in the ledger (nothing refunded it), so
 *   this is the case the order screen must not stay quiet about.
 * - `WON` — the money came back, or never left. The order is genuinely settled again.
 */
export type DisputeOutcome = "OPEN" | "WON" | "LOST";

/**
 * `warning_*` statuses are inquiries: a bank asking before it charges back. `warning_closed` ends
 * one without a dispute, and `prevented` is Stripe stopping the charge from being disputed at all —
 * both leave the store's money where it is, so both read as WON rather than as something open.
 */
const OUTCOMES: Record<string, DisputeOutcome> = {
  warning_needs_response: "OPEN",
  warning_under_review: "OPEN",
  needs_response: "OPEN",
  under_review: "OPEN",
  warning_closed: "WON",
  won: "WON",
  prevented: "WON",
  lost: "LOST",
};

export function disputeOutcome(status: string): DisputeOutcome {
  return OUTCOMES[status] ?? "OPEN";
}

/**
 * Is this the inquiry phase rather than a chargeback?
 *
 * Stripe spells it in the status: every `warning_*` value is a bank asking about a payment before
 * anything is charged back, and Stripe withdraws nothing while one is open (funds leave the balance
 * when a formal dispute is filed). It matters because the two need opposite sentences — "your money
 * is being held" is exactly the false claim about money this whole area exists to remove — and
 * because `charge.dispute.created` fires for inquiries too, so a store taking Amex or Discover meets
 * one before it ever meets a chargeback. An unknown future status is treated as a chargeback, the
 * same safe side `disputeOutcome` takes.
 */
export function isDisputeInquiry(status: string): boolean {
  return status.startsWith("warning_");
}

/**
 * The part of the status label that is not the phase: "response needed", "under review".
 *
 * Both labels above open with the phase ("Chargeback — …", "Inquiry — …"), which a sentence that has
 * already said which of the two it is does not need to repeat.
 */
export function disputeStageLabel(status: string): string {
  const label = disputeStatusLabel(status);
  const dash = label.indexOf("—");
  return (dash === -1 ? label : label.slice(dash + 1)).trim().toLowerCase();
}

/** A dispute the merchant still has to do something about — or has already lost money to. */
export function disputeNeedsAttention(status: string): boolean {
  return disputeOutcome(status) !== "WON";
}

/** "product_not_received" → "Product not received". The fallback for anything unmapped below. */
function humanize(value: string): string {
  const spaced = value.replace(/_/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : value;
}

const STATUS_LABELS: Record<string, string> = {
  warning_needs_response: "Inquiry — response needed",
  warning_under_review: "Inquiry — under review",
  warning_closed: "Inquiry closed",
  needs_response: "Chargeback — response needed",
  under_review: "Chargeback — under review",
  won: "Chargeback won",
  lost: "Chargeback lost",
  prevented: "Chargeback prevented",
};

/** Badge text for one dispute: "Chargeback — response needed", "Chargeback lost", … */
export function disputeStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? `Chargeback — ${humanize(status).toLowerCase()}`;
}

/** Stripe's cardholder reason codes, in the merchant's words. */
const REASON_LABELS: Record<string, string> = {
  bank_cannot_process: "The bank could not process the payment",
  check_returned: "The check was returned",
  credit_not_processed: "A credit was not processed",
  customer_initiated: "The customer asked their bank",
  debit_not_authorized: "The debit was not authorised",
  duplicate: "Charged twice",
  fraudulent: "Reported as fraudulent",
  general: "No reason given",
  incorrect_account_details: "Incorrect account details",
  insufficient_funds: "Insufficient funds",
  noncompliant: "Non-compliant",
  product_not_received: "Product not received",
  product_unacceptable: "Product unacceptable",
  subscription_canceled: "Subscription cancelled",
  unrecognized: "The charge was not recognised",
};

export function disputeReasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? humanize(reason);
}
