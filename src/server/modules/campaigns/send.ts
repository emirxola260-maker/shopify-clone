import "server-only";
import { render } from "react-email";
import type { Campaign } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { enqueue, type JobRow } from "@/server/jobs";
import { claimAndEnqueue } from "@/server/jobs/scan";
import { UserError } from "@/lib/action";
import { emailSuppression, suppressionReasonText } from "@/server/modules/notifications/suppression";
import { routableMarkets } from "@/server/modules/markets";
import { nextAudienceBatch } from "./audience";
import { assertSendable } from "./sendable";
import { buildCampaignEmail, campaignFrom, campaignStore, campaignBlockView, type CampaignStore } from "./render";

/**
 * Sending a campaign: one CAMPAIGN_SEND job per batch, re-arming itself while work remains.
 *
 * The rules this follows, each of which is a mistake the design review caught first:
 *
 *  1. **The queue's retry budget belongs to one batch.** enqueue()'s uniqueKey upsert resets
 *     `attempts: 0` and `lastError: null` unconditionally, so a job that re-armed itself before
 *     doing its work would reset its own backoff forever and never reach FAILED. The re-enqueue is
 *     therefore the *last* statement of a successful run: the batch that finished is the claim, and
 *     it is written down before the next job is armed.
 *  2. **Every delivery is claimed out of PENDING *before* the transport sees it.** Materialization
 *     is idempotent (the `@@unique([campaignId, customerId])` plus `skipDuplicates`), but that
 *     dedupes rows, not sends: two runs of one batch both read the same PENDING page, and a guard
 *     spent after sendEmail() only stops the second one *recording* what it already mailed. Two
 *     runs is not exotic — recoverStale() (src/server/jobs/index.ts) returns any job RUNNING for
 *     more than ten minutes to PENDING without knowing whether it crashed or is merely slow, so a
 *     throttled transport is enough. The claim is therefore the write that *finishes* the row, and
 *     the send happens after it: the second worker's updateMany matches nothing and it steps over.
 *  3. **Delivery is at-most-once.** A row is marked SENT before the transport accepts it, so a
 *     crash in that window leaves a recipient unmailed with a row that says SENT. That is the side
 *     of the trade to be on: the other side re-mails a whole in-flight batch every time a slow run
 *     is recovered, with the log still reading "one each". A send that *fails* is walked back to
 *     FAILED, so only a crash can lose one. Appendix T says so.
 *  3b. **A run hands the rest on well before it looks crashed.** SEND_BUDGET_MS is a fraction of
 *     recoverStale()'s ten minutes: a run that reaches it stops, writes down what it did and lets
 *     the next job take the remainder, so no batch is still sending when the queue gives up on it.
 *  4. **Consent is re-read immediately before each send.** A customer who unsubscribed after being
 *     materialized comes out SKIPPED with the reason, never SENT. The suppression list
 *     (`notifications/suppression.ts`) is read in the same breath and for the same reason: an
 *     address that bounced or complained has withdrawn its consent in the only way a mailbox can.
 *  5. **Cancel lands within one email.** The campaign's status is re-read between recipients; an
 *     email already handed to the transport cannot be recalled, and the screen says so.
 *  6. **A campaign that cannot possibly finish ends terminally.** A broken segment, or a batch that
 *     has burned the job's last attempt, cancels the campaign with the reason on its log instead of
 *     leaving it SENDING for ever. (CampaignStatus has no FAILED value and this area adds no
 *     migration, so CANCELLED is the terminal state it lands in.)
 */

/** Customers materialized into delivery rows per run. */
const MATERIALIZE_BATCH = 100;
/** Emails actually handed to the transport per run. Small, so Cancel is never far away. */
const SEND_BATCH = 20;
/**
 * How long one run may keep sending before it hands the remainder to a fresh job. Comfortably under
 * the ten minutes after which runJobs() assumes a RUNNING job has crashed and re-arms it (rule 3b).
 */
const SEND_BUDGET_MS = 3 * 60_000;

export const campaignJobKey = (campaignId: string) => `campaign-send:${campaignId}`;

/** Everything assertSendable() reads, for the scheduler's own select. */
const SENDABLE_SELECT = { subject: true, bodyHtml: true, block: true, productId: true, collectionId: true, audience: true, segmentId: true } as const;

type CampaignRow = Pick<
  Campaign,
  "id" | "storeId" | "title" | "subject" | "preheader" | "bodyHtml" | "block" | "productId" | "collectionId" | "audience" | "segmentId" | "status" | "sendCursor" | "audienceSize"
>;

const CAMPAIGN_SELECT = {
  id: true,
  storeId: true,
  title: true,
  subject: true,
  preheader: true,
  bodyHtml: true,
  block: true,
  productId: true,
  collectionId: true,
  audience: true,
  segmentId: true,
  status: true,
  sendCursor: true,
  audienceSize: true,
} as const;

/**
 * The CAMPAIGN_SEND handler. Takes the whole job row, like WEBHOOK_DELIVERY, because it has to know
 * whether this was the last attempt: a batch that fails on its last try ends the campaign rather
 * than leaving it SENDING with a FAILED job nobody will look at.
 */
export async function runCampaignBatch(job: JobRow): Promise<void> {
  const { storeId, campaignId } = job.payload as { storeId?: string; campaignId?: string };
  if (!storeId || !campaignId) return;
  try {
    await sendOneBatch(storeId, campaignId);
  } catch (e) {
    if (job.attempts >= job.maxAttempts) await abandonCampaign(storeId, campaignId, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

async function sendOneBatch(storeId: string, campaignId: string): Promise<void> {
  const startedAt = Date.now();
  const campaign = await db.campaign.findFirst({ where: { id: campaignId, storeId }, select: CAMPAIGN_SELECT });
  // deleted while its job sat PENDING (deleteCampaign allows DRAFT and CANCELLED): nothing to do,
  // and nothing to retry — without this the handler would throw and burn all eight attempts
  if (!campaign) return;
  // cancelled, finished, or put back in a drawer: only a SENDING campaign has work
  if (campaign.status !== "SENDING") return;

  const store = await campaignStore(storeId);

  try {
    if (campaign.audienceSize === null) await materialize(store, campaign);
  } catch (e) {
    // a segment that was deleted or no longer compiles will not start compiling on a retry
    if (e instanceof UserError) return void (await abandonCampaign(storeId, campaignId, e.message));
    throw e;
  }

  const stopped = await sendPending(store, campaign, startedAt + SEND_BUDGET_MS);
  await syncCounts(storeId, campaignId);
  if (stopped) return;

  const [remaining, fresh] = await Promise.all([
    db.campaignDelivery.count({ where: { storeId, campaignId, test: false, status: "PENDING" } }),
    db.campaign.findFirst({ where: { id: campaignId, storeId }, select: { status: true, audienceSize: true, title: true } }),
  ]);
  if (fresh?.status !== "SENDING") return;

  if (fresh.audienceSize !== null && remaining === 0) {
    await finish(storeId, campaignId, fresh.title);
    return;
  }

  // the last thing this run does, once everything it achieved is on disk (rule 1 above)
  await enqueue(db, "CAMPAIGN_SEND", { storeId, campaignId }, { storeId, uniqueKey: campaignJobKey(campaignId) });
}

// ───────────── materializing the audience ─────────────

/**
 * Write one page of the audience into PENDING delivery rows and move the keyset cursor.
 *
 * `audienceSize` is the "materialization finished" marker as well as the total: while it is null the
 * walk is still going, and the batch that comes back short sets it to the number of rows that exist.
 * A campaign that is still materializing therefore shows "n sent" rather than a total it does not
 * honestly know yet.
 */
async function materialize(store: CampaignStore, campaign: CampaignRow): Promise<void> {
  const rows = await nextAudienceBatch(store, campaign, campaign.sendCursor, MATERIALIZE_BATCH);
  if (rows.length) {
    await db.campaignDelivery.createMany({
      data: rows.map((r) => ({ storeId: store.id, campaignId: campaign.id, customerId: r.id, recipient: r.email })),
      skipDuplicates: true,
    });
  }
  const finished = rows.length < MATERIALIZE_BATCH;
  const audienceSize = finished ? await db.campaignDelivery.count({ where: { storeId: store.id, campaignId: campaign.id, test: false } }) : null;
  const { count } = await db.campaign.updateMany({
    where: { id: campaign.id, storeId: store.id, status: "SENDING" },
    data: { ...(rows.length ? { sendCursor: rows[rows.length - 1].id } : {}), ...(finished ? { audienceSize } : {}) },
  });
  // The guard above is also how this run learns that the campaign stopped being SENDING while the
  // page was being written. cancelCampaign() sweeps PENDING rows inside its own transaction, which
  // cannot see rows that did not exist yet — so without this the page just inserted would sit
  // PENDING for ever on a CANCELLED campaign, counted by nothing and shown as "Queued".
  if (!count) {
    await db.campaignDelivery.updateMany({
      where: { storeId: store.id, campaignId: campaign.id, test: false, status: "PENDING" },
      data: { status: "CANCELLED", error: "Cancelled before this email went out" },
    });
  }
}

// ───────────── sending ─────────────

/**
 * The country each recipient in this batch is priced in: their saved default address's, or null.
 *
 * Once per batch rather than once per email, and that is the whole reason this is a function of its
 * own. Hanging `defaultAddress: { select: { countryCode: true } }` off the per-recipient customer
 * read would have looked free — it rides on a query the loop already does — but Prisma loads a
 * relation as a **second** SELECT (no join strategy is enabled on this client), so it would be one
 * extra round trip per recipient on the one loop in the app that is deliberately one-by-one. Here it
 * is two queries for the whole batch, and the address a customer saves does not change in the
 * seconds between this read and their email.
 */
async function recipientCountries(storeId: string, pending: { customerId: string | null }[]) {
  const ids = [...new Set(pending.map((d) => d.customerId).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return new Map<string, string | null>();
  const rows = await db.customer.findMany({ where: { storeId, id: { in: ids } }, select: { id: true, defaultAddress: { select: { countryCode: true } } } });
  return new Map(rows.map((r) => [r.id, r.defaultAddress?.countryCode ?? null]));
}

/** True when the run stopped because the campaign is no longer SENDING (cancelled mid-batch). */
async function sendPending(store: CampaignStore, campaign: CampaignRow, deadline: number): Promise<boolean> {
  const pending = await db.campaignDelivery.findMany({
    where: { storeId: store.id, campaignId: campaign.id, test: false, status: "PENDING" },
    orderBy: { id: "asc" },
    take: SEND_BATCH,
    select: { id: true, customerId: true, recipient: true },
  });
  if (!pending.length) return false;

  // read once per batch, not once per recipient: a product unpublished mid-batch simply stops
  // appearing in the next batch's emails
  const block = await campaignBlockView(store, campaign);
  // and the markets that price it, also once per batch. The block is the same product for everybody;
  // the money on it is not, because each recipient's saved country resolves to its own market — so
  // these rows are read here and the pricing itself happens per email, inside buildCampaignEmail.
  // A campaign featuring nothing has no price to adjust and pays for none of this.
  const markets = block ? await routableMarkets(db, store.id) : [];
  const countries = block ? await recipientCountries(store.id, pending) : new Map<string, string | null>();

  for (const delivery of pending) {
    // out of time rather than out of work: the rest is still PENDING and the caller re-arms the job
    if (Date.now() > deadline) return false;

    const live = await db.campaign.findFirst({ where: { id: campaign.id, storeId: store.id }, select: { status: true } });
    if (live?.status !== "SENDING") return true;

    const customer = delivery.customerId
      ? await db.customer.findFirst({ where: { id: delivery.customerId, storeId: store.id }, select: { id: true, email: true, firstName: true, emailMarketingState: true } })
      : null;
    if (!customer) {
      await settle(delivery.id, { status: "SKIPPED", error: "The customer was deleted before this email went out" });
      continue;
    }
    if (customer.emailMarketingState !== "SUBSCRIBED") {
      await settle(delivery.id, { status: "SKIPPED", error: "Unsubscribed before this email went out" });
      continue;
    }
    if (!customer.email) {
      await settle(delivery.id, { status: "SKIPPED", error: "The customer has no email address" });
      continue;
    }
    // Rule 4 again, for the other thing that can happen between materializing and sending: the
    // address bounced or reported an earlier email as spam. Bulk mail is where a suppression matters
    // most — it is what turns one dead address into a weekly hit on the reputation that order
    // confirmations share — so it is read here, per recipient, rather than filtered once per batch.
    const suppression = await emailSuppression(store.id, customer.email);
    if (suppression) {
      await settle(delivery.id, { status: "SKIPPED", error: suppressionReasonText(suppression.reason) });
      continue;
    }

    // the claim (rule 2): this row is written SENT *before* the transport sees it, and only the
    // worker whose updateMany matched does the sending. A concurrent or replayed run matches
    // nothing here and steps over the recipient instead of mailing them a second copy.
    const claimed = await settle(delivery.id, { status: "SENT", sentAt: new Date(), recipient: customer.email, error: null });
    if (!claimed.count) continue;

    const built = buildCampaignEmail(
      store,
      campaign,
      { customerId: customer.id, email: customer.email, firstName: customer.firstName, countryCode: countries.get(customer.id) ?? null },
      block,
      markets,
    );
    try {
      const [html, text] = await Promise.all([render(built.element), render(built.element, { plainText: true })]);
      const sent = await sendEmail({
        to: [customer.email],
        subject: built.subject,
        html,
        text,
        from: campaignFrom(store.name),
        replyTo: store.contactEmail ?? store.email,
        // the link the client can offer in its own chrome. Deliberately no List-Unsubscribe-Post:
        // one-click promises an endpoint that unsubscribes without asking, and this page asks.
        headers: { "List-Unsubscribe": `<${built.unsubscribeUrl}>` },
      });
      // nothing but the provider's id is left to write: the row already says SENT
      if (sent.id) await db.campaignDelivery.updateMany({ where: { id: delivery.id, status: "SENT" }, data: { providerMessageId: sent.id } });
    } catch (e) {
      // one bad address must never stall a campaign: only a database failure is allowed to throw,
      // so the queue's backoff stays reserved for infrastructure. The claim is walked back by id —
      // this worker owns the row, nobody else moves one that is already SENT.
      const message = e instanceof Error ? e.message : String(e);
      await db.campaignDelivery.updateMany({ where: { id: delivery.id, status: "SENT" }, data: { status: "FAILED", sentAt: null, error: message.slice(0, 1000) } });
    }
  }
  return false;
}

/**
 * Move one delivery out of PENDING, guarded on PENDING, and say whether this caller was the one who
 * moved it. A row that is already SENT, FAILED, SKIPPED or CANCELLED belongs to somebody else's run
 * (or to a cancel) and comes back with count 0.
 */
function settle(id: string, data: { status: "SENT" | "FAILED" | "SKIPPED"; sentAt?: Date; recipient?: string; error?: string | null }) {
  return db.campaignDelivery.updateMany({ where: { id, status: "PENDING" }, data });
}

// ───────────── finishing ─────────────

/** The three counts are recomputed from the log, so a retried batch cannot double-count anything. */
async function syncCounts(storeId: string, campaignId: string): Promise<void> {
  const grouped = await db.campaignDelivery.groupBy({ by: ["status"], where: { storeId, campaignId, test: false }, _count: { _all: true } });
  const count = (status: string) => grouped.find((g) => g.status === status)?._count._all ?? 0;
  await db.campaign.updateMany({
    where: { id: campaignId, storeId },
    data: { sentCount: count("SENT"), failedCount: count("FAILED"), skippedCount: count("SKIPPED") },
  });
}

async function finish(storeId: string, campaignId: string, title: string): Promise<void> {
  const { count } = await db.campaign.updateMany({ where: { id: campaignId, storeId, status: "SENDING" }, data: { status: "SENT", finishedAt: new Date() } });
  if (!count) return;
  const totals = await db.campaign.findFirst({ where: { id: campaignId, storeId }, select: { sentCount: true, failedCount: true, skippedCount: true } });
  await db.event.create({
    data: {
      storeId,
      subjectType: "STORE",
      subjectId: storeId,
      action: "campaign_sent",
      message: `“${title}” finished sending: ${totals?.sentCount ?? 0} sent, ${totals?.skippedCount ?? 0} skipped, ${totals?.failedCount ?? 0} failed`,
      // a job wrote this, not a person: the Phase 5 rule for non-human writers
      attributeToApp: true,
      appTitle: "Campaigns",
    },
  });
}

/**
 * End a campaign that cannot finish or cannot start: the remaining queue is cancelled, the campaign
 * lands CANCELLED with the reason on the activity log, and a caller that was mid-send still rethrows
 * so the job records its failure.
 *
 * `from` is the state being left, because the two callers watch different ones: a batch abandons a
 * SENDING campaign, and the scheduler abandons a SCHEDULED one that was edited into something it
 * refuses to send. Either way it is a status-guarded updateMany, so a merchant who cancelled in the
 * same moment wins and this writes nothing.
 */
async function abandonCampaign(storeId: string, campaignId: string, reason: string, from: "SENDING" | "SCHEDULED" = "SENDING"): Promise<void> {
  const campaign = await db.campaign.findFirst({ where: { id: campaignId, storeId }, select: { title: true, status: true } });
  if (!campaign || campaign.status !== from) return;
  const now = new Date();
  const { count } = await db.campaign.updateMany({ where: { id: campaignId, storeId, status: from }, data: { status: "CANCELLED", cancelledAt: now, finishedAt: now } });
  if (!count) return;
  await db.campaignDelivery.updateMany({ where: { storeId, campaignId, test: false, status: "PENDING" }, data: { status: "CANCELLED", error: reason.slice(0, 1000) } });
  await syncCounts(storeId, campaignId);
  await db.event.create({
    data: {
      storeId,
      subjectType: "STORE",
      subjectId: storeId,
      action: "campaign_send_failed",
      message: from === "SCHEDULED" ? `“${campaign.title}” could not be sent at its scheduled time: ${reason.slice(0, 300)}` : `“${campaign.title}” stopped sending: ${reason.slice(0, 300)}`,
      attributeToApp: true,
      appTitle: "Campaigns",
    },
  });
}

// ───────────── the scheduler ─────────────

/**
 * Start every scheduled campaign whose time has come. Called by /api/cron/jobs before the queue is
 * drained, so a campaign scheduled for 09:00 goes out in the drain that follows it.
 *
 * Claim-first, the rule in src/server/jobs/scan.ts: the SCHEDULED → SENDING updateMany is what makes
 * the work this runner's own, and the job is enqueued in the same transaction only when the claim
 * was won. Two runners racing over one campaign leave one of them with count 0 and no job.
 *
 * `scheduledAt` is naive UTC like every other DateTime here, so the comparison happens in JS against
 * `new Date()` rather than in SQL against a bare now(), which Postgres would read through the
 * session's time zone.
 *
 * Sendability is checked **again**, here, right before the claim. A campaign stays editable while it
 * is SCHEDULED (that is the point of scheduling it), so the assertSendable() that scheduleCampaign()
 * ran says nothing about the body, audience or featured block it has when its time comes: without
 * this check a body emptied after scheduling would go out as a blank email, since this is the only
 * path a scheduled send takes and sendCampaignNow() is not on it.
 */
export async function scanDueCampaigns(limit = 50): Promise<number> {
  const now = new Date();
  const due = await db.campaign.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now } },
    orderBy: { scheduledAt: "asc" },
    take: limit,
    select: { id: true, storeId: true, title: true, ...SENDABLE_SELECT },
  });

  let started = 0;
  for (const campaign of due) {
    try {
      await assertSendable(await campaignStore(campaign.storeId), campaign);
    } catch (e) {
      // a refusal a merchant could have fixed is the campaign's end: it will refuse identically in
      // ten minutes, and a scheduled campaign that silently never sends is worse than one that says
      // why on the activity log. Anything else (a database blip while the scan ran) leaves it
      // SCHEDULED for the next drain rather than throwing away a send over a transient failure.
      if (e instanceof UserError) await abandonCampaign(campaign.storeId, campaign.id, e.message, "SCHEDULED");
      continue;
    }

    const armed = await claimAndEnqueue({
      claim: async (tx) => {
        const claimed = await tx.campaign.updateMany({
          where: { id: campaign.id, storeId: campaign.storeId, status: "SCHEDULED", scheduledAt: { lte: new Date() } },
          data: { status: "SENDING", startedAt: new Date(), sendCursor: null, audienceSize: null, sentCount: 0, failedCount: 0, skippedCount: 0 },
        });
        if (claimed.count) {
          await tx.event.create({
            data: {
              storeId: campaign.storeId,
              subjectType: "STORE",
              subjectId: campaign.storeId,
              action: "campaign_send_started",
              message: `“${campaign.title}” started sending at its scheduled time`,
              attributeToApp: true,
              appTitle: "Campaigns",
            },
          });
        }
        return claimed;
      },
      type: "CAMPAIGN_SEND",
      payload: { storeId: campaign.storeId, campaignId: campaign.id },
      options: { storeId: campaign.storeId, uniqueKey: campaignJobKey(campaign.id) },
    });
    if (armed) started++;
  }
  return started;
}
