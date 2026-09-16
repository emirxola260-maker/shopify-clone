import type { WebhookDeliveryStatus } from "@/generated/prisma/client";

/** How a delivery's state reads in the admin. Shared by the list page and the endpoint page. */
export const DELIVERY_TONES: Record<WebhookDeliveryStatus, "success" | "info" | "warning" | "critical" | "neutral"> = {
  SUCCEEDED: "success",
  PENDING: "info",
  DELIVERING: "info",
  FAILED: "critical",
};

export const DELIVERY_LABELS: Record<WebhookDeliveryStatus, string> = {
  SUCCEEDED: "Succeeded",
  PENDING: "Retrying",
  DELIVERING: "Sending",
  FAILED: "Failed",
};

/** A delivery that has never been tried is queued, not retrying — the two read very differently. */
export function deliveryLabel(status: WebhookDeliveryStatus, attempts: number) {
  return status === "PENDING" && attempts === 0 ? "Queued" : DELIVERY_LABELS[status];
}

/** One row of the log, with its dates already formatted in the store's time zone on the server. */
export type DeliveryRow = {
  id: string;
  wire: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastResponseStatus: number | null;
  lastError: string | null;
  test: boolean;
  nextAttemptAtShort: string | null;
  createdAtShort: string;
  createdAtLong: string;
};
