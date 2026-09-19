/**
 * Serializable view model of the admin order page. Built on the server (order-view.ts) and
 * passed to client components, so everything here is plain strings, numbers and booleans.
 * Money is integer minor units in `currency`.
 */

import type { OrderFinancialStatus, OrderFulfillmentStatus } from "@/lib/commerce/order-status";
import type { ReturnStatus } from "@/lib/commerce/returns";
import type { DeliveryStatus } from "../../_lib/status-badges";

export type FinancialStatus = OrderFinancialStatus;
export type FulfillmentStatus = OrderFulfillmentStatus;
export type DeliveryMethod = "SHIPPING" | "PICK_UP" | "LOCAL" | "NONE";
export type FulfillmentDisplayStatus = DeliveryStatus;
export type DeliveryEventStatus = "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "PICKED_UP";

export type LineView = {
  key: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  productHref: string | null;
  /** price per unit after product-level discounts */
  unitPrice: number;
  /** original price per unit (shown struck through when discounted) */
  originalUnitPrice: number;
  quantity: number;
  /** quantity before removals/refunds, shown struck through; null when nothing was taken off */
  struckQuantity: number | null;
  /** line total for the quantity shown (the struck quantity on removed lines), from the stored discounted total */
  total: number;
  /** an order edit added this line after the order was placed */
  added: boolean;
};

/**
 * One unreleased hold on a shipment, as the card shows it.
 *
 * A hold belongs to a fulfillment order, so a line that ships from two locations can have one
 * shipment held and the other going out; each hold is released on its own and the shipment leaves
 * "On hold" when the last of them goes.
 */
export type FulfillmentHoldView = {
  /** FulfillmentHold id — what the Release button posts */
  id: string;
  /** "High risk of fraud" */
  reason: string;
  notes: string | null;
  /**
   * This one is the payment's to release: an awaiting-payment hold goes as soon as the order is
   * marked as paid, so the card says so rather than offering a Release the service would refuse.
   * The other hold the order writer places by itself — out of stock — has no such release, so staff
   * do clear that one from here.
   */
  releasedByPayment: boolean;
};

export type FulfillmentOrderView = {
  id: string;
  status: "OPEN" | "IN_PROGRESS" | "SCHEDULED" | "ON_HOLD" | "INCOMPLETE";
  locationName: string;
  deliveryMethod: DeliveryMethod;
  /** "Standard", "Pickup (In-store pickup)" … (same wording as the Fulfill items page) */
  deliveryMethodLabel: string;
  holds: FulfillmentHoldView[];
  fulfillAtLabel: string | null;
  itemCount: number;
  lines: LineView[];
};

export type FulfillmentView = {
  id: string;
  name: string;
  displayStatus: FulfillmentDisplayStatus;
  isPickup: boolean;
  locationName: string;
  createdAtLabel: string;
  deliveredAtLabel: string | null;
  tracking: { company: string | null; number: string | null; url: string | null } | null;
  itemCount: number;
  lines: LineView[];
};

/** One line of a return card: what the customer said they would send back, and what arrived. */
export type ReturnLineView = {
  /** ReturnLineItem id — what the "Receive items" form posts */
  id: string;
  lineItemId: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  quantity: number;
  receivedQuantity: number;
  restockedQuantity: number;
  damagedQuantity: number;
  refundedQuantity: number;
  reasonLabel: string | null;
  reasonNote: string | null;
};

export type ReturnView = {
  id: string;
  /** "#1001-R1" */
  name: string;
  status: ReturnStatus;
  createdLabel: string;
  note: string | null;
  declineReasonLabel: string | null;
  declineNote: string | null;
  itemCount: number;
  receivedCount: number;
  /** units still to arrive */
  outstandingCount: number;
  /** units a refund linked to this return may still cover */
  refundableCount: number;
  /** money already sent back through this return */
  refundedAmount: number;
  lines: ReturnLineView[];
};

export type SummaryRow = { key: string; label: string; detail: string; amount: number };

export type TransactionView = {
  id: string;
  kind: string;
  gateway: string;
  amount: number;
  status: string;
  tone: "success" | "warning" | "critical" | "neutral";
  dateLabel: string;
  message: string | null;
};

/**
 * A chargeback shown beside the financial status.
 *
 * It exists because `FinancialStatus` cannot say this: a disputed order is still `PAID` — no
 * transaction moved — so the badge alone would keep asserting settled money after the bank pulled
 * it back. Derived entirely from `Dispute` rows; nothing here is stored on the order.
 */
export type DisputeView = {
  id: string;
  /** Stripe's raw status, kept so the merchant can match it against the Stripe dashboard. */
  status: string;
  /** "Chargeback — response needed", "Chargeback lost" … */
  statusLabel: string;
  /** OPEN while the bank decides, LOST once the money is gone (WON never reaches the card). */
  outcome: "OPEN" | "LOST";
  /**
   * An INQUIRY is the bank asking before it charges anything back (Stripe's `warning_*` statuses):
   * the money is still the store's, and the card must not say it is being held. A CHARGEBACK is the
   * money already pulled out of the balance.
   */
  kind: "INQUIRY" | "CHARGEBACK";
  /** Money Stripe is holding (or has taken), or — for an inquiry — the payment being asked about. */
  amount: number;
  /** The dispute's own currency, which Stripe states separately from the order's. */
  currency: string;
  reasonLabel: string;
  /** "September 25, 2026", or null when the bank allows no response. */
  evidenceDueLabel: string | null;
  /**
   * Whose date `dateLabel` is. OPENED is Stripe's own `created` — when the bank opened the dispute.
   * RECORDED is `Dispute.createdAt`, when this store's copy was written, which a redelivery or a
   * replay can put days later; it is the fallback for a row that carries no Stripe date.
   */
  dateKind: "OPENED" | "RECORDED";
  /** "September 15, 2026 at 3:04 pm" — read with `dateKind`, which says what the date means. */
  dateLabel: string;
};

/**
 * The word the payment card prints in front of `dateLabel`.
 *
 * A table here rather than a ternary in the JSX so the wording is reachable from a test: this repo
 * renders no components under Vitest, so a literal that only exists inside `DisputeNotice` can be
 * swapped for its opposite — "Recorded" for Stripe's own date — with every suite still green.
 * tests/integration/stripe-webhook.test.ts reads both entries through the view it just built.
 */
export const DISPUTE_DATE_PREFIX: Record<DisputeView["dateKind"], string> = { OPENED: "Opened", RECORDED: "Recorded" };

/**
 * An edit of this order that no save ever finished, and the way back into it.
 *
 * An edit is three transactions under one id. When the second one is refused the first one's items
 * are already on the order, and only that id can finish the edit instead of starting a new one that
 * would add them a second time — so when the screen holding it is gone, this is where it comes back
 * from. Derived from the one `OrderEdit` row with no `appliedAt`; nothing here is stored.
 */
export type UnfinishedEditView = {
  /** OrderEdit.id — the edit screen adopts it through ?edit= */
  id: string;
  /** "September 18, 2026": when the attempt that stopped halfway was made */
  startedLabel: string;
  /** the units it put on the order that are still on it (empty when it only ever meant to take items off) */
  additions: { name: string; quantity: number }[];
  /** what those units add to what the customer owes, now */
  addedTotal: number;
  /** a later edit or refund took some or all of what it added back off, so the banner says so */
  additionsRemovedSince: boolean;
  /** the removal half went through as well, so finishing only records the edit */
  refunded: boolean;
  /** the edit screen, carrying this edit's id */
  resumeHref: string;
};

export type PaymentView = {
  currency: string;
  financialStatus: FinancialStatus;
  /**
   * The chargeback the merchant still has to act on, or null. A dispute the store won is settled
   * money again and drops off the card; the timeline keeps the whole history either way.
   */
  openDispute: DisputeView | null;
  itemCount: number;
  subtotal: number;
  discounts: SummaryRow[];
  shipping: SummaryRow[];
  taxes: SummaryRow[];
  taxesIncluded: boolean;
  total: number;
  paid: number;
  refunded: number;
  net: number;
  outstanding: number;
  capturable: number;
  /** what "Capture payment" will charge: the authorization, capped at what is still owed */
  captureAmount: number;
  gatewayName: string | null;
  canMarkAsPaid: boolean;
  canCapture: boolean;
  cancelled: boolean;
  transactions: TransactionView[];
};

export type TimelineEventView = {
  id: string;
  message: string;
  dateLabel: string;
  timeLabel: string;
  userName: string | null;
  critical: boolean;
  comment: boolean;
};

export type CustomerView = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  ordersCount: number;
  href: string;
};

export type OrderHeaderView = {
  id: string;
  name: string;
  createdLabel: string;
  channel: string;
  financialStatus: FinancialStatus;
  fulfillmentStatus: FulfillmentStatus;
  cancelled: boolean;
  cancelledLabel: string | null;
  cancelReasonLabel: string | null;
  cancellationNote: string | null;
  archived: boolean;
  closed: boolean;
  /** "Refund" when money can go back, "Restock" when only items can, null when neither */
  refundLabel: "Refund" | "Restock" | null;
  /** fulfilled items block cancelling */
  hasFulfilledItems: boolean;
  /** some shipped units are still returnable, so "Return items" is worth offering */
  canReturn: boolean;
  /** items can still be added or taken off (a cancelled or archived order can't be edited) */
  canEdit: boolean;
  /** a live return blocks cancelling, and the dialog says which one */
  openReturnName: string | null;
  /** money that a cancel-with-refund would return */
  refundableAmount: number;
  currency: string;
  hasEmail: boolean;
};
