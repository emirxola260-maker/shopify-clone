/**
 * Serializable view model of the admin order page. Built on the server (order-view.ts) and
 * passed to client components, so everything here is plain strings, numbers and booleans.
 * Money is integer minor units in `currency`.
 */

import type { OrderFinancialStatus, OrderFulfillmentStatus } from "@/lib/commerce/order-status";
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
};

export type FulfillmentOrderView = {
  id: string;
  status: "OPEN" | "IN_PROGRESS" | "SCHEDULED" | "ON_HOLD" | "INCOMPLETE";
  locationName: string;
  deliveryMethod: DeliveryMethod;
  /** "Standard", "Pickup (In-store pickup)" … (same wording as the Fulfill items page) */
  deliveryMethodLabel: string;
  holds: { reason: string; notes: string | null }[];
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

export type PaymentView = {
  currency: string;
  financialStatus: FinancialStatus;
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
  /** money that a cancel-with-refund would return */
  refundableAmount: number;
  currency: string;
  hasEmail: boolean;
};
