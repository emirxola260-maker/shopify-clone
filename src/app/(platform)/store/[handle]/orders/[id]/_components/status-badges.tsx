import { StatusBadge } from "@/components/admin/fields";
import type { FinancialStatus, FulfillmentDisplayStatus, FulfillmentStatus } from "./types";

type Tone = "success" | "info" | "warning" | "critical" | "neutral";
type Progress = "incomplete" | "partial" | "complete";

/** Small progress pip in front of a badge label (empty, half or full circle). */
function Pip({ progress }: { progress: Progress }) {
  return (
    <svg viewBox="0 0 10 10" className="mr-1 size-2.5 shrink-0" aria-hidden>
      <circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={progress === "incomplete" ? "2 1.4" : undefined} />
      {progress === "partial" && <path d="M5 1 A4 4 0 0 1 5 9 Z" fill="currentColor" />}
      {progress === "complete" && <circle cx="5" cy="5" r="4" fill="currentColor" />}
    </svg>
  );
}

export function ProgressBadge({ tone, progress, children }: { tone: Tone; progress: Progress; children: React.ReactNode }) {
  return (
    <StatusBadge tone={tone}>
      <Pip progress={progress} />
      {children}
    </StatusBadge>
  );
}

const FINANCIAL: Record<FinancialStatus, { tone: Tone; progress: Progress }> = {
  PENDING: { tone: "warning", progress: "incomplete" },
  AUTHORIZED: { tone: "warning", progress: "incomplete" },
  PARTIALLY_PAID: { tone: "warning", progress: "partial" },
  PAID: { tone: "neutral", progress: "complete" },
  PARTIALLY_REFUNDED: { tone: "neutral", progress: "partial" },
  REFUNDED: { tone: "neutral", progress: "complete" },
  VOIDED: { tone: "neutral", progress: "incomplete" },
};

const FULFILLMENT: Record<FulfillmentStatus, { tone: Tone; progress: Progress }> = {
  UNFULFILLED: { tone: "warning", progress: "incomplete" },
  PARTIALLY_FULFILLED: { tone: "warning", progress: "partial" },
  FULFILLED: { tone: "neutral", progress: "complete" },
  ON_HOLD: { tone: "warning", progress: "incomplete" },
  SCHEDULED: { tone: "info", progress: "incomplete" },
};

export function FinancialBadge({ status, label }: { status: FinancialStatus; label: string }) {
  const s = FINANCIAL[status] ?? { tone: "neutral", progress: "incomplete" };
  return (
    <ProgressBadge tone={s.tone} progress={s.progress}>
      {label}
    </ProgressBadge>
  );
}

export function FulfillmentBadge({ status, label }: { status: FulfillmentStatus; label: string }) {
  const s = FULFILLMENT[status] ?? { tone: "neutral", progress: "incomplete" };
  return (
    <ProgressBadge tone={s.tone} progress={s.progress}>
      {label}
    </ProgressBadge>
  );
}

export const DISPLAY_STATUS_LABELS: Record<FulfillmentDisplayStatus, string> = {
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

export function DeliveryBadge({ status }: { status: FulfillmentDisplayStatus }) {
  const tone: Tone = status === "DELIVERED" || status === "PICKED_UP" ? "success" : status === "FAILURE" || status === "ATTEMPTED_DELIVERY" ? "critical" : status === "FULFILLED" ? "neutral" : "info";
  return <StatusBadge tone={tone}>{DISPLAY_STATUS_LABELS[status] ?? status}</StatusBadge>;
}
