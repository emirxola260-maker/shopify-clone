import {
  financialStatusLabel,
  fulfillmentStatusLabel,
  type OrderFinancialStatus,
  type OrderFulfillmentStatus,
} from "@/lib/commerce/order-status";
import { returnStatusLabel, type ReturnStatus } from "@/lib/commerce/returns";
import { cn } from "@/lib/utils";

/**
 * The one set of order status badges used on every orders screen (index, order page, fulfill,
 * refund, drafts, abandoned checkouts), so a status reads and looks the same everywhere. Text
 * comes from the order-status label helpers. Server- and client-safe (no hooks).
 *
 * Tones follow the admin's StatusBadge palette, plus "attention" (orange) for money the store is
 * still waiting for, as Polaris does for pending payments.
 */

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "attention" | "critical";
export type BadgeProgress = "incomplete" | "partial" | "complete";

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "bg-[#ebebeb] text-[var(--p-text)]",
  info: "bg-[var(--p-info-bg)] text-[#00527c]",
  success: "bg-[var(--p-success-bg)] text-[#0c5132]",
  warning: "bg-[var(--p-warning-bg)] text-[#4f4700]",
  attention: "bg-[#ffd6a4] text-[#5e4200]",
  critical: "bg-[var(--p-critical-bg)] text-[#8e1f0b]",
};

/** Plain badge (no progress mark), e.g. "Archived", "Cancelled", draft and recovery statuses. */
export function Badge({ tone = "neutral", children, className }: { tone?: BadgeTone; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-lg px-2 py-0.5 text-xs font-medium", TONE_CLASS[tone], className)}>{children}</span>;
}

/** Small circle that fills up as the status progresses (dashed ring → half → full). */
function ProgressMark({ progress }: { progress: BadgeProgress }) {
  return (
    <svg viewBox="0 0 12 12" className="size-3 shrink-0" aria-hidden="true">
      <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={progress === "incomplete" ? "2.2 1.35" : undefined} />
      {progress === "partial" && <path d="M6 3a3 3 0 0 1 0 6z" fill="currentColor" />}
      {progress === "complete" && <circle cx="6" cy="6" r="3" fill="currentColor" />}
    </svg>
  );
}

/** Badge with a progress mark in front of its label (payment, fulfillment and delivery progress). */
export function ProgressBadge({ tone, progress, children }: { tone: BadgeTone; progress: BadgeProgress; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-lg py-0.5 pr-2 pl-1.5 text-xs font-medium", TONE_CLASS[tone])}>
      <ProgressMark progress={progress} />
      {children}
    </span>
  );
}

const FINANCIAL: Record<OrderFinancialStatus, [BadgeTone, BadgeProgress]> = {
  PENDING: ["attention", "partial"],
  AUTHORIZED: ["attention", "partial"],
  PARTIALLY_PAID: ["attention", "partial"],
  PAID: ["neutral", "complete"],
  PARTIALLY_REFUNDED: ["neutral", "partial"],
  REFUNDED: ["neutral", "complete"],
  VOIDED: ["neutral", "incomplete"],
};

const FULFILLMENT: Record<OrderFulfillmentStatus, [BadgeTone, BadgeProgress]> = {
  UNFULFILLED: ["warning", "incomplete"],
  PARTIALLY_FULFILLED: ["warning", "partial"],
  FULFILLED: ["neutral", "complete"],
  ON_HOLD: ["attention", "incomplete"],
  SCHEDULED: ["info", "incomplete"],
};

/** Order payment status ("Payment pending", "Paid", "Partially refunded" …). */
export function FinancialStatusBadge({ status }: { status: OrderFinancialStatus }) {
  const [tone, progress] = FINANCIAL[status] ?? ["neutral", "incomplete"];
  return (
    <ProgressBadge tone={tone} progress={progress}>
      {financialStatusLabel(status)}
    </ProgressBadge>
  );
}

/** Order fulfillment status ("Unfulfilled", "Partially fulfilled", "On hold" …). */
export function FulfillmentStatusBadge({ status }: { status: OrderFulfillmentStatus }) {
  const [tone, progress] = FULFILLMENT[status] ?? ["neutral", "incomplete"];
  return (
    <ProgressBadge tone={tone} progress={progress}>
      {fulfillmentStatusLabel(status)}
    </ProgressBadge>
  );
}

/** Fulfillment order status as the order-level badge that describes it (OPEN/IN_PROGRESS → Unfulfilled). */
export function fulfillmentOrderBadgeStatus(status: string): OrderFulfillmentStatus {
  return status === "ON_HOLD" ? "ON_HOLD" : status === "SCHEDULED" ? "SCHEDULED" : "UNFULFILLED";
}

export type DeliveryStatus = "FULFILLED" | "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "ATTEMPTED_DELIVERY" | "DELIVERED" | "READY_FOR_PICKUP" | "PICKED_UP" | "FAILURE" | "CANCELED";

export const DELIVERY_STATUS_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  FULFILLED: "Fulfilled",
  IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery",
  ATTEMPTED_DELIVERY: "Attempted delivery",
  DELIVERED: "Delivered",
  READY_FOR_PICKUP: "Ready for pickup",
  PICKED_UP: "Picked up",
  FAILURE: "Delivery failed",
  CANCELED: "Cancelled",
};

/** Shipment progress of one fulfillment (Fulfillment.displayStatus). */
export function DeliveryStatusBadge({ status }: { status: DeliveryStatus }) {
  const tone: BadgeTone =
    status === "DELIVERED" || status === "PICKED_UP" ? "success" : status === "FAILURE" || status === "ATTEMPTED_DELIVERY" ? "critical" : status === "FULFILLED" ? "neutral" : "info";
  return <Badge tone={tone}>{DELIVERY_STATUS_LABELS[status] ?? status}</Badge>;
}

const RETURN: Record<ReturnStatus, [BadgeTone, BadgeProgress]> = {
  // a request nobody has answered yet is the one the merchant has to act on
  REQUESTED: ["attention", "incomplete"],
  OPEN: ["info", "partial"],
  CLOSED: ["success", "complete"],
  DECLINED: ["critical", "complete"],
};

/** Return status ("Requested", "Open", "Closed", "Declined"). */
export function ReturnStatusBadge({ status }: { status: ReturnStatus }) {
  const [tone, progress] = RETURN[status] ?? ["neutral", "incomplete"];
  return (
    <ProgressBadge tone={tone} progress={progress}>
      {returnStatusLabel(status)}
    </ProgressBadge>
  );
}

export type DraftStatus = "OPEN" | "INVOICE_SENT" | "COMPLETED";

const DRAFT: Record<DraftStatus, [BadgeTone, string]> = {
  OPEN: ["info", "Open"],
  INVOICE_SENT: ["warning", "Invoice sent"],
  COMPLETED: ["success", "Completed"],
};

/** Draft order status ("Open", "Invoice sent", "Completed"). */
export function DraftStatusBadge({ status }: { status: DraftStatus }) {
  const [tone, label] = DRAFT[status];
  return <Badge tone={tone}>{label}</Badge>;
}
