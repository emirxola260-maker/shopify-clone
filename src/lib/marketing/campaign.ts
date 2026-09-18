/**
 * Email campaign rules that hold everywhere: the limits, the status machine, the placeholders and
 * the two ways a value is interpolated into a campaign.
 *
 * Pure and client-safe, like every other calculator under src/lib: the editor shows the same
 * refusals the server returns, and the unit tests pin them without a database.
 */
import { interpolate, type PlaceholderValues } from "@/server/modules/notifications/placeholders";
import type { PlaceholderName } from "@/server/modules/notifications/catalog";

export const CAMPAIGN_TITLE_MAX = 120;
export const CAMPAIGN_SUBJECT_MAX = 200;
export const CAMPAIGN_PREHEADER_MAX = 200;
export const CAMPAIGN_BODY_MAX = 50_000;
/** How far ahead a campaign may be scheduled. Beyond this it is a plan, not a send. */
export const SCHEDULE_MAX_DAYS = 90;

export type CampaignStatus = "DRAFT" | "SCHEDULED" | "SENDING" | "SENT" | "CANCELLED";
export type CampaignAudience = "ALL_SUBSCRIBED" | "SEGMENT";
export type CampaignBlock = "NONE" | "PRODUCT" | "COLLECTION";
export type CampaignDeliveryStatus = "PENDING" | "SENT" | "FAILED" | "SKIPPED" | "CANCELLED" | "BOUNCED" | "COMPLAINED";

/**
 * The placeholders a campaign may use. A subset of the notification catalogue's names on purpose:
 * a merchant who has written one subject line has learned the whole syntax, and templateProblem()
 * refuses the same typos with the same words in both editors.
 */
export const CAMPAIGN_PLACEHOLDERS = ["shop_name", "customer_first_name", "customer_email"] as const satisfies readonly PlaceholderName[];

export const CAMPAIGN_STATUS_LABELS: Readonly<Record<CampaignStatus, string>> = {
  DRAFT: "Draft",
  SCHEDULED: "Scheduled",
  SENDING: "Sending",
  SENT: "Sent",
  CANCELLED: "Cancelled",
};

export const CAMPAIGN_AUDIENCE_LABELS: Readonly<Record<CampaignAudience, string>> = {
  ALL_SUBSCRIBED: "All subscribed customers",
  SEGMENT: "A customer segment",
};

export const DELIVERY_STATUS_LABELS: Readonly<Record<CampaignDeliveryStatus, string>> = {
  PENDING: "Queued",
  SENT: "Sent",
  FAILED: "Failed",
  SKIPPED: "Skipped",
  CANCELLED: "Cancelled",
  BOUNCED: "Bounced",
  COMPLAINED: "Marked as spam",
};

// ───────────── the status machine ─────────────

/**
 * SENT and CANCELLED are where a campaign stops moving on its own: no scan, no schedule and no edit
 * touches either again. Only CANCELLED has a way out, and only by hand — see `canResumeCampaign`.
 */
export const isTerminalCampaign = (status: CampaignStatus) => status === "SENT" || status === "CANCELLED";

/** Its text can still be rewritten. A campaign that has started sending is what it was when it started. */
export const canEditCampaign = (status: CampaignStatus) => status === "DRAFT" || status === "SCHEDULED";

/** Scheduling and sending are the same transition with a different `runAt`, so they allow the same states. */
export const canScheduleCampaign = (status: CampaignStatus) => status === "DRAFT" || status === "SCHEDULED";
export const canSendCampaign = (status: CampaignStatus) => status === "DRAFT" || status === "SCHEDULED";

/** Cancel stops what has not gone out yet: a schedule that has not fired, or a send in progress. */
export const canCancelCampaign = (status: CampaignStatus) => status === "SCHEDULED" || status === "SENDING";

/**
 * Taking a campaign off the calendar is not cancelling it: it goes back to being a draft it can be
 * scheduled from again. Cancel does not — a cancelled campaign is never editable again, and the only
 * way on from it is Resume, which continues the send it stopped rather than reopening the draft. A
 * merchant who only wanted a different date should not have to rewrite the campaign to get one.
 */
export const canUnscheduleCampaign = (status: CampaignStatus) => status === "SCHEDULED";

/**
 * Deleting is for a campaign nobody received (DRAFT) or one that is going nowhere.
 *
 * A campaign keeps its delivery log, which is the only record of who was mailed, and the log
 * cascades on the campaign — so a stopped campaign is kept for as long as resuming it would finish
 * the send without mailing anybody twice. Once it cannot be resumed at all, keeping it costs the
 * merchant a row they can do nothing with: not editable (CANCELLED is not a draft), not resumable,
 * not deletable. That is why the second argument is `resumable` and not a count — the caller works
 * out whether Resume would actually be accepted (see `campaignResumeBlocker`), and this stays a pure
 * predicate both the screen and the service can ask.
 */
export const canDeleteCampaign = (status: CampaignStatus, resumable = false) => status === "DRAFT" || (status === "CANCELLED" && !resumable);

/**
 * Resuming is for a campaign that stopped with its audience part-mailed.
 *
 * CANCELLED is where both roads out of a send land one — the merchant's Cancel and a batch that
 * cannot finish — and it is where a stopped send waits for this. It is not, on its own, enough:
 * `logged` is how many real (non-test) delivery rows the campaign has, and with none of them there
 * is nothing to carry on from. A schedule cancelled before it ever fired is that case, and resuming
 * it would not continue anything — it would mail the whole audience under a button that promises
 * the opposite.
 */
export const canResumeCampaign = (status: CampaignStatus, logged = 0) => status === "CANCELLED" && logged > 0;

// ───────────── scheduling ─────────────

/**
 * Why this instant can't be scheduled, or null. Takes `now` so it is testable and so the server and
 * the browser answer the same question about the same moment.
 */
export function scheduleProblem(at: Date | null, now: Date): string | null {
  if (!at || Number.isNaN(at.getTime())) return "Choose a date and time to send this campaign";
  if (at.getTime() <= now.getTime()) return "Choose a time in the future";
  if (at.getTime() > now.getTime() + SCHEDULE_MAX_DAYS * 86_400_000) return `Choose a time within the next ${SCHEDULE_MAX_DAYS} days`;
  return null;
}

// ───────────── interpolation ─────────────

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text that is about to become part of a markup document. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/**
 * Fill a campaign's placeholders in **HTML**.
 *
 * The body is markup, not text: it is stored sanitized and rendered with dangerouslySetInnerHTML,
 * so a customer called `Ada & Co <ada@example.com>` must arrive escaped or the name would close the
 * paragraph it lands in. The subject goes through plain `interpolate()` instead, because React
 * escapes it once on the way into the email and escaping here would show `&amp;` to the reader.
 */
export function interpolateHtml(html: string, values: PlaceholderValues): string {
  const escaped: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) escaped[name] = escapeHtml(value == null ? "" : String(value));
  return interpolate(html, escaped);
}

// ───────────── progress ─────────────

export type CampaignCounts = { sentCount: number; failedCount: number; skippedCount: number; audienceSize: number | null };

/**
 * How far a send has got. `total` is null until the audience has finished being materialized — the
 * audience is a live query walked in batches, so before then the only honest total is "not yet known".
 */
export function campaignProgress(c: CampaignCounts): { done: number; total: number | null; percent: number | null } {
  const done = c.sentCount + c.failedCount + c.skippedCount;
  const total = c.audienceSize;
  if (total == null || total <= 0) return { done, total, percent: total === 0 ? 100 : null };
  return { done, total, percent: Math.min(100, Math.round((done / total) * 100)) };
}

/** "2 of 5" (sent of the whole audience), for the list and the report. */
export function recipientsLabel(c: CampaignCounts): string {
  return c.audienceSize == null ? `${c.sentCount} sent` : `${c.sentCount} of ${c.audienceSize}`;
}
