import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { sanitizeRichText } from "@/server/sanitize";
import { kickJobs } from "@/server/jobs/kick";
import { claimAndEnqueue } from "@/server/jobs/scan";
import { campaignDraftSchema, copyOfTitle, type CampaignDraft } from "@/lib/schemas/campaign";
import { canCancelCampaign, canDeleteCampaign, canEditCampaign, canResumeCampaign, canScheduleCampaign, canSendCampaign, canUnscheduleCampaign, scheduleProblem } from "@/lib/marketing/campaign";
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
/** A stopped campaign with an empty delivery log: resuming it would be a first send, not a second half. */
const NOTHING_TO_RESUME = "This campaign was stopped before it mailed anybody, so there is nothing to carry on from. Write a new campaign to send to this audience.";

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

/**
 * What a duplicate refuses with when the campaign it copies has decayed, per field.
 *
 * Written for a merchant with no form in front of them — Duplicate is pressed from a list row or a
 * finished report — where the schema's own issue ("Choose the segment this campaign goes to") is an
 * instruction about a field that is not on the screen. Deliberately does not offer "fix it and try
 * again" either: a campaign that has started sending is not editable (`canEditCampaign`), so for the
 * row this is usually pressed on, the only way forward really is a new campaign.
 */
const DECAYED: Record<string, string> = {
  segmentId: "The segment this campaign went to has been deleted, so there is nobody to copy it to. Write a new campaign instead.",
  productId: "The product this campaign features has been deleted, so there is nothing left to copy. Write a new campaign instead.",
  collectionId: "The collection this campaign features has been deleted, so there is nothing left to copy. Write a new campaign instead.",
};

/**
 * Write a campaign again from scratch, without writing it again.
 *
 * The one piece of "reuse a campaign" this version has: a merchant who sends the same shaped
 * newsletter every month should not retype it. What is copied is what they wrote — the title (as
 * `Copy of …`), the subject, the preheader, the body, who it goes to and what it features. What is
 * not copied is everything the *send* produced: the status is DRAFT, `scheduledAt`, `startedAt`,
 * `finishedAt`, `cancelledAt`, `sendCursor` and `audienceSize` are simply not carried, the three
 * counts start at zero, and the delivery log stays with the campaign that earned it. The copy has
 * mailed nobody, so it must say so — and the source's log is the only record of who received it.
 *
 * It goes through the create path's own `campaignDraftSchema` and `assertReferencesBelong` rather
 * than copying the columns straight across, because a stored campaign can decay: a deleted segment
 * or an unpublished featured product is nulled by the database (SetNull) while `audience`/`block`
 * still name it, and copying that row verbatim would hand the merchant a draft nothing can send.
 * A `ZodError` is turned into a field error rather than escaping as a fault, because unlike
 * createCampaign the input here is a row, not a form the action parsed. The *words* of that refusal
 * are `DECAYED` above and not the schema's: `fieldErrors` keeps the schema's wording for any caller
 * that does have a form, while `message` — which is what the toast on both surfaces shows — says
 * what decayed and what to do instead.
 */
export async function duplicateCampaign(storeId: string, campaignId: string, userId: string | null): Promise<{ id: string }> {
  const source = await requireCampaign(storeId, campaignId);
  const parsed = campaignDraftSchema.safeParse({
    title: copyOfTitle(source.title),
    subject: source.subject,
    preheader: source.preheader,
    bodyHtml: source.bodyHtml,
    audience: source.audience,
    segmentId: source.segmentId,
    block: source.block,
    productId: source.productId,
    collectionId: source.collectionId,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (fieldErrors[issue.path.join(".") || "_"] ??= []).push(issue.message);
    // the first decayed reference is what the merchant is told about; anything else this row could
    // fail on was already unwritable through the editor, so it gets the general answer
    const decayed = Object.keys(fieldErrors).find((field) => field in DECAYED);
    throw new CampaignFieldError(fieldErrors, decayed ? DECAYED[decayed] : "This campaign can no longer be copied as it stands. Write a new campaign instead.");
  }
  const data = draftData(parsed.data);
  await assertReferencesBelong(storeId, data);
  return db.$transaction(async (tx) => {
    const copy = await tx.campaign.create({ data: { storeId, ...data, createdByUserId: userId }, select: { id: true, title: true } });
    await logCampaign(tx, storeId, "campaign_duplicated", `Duplicated “${source.title}” as “${copy.title}”`, { userId, arguments: { campaignId: copy.id, copiedFrom: campaignId } });
    return { id: copy.id };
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

/**
 * How many real recipients this campaign handed to the transport.
 *
 * Counted on `sentAt` rather than on a status: it is written only by the send path, and walked back
 * only when the send itself failed, so a row that later comes back BOUNCED or is marked COMPLAINED
 * still says an email left. A test send is not a recipient — a merchant who mailed a preview to
 * themselves may still delete the draft.
 */
function countMailed(storeId: string, campaignId: string): Promise<number> {
  return db.campaignDelivery.count({ where: { storeId, campaignId, test: false, sentAt: { not: null } } });
}

/**
 * Why Resume would refuse this campaign right now, in the merchant's words, or null when it would
 * be accepted.
 *
 * Two different refusals, and the screen needs to tell them apart as much as the service does:
 * a campaign with no delivery rows never started walking its audience, so there is nothing to carry
 * on from (a schedule cancelled before it fired is the usual way to get one); and a campaign whose
 * segment was deleted or whose featured product was unpublished cannot be sent at all, which
 * `assertSendable` says better than this function could. Only a `UserError` counts as a refusal —
 * anything else is a fault, and a fault must not quietly turn into "this can be deleted".
 */
export async function campaignResumeBlocker(store: CustomerStoreContext, campaign: CampaignRecord, logged: number): Promise<string | null> {
  if (campaign.status !== "CANCELLED") return "Only a campaign that was stopped can be resumed.";
  // sendability first: a deleted segment or an unpublished featured product is the commonest reason a
  // campaign was abandoned at all, and it is a refusal the merchant can act on
  try {
    await assertSendable(store, campaign);
  } catch (e) {
    if (e instanceof UserError) return e.message;
    throw e;
  }
  return canResumeCampaign(campaign.status, logged) ? null : NOTHING_TO_RESUME;
}

/** Non-test delivery rows: what a resume would carry on from, sent or not. */
function countLogged(storeId: string, campaignId: string): Promise<number> {
  return db.campaignDelivery.count({ where: { storeId, campaignId, test: false } });
}

export async function deleteCampaign(store: CustomerStoreContext, campaignId: string, userId: string | null): Promise<{ title: string }> {
  const storeId = store.id;
  const campaign = await requireCampaign(storeId, campaignId);
  // CampaignDelivery cascades on Campaign (schema.prisma), so deleting a campaign that reached part
  // of its audience destroys the only record of who received it — and the resume that would finish
  // it without mailing them twice. That is worth refusing for as long as the resume is really
  // available: a stopped campaign whose segment has since been deleted can be neither edited, nor
  // resumed, nor (before this) deleted, and the refusal used to send the merchant to the very button
  // that had just turned them away.
  const [mailed, logged] = await Promise.all([countMailed(storeId, campaignId), countLogged(storeId, campaignId)]);
  const resumable = (await campaignResumeBlocker(store, campaign, logged)) === null;
  if (!canDeleteCampaign(campaign.status, resumable)) {
    throw new UserError(
      resumable
        ? mailed
          ? `This campaign already reached ${mailed} customer${mailed === 1 ? "" : "s"}, and its delivery log is the only record of that, so it can't be deleted. Resume it instead.`
          : "This campaign has a send waiting to be finished, and its delivery log is the only record of it, so it can't be deleted. Resume it instead."
        : "A campaign that is sending or has been sent can't be deleted.",
    );
  }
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
 * merchant who wants a different date wants the campaign *back* — a draft they can edit and schedule
 * again. Cancel gives none of that: a CANCELLED campaign is never editable or schedulable again, and
 * the only way on from it is resumeCampaign(), which finishes the send it stopped. This is what the
 * editor's "Cancel schedule" does; Cancel sending on the report is still cancelCampaign().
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

/**
 * Pick a stopped campaign up where it stopped.
 *
 * CANCELLED is where both roads out of a send land: the merchant's Cancel above, and
 * abandonCampaign() in ./send.ts when a batch cannot finish (a deleted segment, or the job's last
 * attempt burned). Either can leave the audience part-mailed, and the only thing a merchant could do
 * about that was write the campaign again — which carries a *new* campaignId, so the delivery log's
 * `@@unique([campaignId, customerId])` protects nobody and everyone already reached gets a second
 * copy. This is the same campaign, the same log, and only the recipients it never got to.
 *
 * The claim is deliberately **not** startSending()'s. That one resets `sendCursor`, `audienceSize`
 * and all three counts, which is exactly what must not happen here: the cursor is how a half-walked
 * audience continues (materialize() in ./send.ts reads it), `audienceSize === null` is how that walk
 * knows it is unfinished, and the counts are recomputed from the log by syncCounts() anyway. All
 * this claim changes is the status and the two timestamps that said the campaign had ended.
 *
 * `assertSendable()` runs first, before anything is claimed, because a deleted segment is the
 * commonest reason a campaign was abandoned at all: refusing here with the segment's own words beats
 * resuming into a batch that abandons it again a second later.
 */
export async function resumeCampaign(store: CustomerStoreContext, campaignId: string, userId: string | null): Promise<{ requeued: number }> {
  const campaign = await requireCampaign(store.id, campaignId);
  if (campaign.status !== "CANCELLED") throw new UserError("Only a campaign that was stopped can be resumed.");
  // assertSendable rather than campaignResumeBlocker: a CampaignFieldError names the field to fix
  await assertSendable(store, campaign);
  // the delivery count matters as much as the status: a schedule cancelled before it ever fired is
  // CANCELLED with an empty log, and "carrying on" from there would mail the entire audience under a
  // button that promises the opposite
  const logged = await countLogged(store.id, campaignId);
  if (!canResumeCampaign(campaign.status, logged)) throw new UserError(NOTHING_TO_RESUME);

  let requeued = 0;
  await db.$transaction(async (tx) => {
    const armed = await claimAndEnqueue(
      {
        // the claim: CANCELLED → SENDING, so a second Resume (or one racing the batch it armed)
        // moves nothing and comes back empty-handed
        claim: async (client) => {
          const claimed = await client.campaign.updateMany({
            where: { id: campaign.id, storeId: store.id, status: "CANCELLED" },
            data: { status: "SENDING", cancelledAt: null, finishedAt: null },
          });
          if (claimed.count) {
            // back in the queue: the rows cancelCampaign() and abandonCampaign() swept, and only
            // those. A SENT row stays SENT — that is the whole point of resuming this campaign
            // rather than sending a new one.
            const back = await client.campaignDelivery.updateMany({
              where: { storeId: store.id, campaignId: campaign.id, test: false, status: "CANCELLED" },
              data: { status: "PENDING", error: null },
            });
            requeued = back.count;
          }
          return claimed;
        },
        type: "CAMPAIGN_SEND",
        payload: { storeId: store.id, campaignId: campaign.id },
        options: { storeId: store.id, uniqueKey: campaignJobKey(campaign.id) },
      },
      tx,
    );
    if (!armed) throw new UserError("This campaign is no longer stopped. Reload the page to see where it got to.");
    await logCampaign(tx, store.id, "campaign_send_resumed", `Resumed “${campaign.title}”, putting ${requeued} email${requeued === 1 ? "" : "s"} back in the queue`, {
      userId,
      arguments: { campaignId: campaign.id, requeued },
    });
  });
  kickJobs();
  return { requeued };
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
