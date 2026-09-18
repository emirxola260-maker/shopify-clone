import type { JobStatus } from "@/generated/prisma/client";
import type { JobType } from "@/server/jobs";

/**
 * What the queue's internals are called in front of a merchant. `SEND_EMAIL` is a fine name for a
 * Postgres enum and a terrible one for a settings screen, and the reason this page exists is that
 * a merchant whose order confirmations stopped arriving had nowhere at all to look.
 *
 * Every value of the enum has an entry: an unlabelled type would show up as a blank cell, which is
 * worse than the raw name, so the record is exhaustive by type and adding a `JobType` breaks the
 * build here until it is named.
 */
export const JOB_TYPE_LABELS: Record<JobType, string> = {
  SEND_EMAIL: "Email",
  WEBHOOK_DELIVERY: "Webhook delivery",
  COLLECTION_RECOMPUTE: "Collection update",
  ABANDONED_CHECKOUT_SCAN: "Abandoned checkout scan",
  ABANDONED_CHECKOUT_EMAIL: "Abandoned checkout email",
  GIFT_CARD_ISSUE: "Gift card",
  RESERVATION_EXPIRY: "Stock reservation",
  CART_CLEANUP: "Cart cleanup",
  METAFIELD_CLEANUP: "Custom field cleanup",
  BEST_SELLING_RECOMPUTE: "Best sellers",
  STRIPE_EVENT_REPROCESS: "Payment event replay",
  EXPORT_CSV: "CSV export",
  CAMPAIGN_SEND: "Campaign send",
};

/** The order of the type filter: alphabetical by label, so the list reads the way it is shown. */
export const JOB_TYPES = (Object.keys(JOB_TYPE_LABELS) as JobType[]).sort((a, b) => JOB_TYPE_LABELS[a].localeCompare(JOB_TYPE_LABELS[b]));

export const JOB_STATUS_TONES: Record<JobStatus, "success" | "info" | "warning" | "critical" | "neutral"> = {
  PENDING: "info",
  RUNNING: "info",
  SUCCEEDED: "success",
  FAILED: "critical",
  CANCELLED: "neutral",
};

const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  PENDING: "Retrying",
  RUNNING: "Running",
  SUCCEEDED: "Done",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

/**
 * A job that has never been tried is queued, not retrying — the same distinction the webhook
 * delivery log draws (settings/webhooks/delivery-status.ts), and for the same reason: "Retrying"
 * against a brand-new job reads as something having already gone wrong.
 */
export function jobStatusLabel(status: JobStatus, attempts: number) {
  return status === "PENDING" && attempts === 0 ? "Queued" : JOB_STATUS_LABELS[status];
}

/**
 * "4 minutes ago", down to the day. Computed on the server against one `now` for the whole page, so
 * every row of a render agrees with every other and nothing depends on the viewer's clock. Anything
 * older than a month is left to the exact timestamp in the cell's tooltip.
 */
export function jobAge(date: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days <= 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return "Over a month ago";
}

/** One row of the table, with its dates already formatted on the server in the store's time zone. */
export type JobRowView = {
  id: string;
  type: JobType;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  /** How long ago it was queued, e.g. "2 hours ago". */
  age: string;
  createdAtLong: string;
  /**
   * One timestamp with the verb that makes it readable: "Runs 4:20 pm" for work still ahead,
   * "Gave up 4:12 pm" / "Finished 4:12 pm" for work that is over. Null when the row has neither.
   *
   * The verb is not decoration. The column used to be headed "Next run" and print `finishedAt` for
   * a FAILED row, so a job that gave up an hour ago read as one scheduled to run then.
   */
  when: string | null;
  lastError: string | null;
};
