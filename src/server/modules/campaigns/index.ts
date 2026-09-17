import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { sanitizeRichText } from "@/server/sanitize";
import { kickJobs } from "@/server/jobs/kick";
import { claimAndEnqueue } from "@/server/jobs/scan";
import { campaignDraftSchema, type CampaignDraft } from "@/lib/schemas/campaign";
import { canCancelCampaign, canDeleteCampaign, canEditCampaign, canScheduleCampaign, canSendCampaign, canUnscheduleCampaign, scheduleProblem } from "@/lib/marketing/campaign";
import type { CustomerStoreContext } from "@/server/modules/customers";
import { audienceWhere, countAudience } from "./audience";
import { assertSendable, CampaignFieldError, type SendReadiness } from "./sendable";
import { campaignJobKey } from "./send";

/**
 * Email campaigns (docs/PLAN.md Appendix T): what a merchant writes, who it is allowed to reach and
 * how it is started.
 *
 * Every read and write is scoped by storeId — a campaign carries a store's whole customer list in
 * its audience, so a leak here is a leak of customers. Every write leaves a STORE `Event` behind
 * (`campaign_*`, routed to /marketing/campaigns by STORE_ACTION_PATHS), and no write invalidates a
 * cache tag: nothing under src/app/(platform) reads a campaign through "use cache", and the
 * storefront never reads one at all.
 *
 * The lifecycle lives in src/lib/marketing/campaign.ts so the editor refuses what the service
 * refuses; the send itself is ./send.ts.
 */

type Tx = Prisma.TransactionClient;

const GONE = "This campaign no longer exists. It may have been deleted.";

function logCampaign(tx: Tx, storeId: string, action: string, message: string, opts: { userId?: string | null; arguments?: Prisma.InputJsonValue } = {}) {
  return tx.event.create({
    data: {
      storeId,
      subjectType: "STORE",
      subjectId: storeId,
      action,
      message,
      userId: opts.userId ?? null,
      attributeToUser: Boolean(opts.userId),
      arguments: opts.arguments ?? [],
    },
  });
}

// ───────────── reads ─────────────

const LIST_SELECT = {
  id: true,
  title: true,
  subject: true,
  status: true,
  audience: true,
  segmentId: true,
  segment: { select: { name: true } },
  scheduledAt: true,
  finishedAt: true,
  cancelledAt: true,
  audienceSize: true,
  sentCount: true,
  failedCount: true,
  skippedCount: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CampaignSelect;

export type CampaignListRow = Prisma.CampaignGetPayload<{ select: typeof LIST_SELECT }>;

const PAGE_SIZE = 25;
const STATUS_TABS = { draft: "DRAFT", scheduled: "SCHEDULED", sending: "SENDING", sent: "SENT", cancelled: "CANCELLED" } as const;
export type CampaignTab = keyof typeof STATUS_TABS | "all";

/** One page of the store's campaigns, with the count behind every tab. */
export async function listCampaigns(storeId: string, query: { status?: string; q?: string; page?: number } = {}) {
  const tab = (Object.keys(STATUS_TABS) as (keyof typeof STATUS_TABS)[]).find((t) => t === query.status);
  const q = query.q?.trim() ?? "";
  const page = Math.max(Math.floor(query.page ?? 1) || 1, 1);
  const search: Prisma.CampaignWhereInput = q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { subject: { contains: q, mode: "insensitive" } }] } : {};
  const where: Prisma.CampaignWhereInput = { storeId, ...search, ...(tab ? { status: STATUS_TABS[tab] } : {}) };

  const [total, rows, grouped] = await Promise.all([
    db.campaign.count({ where }),
    db.campaign.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: LIST_SELECT }),
    db.campaign.groupBy({ by: ["status"], where: { storeId, ...search }, _count: { _all: true } }),
  ]);
  const counts: Record<string, number> = { all: grouped.reduce((sum, g) => sum + g._count._all, 0) };
  for (const g of grouped) counts[g.status] = g._count._all;
  return { rows, total, page, pageSize: PAGE_SIZE, counts, tab: tab ?? ("all" as CampaignTab) };
}

export async function getCampaign(storeId: string, campaignId: string) {
  return db.campaign.findFirst({ where: { id: campaignId, storeId }, include: { segment: { select: { id: true, name: true } } } });
}

export type CampaignRecord = NonNullable<Awaited<ReturnType<typeof getCampaign>>>;

async function requireCampaign(storeId: string, campaignId: string): Promise<CampaignRecord> {
  const campaign = await getCampaign(storeId, campaignId);
  if (!campaign) throw new UserError(GONE);
  return campaign;
}

/** How many rows the report's delivery log shows before it says it is showing only the first page. */
export const DELIVERY_LOG_LIMIT = 500;

/**
 * The numbers the report screen must not derive from the page of rows it shows: a campaign with more
 * recipients than DELIVERY_LOG_LIMIT would otherwise report "0 still queued" while it is sending,
 * because PENDING rows have no sentAt and sort to the very end of that page.
 */
export async function campaignDeliveryCounts(storeId: string, campaignId: string): Promise<{ queued: number; total: number }> {
  const [queued, total] = await Promise.all([
    db.campaignDelivery.count({ where: { storeId, campaignId, test: false, status: "PENDING" } }),
    db.campaignDelivery.count({ where: { storeId, campaignId, test: false } }),
  ]);
  return { queued, total };
}

/** The delivery log of one campaign: who it went to, what happened, and why when it did not. */
export async function listCampaignDeliveries(storeId: string, campaignId: string, take = DELIVERY_LOG_LIMIT) {
  return db.campaignDelivery.findMany({
    where: { storeId, campaignId },
    orderBy: [{ test: "asc" }, { sentAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    take,
    select: { id: true, recipient: true, status: true, test: true, error: true, sentAt: true, createdAt: true, customerId: true },
  });
}

export type CampaignDeliveryRow = Awaited<ReturnType<typeof listCampaignDeliveries>>[number];

// ───────────── writes ─────────────

/**
 * The stored shape of a draft. `block` decides which id survives: the migration's CHECK constraints
 * are one-directional so a deleted product can still SET NULL, which means nulling the id the block
 * does not use is this function's job rather than the database's.
 */
function draftData(input: CampaignDraft) {
  return {
    title: input.title,
    subject: input.subject,
    preheader: input.preheader,
    // the same gate the Pages editor goes through: merchant HTML is never stored unsanitized
    bodyHtml: sanitizeRichText(input.bodyHtml),
    audience: input.audience,
    segmentId: input.audience === "SEGMENT" ? input.segmentId : null,
    block: input.block,
    productId: input.block === "PRODUCT" ? input.productId : null,
    collectionId: input.block === "COLLECTION" ? input.collectionId : null,
  };
}

/** A segment, product or collection from another store must never become part of this campaign. */
async function assertReferencesBelong(storeId: string, data: ReturnType<typeof draftData>) {
  if (data.segmentId && !(await db.customerSegment.findFirst({ where: { id: data.segmentId, storeId }, select: { id: true } }))) {
    throw new CampaignFieldError("segmentId", "That segment is no longer here. Choose another audience.");
  }
  if (data.productId && !(await db.product.findFirst({ where: { id: data.productId, storeId }, select: { id: true } }))) {
    throw new CampaignFieldError("productId", "That product is no longer here. Choose another one.");
  }
  if (data.collectionId && !(await db.collection.findFirst({ where: { id: data.collectionId, storeId }, select: { id: true } }))) {
    throw new CampaignFieldError("collectionId", "That collection is no longer here. Choose another one.");
  }
}

export async function createCampaign(storeId: string, raw: unknown, userId: string | null): Promise<{ id: string }> {
  const data = draftData(campaignDraftSchema.parse(raw));
  await assertReferencesBelong(storeId, data);
  return db.$transaction(async (tx) => {
    const campaign = await tx.campaign.create({ data: { storeId, ...data, createdByUserId: userId }, select: { id: true, title: true } });
    await logCampaign(tx, storeId, "campaign_created", `Created the campaign “${campaign.title}”`, { userId, arguments: { campaignId: campaign.id } });
    return { id: campaign.id };
  });
}

export async function updateCampaign(storeId: string, campaignId: string, raw: unknown, userId: string | null): Promise<{ id: string }> {
  const existing = await requireCampaign(storeId, campaignId);
  if (!canEditCampaign(existing.status)) throw new UserError("A campaign that has started sending can't be edited.");
  const data = draftData(campaignDraftSchema.parse(raw));
  await assertReferencesBelong(storeId, data);
  return db.$transaction(async (tx) => {
    // guarded on the two editable states: a Send now in another tab wins over a save
    const { count } = await tx.campaign.updateMany({ where: { id: campaignId, storeId, status: { in: ["DRAFT", "SCHEDULED"] } }, data });
    if (!count) throw new UserError("This campaign started sending while you were editing it.");
    await logCampaign(tx, storeId, "campaign_updated", `Edited the campaign “${data.title}”`, { userId, arguments: { campaignId } });
    return { id: campaignId };
  });
}

export async function deleteCampaign(storeId: string, campaignId: string, userId: string | null): Promise<{ title: string }> {
  const campaign = await requireCampaign(storeId, campaignId);
  if (!canDeleteCampaign(campaign.status)) throw new UserError("A campaign that is sending or has been sent can't be deleted.");
  return db.$transaction(async (tx) => {
    const { count } = await tx.campaign.deleteMany({ where: { id: campaignId, storeId, status: { in: ["DRAFT", "CANCELLED"] } } });
    if (!count) throw new UserError(GONE);
    // its job can still be sitting PENDING under the unique key; the handler also returns quietly
    // when the campaign is gone, so this is tidiness rather than correctness
    await tx.job.deleteMany({ where: { uniqueKey: campaignJobKey(campaignId), status: "PENDING" } });
    await logCampaign(tx, storeId, "campaign_deleted", `Deleted the campaign “${campaign.title}”`, { userId, arguments: { campaignId } });
    return { title: campaign.title };
  });
}

// ───────────── sending ─────────────

/** How many subscribed customers an audience reaches right now, for the editor's live count. */
export async function audiencePreview(store: CustomerStoreContext, campaign: { audience: "ALL_SUBSCRIBED" | "SEGMENT"; segmentId: string | null }) {
  const [reach, subscribed] = await Promise.all([
    countAudience(store, campaign).catch(() => null),
    db.customer.count({ where: await audienceWhere(store, { audience: "ALL_SUBSCRIBED", segmentId: null }) }),
  ]);
  return { reach, subscribed };
}

/** Put the campaign in the queue's hands. Shared by Send now and by the scheduler that fires later. */
async function startSending(store: CustomerStoreContext, campaign: CampaignRecord, userId: string | null, audienceSize: number) {
  let armed = false;
  await db.$transaction(async (tx) => {
    armed = await claimAndEnqueue(
      {
        // the claim: only a campaign still waiting can be started, so two clicks arm one job
        claim: (client) =>
          client.campaign.updateMany({
            where: { id: campaign.id, storeId: store.id, status: { in: ["DRAFT", "SCHEDULED"] } },
            data: { status: "SENDING", startedAt: new Date(), finishedAt: null, cancelledAt: null, sendCursor: null, audienceSize: null, sentCount: 0, failedCount: 0, skippedCount: 0 },
          }),
        type: "CAMPAIGN_SEND",
        payload: { storeId: store.id, campaignId: campaign.id },
        options: { storeId: store.id, uniqueKey: campaignJobKey(campaign.id) },
      },
      tx,
    );
    if (!armed) throw new UserError("This campaign is already sending.");
    await logCampaign(tx, store.id, "campaign_send_started", `Started sending “${campaign.title}” to ${audienceSize} customer${audienceSize === 1 ? "" : "s"}`, {
      userId,
      arguments: { campaignId: campaign.id, audienceSize },
    });
  });
  kickJobs();
}

export async function sendCampaignNow(store: CustomerStoreContext, campaignId: string, userId: string | null): Promise<SendReadiness> {
  const campaign = await requireCampaign(store.id, campaignId);
  if (!canSendCampaign(campaign.status)) throw new UserError("This campaign has already been sent.");
  const readiness = await assertSendable(store, campaign);
  await startSending(store, campaign, userId, readiness.audienceSize);
  return readiness;
}

/**
 * Send it later. Nothing is enqueued here: scanDueCampaigns() in /api/cron/jobs claims the campaign
 * when its time comes and arms the job in the same transaction, which is the repo's rule for a
 * recurring scan (src/server/jobs/scan.ts) and is what keeps a rescheduled campaign from resetting
 * a running job's retry budget.
 */
export async function scheduleCampaign(store: CustomerStoreContext, campaignId: string, at: Date, userId: string | null): Promise<{ scheduledAt: Date }> {
  const campaign = await requireCampaign(store.id, campaignId);
  if (!canScheduleCampaign(campaign.status)) throw new UserError("This campaign can no longer be scheduled.");
  const problem = scheduleProblem(at, new Date());
  if (problem) throw new CampaignFieldError("scheduledAt", problem);
  await assertSendable(store, campaign);

  await db.$transaction(async (tx) => {
    const { count } = await tx.campaign.updateMany({
      where: { id: campaignId, storeId: store.id, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: { status: "SCHEDULED", scheduledAt: at, cancelledAt: null, finishedAt: null },
    });
    if (!count) throw new UserError("This campaign started sending while you were scheduling it.");
    await logCampaign(tx, store.id, "campaign_scheduled", `Scheduled “${campaign.title}” to send at ${at.toISOString()}`, { userId, arguments: { campaignId, scheduledAt: at.toISOString() } });
  });
  return { scheduledAt: at };
}

/**
 * Take a scheduled campaign off the calendar and leave it a draft.
 *
 * Separate from cancelCampaign() because the two are different intentions wearing similar words: a
 * merchant who wants a different date wants the campaign back, and CANCELLED is terminal — nothing
 * schedules or sends it again, and only a delete follows. This is what the editor's "Cancel
 * schedule" does; Cancel sending on the report is still cancelCampaign().
 */
export async function unscheduleCampaign(storeId: string, campaignId: string, userId: string | null): Promise<{ title: string }> {
  const campaign = await requireCampaign(storeId, campaignId);
  if (!canUnscheduleCampaign(campaign.status)) throw new UserError("Only a campaign waiting for its scheduled time can be unscheduled.");
  return db.$transaction(async (tx) => {
    const { count } = await tx.campaign.updateMany({ where: { id: campaignId, storeId, status: "SCHEDULED" }, data: { status: "DRAFT", scheduledAt: null } });
    if (!count) throw new UserError("This campaign started sending while you were changing its schedule.");
    await logCampaign(tx, storeId, "campaign_unscheduled", `Took “${campaign.title}” off the schedule; it is a draft again`, { userId, arguments: { campaignId } });
    return { title: campaign.title };
  });
}

/**
 * Stop a schedule that has not fired, or a send in progress.
 *
 * Best-effort and mid-batch by design: the batch handler re-reads the campaign's status between
 * recipients, so this stops the *next* email — one already handed to the transport cannot be
 * recalled, and the report screen says so rather than implying otherwise.
 */
export async function cancelCampaign(storeId: string, campaignId: string, userId: string | null): Promise<{ cancelled: number }> {
  const campaign = await requireCampaign(storeId, campaignId);
  if (!canCancelCampaign(campaign.status)) throw new UserError("Only a scheduled campaign or one that is sending can be cancelled.");
  const now = new Date();
  return db.$transaction(async (tx) => {
    const { count } = await tx.campaign.updateMany({ where: { id: campaignId, storeId, status: { in: ["SCHEDULED", "SENDING"] } }, data: { status: "CANCELLED", cancelledAt: now, finishedAt: now } });
    if (!count) throw new UserError("This campaign had already finished.");
    const stopped = await tx.campaignDelivery.updateMany({ where: { storeId, campaignId, test: false, status: "PENDING" }, data: { status: "CANCELLED", error: "Cancelled before this email went out" } });
    await logCampaign(tx, storeId, "campaign_cancelled", `Cancelled “${campaign.title}”${stopped.count ? `, stopping ${stopped.count} email${stopped.count === 1 ? "" : "s"}` : ""}`, {
      userId,
      arguments: { campaignId, stopped: stopped.count },
    });
    return { cancelled: stopped.count };
  });
}

/** Record a test send on the activity log; the send itself is in ./render.tsx. */
export async function logCampaignTest(storeId: string, campaignId: string, title: string, to: string, userId: string | null) {
  await logCampaign(db, storeId, "campaign_test_sent", `Sent a test of “${title}” to ${to}`, { userId, arguments: { campaignId, to } });
}

export { audienceWhere, countAudience } from "./audience";
export { assertSendable, CampaignFieldError, type SendableCampaign, type SendReadiness } from "./sendable";
export { runCampaignBatch, scanDueCampaigns, campaignJobKey } from "./send";
export { buildCampaignEmail, campaignBlockView, campaignStore, renderCampaignPreview, sendCampaignTest, type CampaignContent, type CampaignPreview } from "./render";
export { applyResubscribe, applyUnsubscribe, signUnsubscribeToken, unsubscribeTarget, verifyUnsubscribeToken, type UnsubscribeClaim, type UnsubscribeTarget } from "./unsubscribe";
