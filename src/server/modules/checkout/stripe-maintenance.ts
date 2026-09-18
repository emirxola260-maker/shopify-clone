import "server-only";
import type Stripe from "stripe";
import type { StripeWebhookEventStatus } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { claimAndEnqueue } from "@/server/jobs/scan";
import { handleStripeEvent, storeIdForStripeEvent } from "./stripe-orders";

/**
 * Replaying Stripe events the webhook route could not process.
 *
 * `JobType.STRIPE_EVENT_REPROCESS` has been in the enum since Phase 0 with no producer and no
 * handler, so a `StripeWebhookEvent` row that ended `FAILED` was never retried: recovery depended
 * entirely on Stripe's three-day redelivery window, and after it a PaymentIntent the buyer had
 * already paid had no order and nothing anywhere said so. Worse, nothing *reads* that table —
 * `grep stripeWebhookEvent` finds only the four writes in `src/app/api/stripe/webhook/route.ts` —
 * so a failed row was not merely un-retried, it was invisible.
 *
 * **No Stripe key is needed to replay.** The whole event is on the row (`payload Json`), so a
 * replay is `handleStripeEvent(row.payload)` with no signature to re-verify and no call back to
 * Stripe — except `payment_intent.succeeded`, which re-retrieves its intent, and in production the
 * keys exist by definition because the event came from Stripe in the first place.
 *
 * **Two kinds of candidate**, because two things go wrong:
 *
 * 1. `FAILED` — the handler threw. The route recorded the message and answered 500.
 * 2. `RECEIVED` with no `processedAt`, older than {@link STRIPE_EVENT_STALE_MS} — the function died
 *    between the create at route.ts:28 and the update at :38. The outcome is the same lost order,
 *    and before this pass nothing recovered it at all. The stale floor keeps an in-flight request
 *    from being double-dispatched; dispatch is idempotent regardless.
 *
 * **Scan → claim → enqueue**, the rule `src/server/jobs/scan.ts` spells out. The claim is a
 * status-guarded `updateMany` in the same transaction as the enqueue, so two runners racing one row
 * leave one of them with count 0 and `enqueue()` is reached once per claim. That matters more than
 * usual here: `enqueue()`'s uniqueKey upsert resets `attempts` and `lastError`, so a scan that
 * re-armed the same key every ten minutes would reset the retry budget `runJobs` uses for its
 * backoff and its `maxAttempts` ceiling — a job that fails forever would be retried forever and
 * never surface. The in-flight check in {@link armReprocess} closes the one gap the claim alone
 * leaves, because claiming a stale `RECEIVED` row cannot move it out of `RECEIVED`.
 *
 * Nothing here invalidates a cache tag: no `tags.*` entry covers the Stripe ledger, and nothing
 * under `"use cache"` reads it.
 */

/**
 * Times a single event may be dispatched before the row is left for a human. Each dispatch — by the
 * route or by the job — increments `attempts`, so this is the ceiling on the whole lifetime of the
 * row, not on one arming. It is what stops a permanently broken payload from cycling through the
 * scan forever. {@link STRIPE_EVENT_ARM_CEILING} is what keeps it true: arming a row that cannot
 * finish a whole job budget inside this number would take it past the ceiling it names.
 */
export const STRIPE_EVENT_MAX_ATTEMPTS = 6;
/**
 * How far back the scan looks. Beyond this an unprocessed event is history: the cart it names has
 * very likely been swept (`ABANDONED_CART_RETENTION_DAYS` is 60, and `runCartCleanup` keeps a cart
 * under an open intent for `CART_PAYMENT_GRACE_DAYS`), and replaying it would fail on the missing
 * cart rather than place anything. Rows outside the window keep their `FAILED` status and their
 * error, because that is the only record the failure has.
 */
export const STRIPE_EVENT_REPROCESS_DAYS = 30;
/** How long a `RECEIVED` row with no `processedAt` may be in flight before it counts as abandoned. */
export const STRIPE_EVENT_STALE_MS = 15 * 60_000;
/** Queue-side retries per arming. Deliberately well inside {@link STRIPE_EVENT_MAX_ATTEMPTS}. */
export const STRIPE_EVENT_JOB_MAX_ATTEMPTS = 3;
/**
 * The most attempts a row may already carry and still be armed.
 *
 * The cap is only read when the scan arms, and every one of that arming's job attempts increments the
 * row — so arming at `MAX - 1` would end at `MAX + JOB_MAX - 1`, and the number in the constant above
 * would be a story rather than a ceiling. Refusing above this keeps it a ceiling, and gives
 * {@link announceDeadEvents} something true to say: a `FAILED` row past this point will never be armed
 * again, so once nothing is in flight for it, nothing is going to process it.
 */
export const STRIPE_EVENT_ARM_CEILING = STRIPE_EVENT_MAX_ATTEMPTS - STRIPE_EVENT_JOB_MAX_ATTEMPTS;
/** Rows one scan may arm. A backlog is taken over the following runs. */
export const STRIPE_EVENT_SCAN_LIMIT = 100;
/**
 * Behind customer-visible mail and webhook deliveries (`enqueue`'s default is 100; lower runs
 * first), because a replay is catching up on something that already went wrong, and ahead of the
 * cart cleanup (200), because it may still owe a buyer their order.
 */
export const STRIPE_EVENT_REPROCESS_PRIORITY = 150;

/** One job per event id, so an arming that is already in flight cannot be armed twice. */
export const reprocessJobKey = (eventId: string) => `stripe-event:${eventId}`;

/** The activity-log action written once when a row uses up its attempts. */
const DEAD_EVENT_ACTION = "stripe_event_failed";

export type StripeEventMaintenanceResult = {
  /** Rows this run claimed and armed. */
  enqueued: number;
  /** Candidates skipped because a job for them was already pending or running. */
  inFlight: number;
  /** Rows that crossed the attempt cap and were announced in the store's activity log. */
  deadLettered: number;
};

/**
 * Arm a reprocess for every event the route left behind, and announce the ones past saving.
 *
 * Called from `src/server/maintenance/tasks.ts` as the `stripeEvents` pass, so its result is a
 * public key of the cron response. Platform-wide, like the webhook and retention passes: the index
 * that answers it is `StripeWebhookEvent(status, receivedAt)`, and a per-store loop would trade
 * that for one seek per store to find nothing.
 */
export async function runStripeEventMaintenance(now = new Date(), opts: { limit?: number } = {}): Promise<StripeEventMaintenanceResult> {
  const windowStart = new Date(now.getTime() - STRIPE_EVENT_REPROCESS_DAYS * 86_400_000);
  const staleBefore = new Date(now.getTime() - STRIPE_EVENT_STALE_MS);
  const limit = opts.limit ?? STRIPE_EVENT_SCAN_LIMIT;

  const candidates = await db.stripeWebhookEvent.findMany({
    where: {
      attempts: { lte: STRIPE_EVENT_ARM_CEILING },
      receivedAt: { gte: windowStart },
      OR: [{ status: "FAILED" }, { status: "RECEIVED", processedAt: null, receivedAt: { lt: staleBefore } }],
    },
    select: { id: true, status: true, storeId: true },
    orderBy: { receivedAt: "asc" },
    take: limit,
  });

  let enqueued = 0;
  let inFlight = 0;
  for (const row of candidates) {
    if (await armReprocess(row)) enqueued++;
    else inFlight++;
  }

  return { enqueued, inFlight, deadLettered: await announceDeadEvents(windowStart, limit) };
}

/**
 * Claim one row and arm its job, or report that somebody else already has it.
 *
 * The existence check is the same device `armCartCleanup` uses in
 * `src/server/modules/maintenance/retention.ts`, and it is load-bearing for the stale-`RECEIVED`
 * candidate: that claim guards on `status: "RECEIVED"` and can only leave the row in `RECEIVED`, so
 * it does not move the row out of the set the scan searched. Without the check, a row whose job is
 * still pending fifteen minutes later would be re-armed and have its retry budget reset — the exact
 * trap `src/server/jobs/scan.ts` documents. A `FAILED` row needs none of this: `FAILED → RECEIVED`
 * moves it out by itself.
 */
async function armReprocess(row: { id: string; status: StripeWebhookEventStatus; storeId: string | null }): Promise<boolean> {
  const uniqueKey = reprocessJobKey(row.id);
  const existing = await db.job.findFirst({ where: { uniqueKey, status: { in: ["PENDING", "RUNNING"] } }, select: { id: true } });
  if (existing) return false;
  return claimAndEnqueue({
    claim: (tx) => tx.stripeWebhookEvent.updateMany({ where: { id: row.id, status: row.status, processedAt: null }, data: { status: "RECEIVED" } }),
    type: "STRIPE_EVENT_REPROCESS",
    payload: { eventId: row.id },
    options: { storeId: row.storeId, uniqueKey, maxAttempts: STRIPE_EVENT_JOB_MAX_ATTEMPTS, priority: STRIPE_EVENT_REPROCESS_PRIORITY },
  });
}

/**
 * Say, once, that an event is never going to be processed.
 *
 * A `criticalAlert` STORE `Event` is the shape `webhooks/deliver.ts` already uses for
 * `webhook_disabled`, and Settings › Activity is the only merchant-visible surface this table has.
 * The message carries the Stripe event id, which is also how a second run recognises that the
 * announcement has been made — cheaper and more honest than a column the schema does not have.
 *
 * **Two things have to be true before it is written**, because the sentence says "will not be
 * retried" and the dedupe means it is never revisited or corrected:
 *
 * 1. The row is past {@link STRIPE_EVENT_ARM_CEILING}, so no future scan will arm it.
 * 2. No job is holding {@link reprocessJobKey} for it. A failed job goes back to `PENDING` with a
 *    backoff until its own `maxAttempts` is spent (`src/server/jobs/index.ts`), and the maintenance
 *    passes run *before* the drain in the same request — so without this check the alert could be
 *    written minutes before the retry that places the order, and the store's activity log would keep
 *    a red banner about an event that succeeded.
 */
async function announceDeadEvents(windowStart: Date, limit: number): Promise<number> {
  const dead = await db.stripeWebhookEvent.findMany({
    where: { status: "FAILED", attempts: { gt: STRIPE_EVENT_ARM_CEILING }, receivedAt: { gte: windowStart } },
    select: { id: true, type: true, storeId: true, error: true, attempts: true, payload: true },
    orderBy: { receivedAt: "asc" },
    take: limit,
  });

  let announced = 0;
  for (const row of dead) {
    const inFlight = await db.job.findFirst({ where: { uniqueKey: reprocessJobKey(row.id), status: { in: ["PENDING", "RUNNING"] } }, select: { id: true } });
    if (inFlight) continue;
    const storeId = row.storeId ?? (await attributeToStore(row));
    if (!storeId) {
      console.error(`[stripe] event ${row.id} (${row.type}) failed ${row.attempts} times and belongs to no store: ${row.error ?? "no error recorded"}`);
      continue;
    }
    const already = await db.event.findFirst({
      where: { storeId, subjectType: "STORE", action: DEAD_EVENT_ACTION, message: { contains: row.id } },
      select: { id: true },
    });
    if (already) continue;
    await db.event.create({
      data: {
        storeId,
        subjectType: "STORE",
        subjectId: storeId,
        action: DEAD_EVENT_ACTION,
        message: `The Stripe event ${row.id} (${row.type}) could not be processed after ${row.attempts} attempts and will not be retried: ${row.error ?? "no error recorded"}`,
        criticalAlert: true,
      },
    });
    announced++;
  }
  return announced;
}

/**
 * Find the store of a row the route could not attribute, and remember it.
 *
 * `route.ts` fills `storeId` from `metadata.storeId`, which is ours to set on a PaymentIntent and is
 * not ours to set on a `Dispute` — Stripe builds that object, and its metadata map is the merchant's,
 * empty by default. So every `charge.dispute.*` row arrives with a null store, and the alert this pass
 * exists to write would take the console branch for exactly the event family this wave added. The
 * payload is on the row, so the store can be found the same way the handler finds it, and writing it
 * back means the next reader of the table gets it without repeating the lookup.
 */
async function attributeToStore(row: { id: string; payload: unknown }): Promise<string | null> {
  const storeId = await storeIdForStripeEvent(row.payload as Stripe.Event);
  if (storeId) await db.stripeWebhookEvent.update({ where: { id: row.id }, data: { storeId } }).catch(() => undefined);
  return storeId;
}

/**
 * Process one stored event again. The handler behind `JobType.STRIPE_EVENT_REPROCESS`
 * (`src/server/jobs/handlers.ts`), armed by {@link runStripeEventMaintenance}.
 *
 * The bookkeeping is deliberately the same the route writes at route.ts:38-42 — one status, one
 * `processedAt`, the resolved order and one more attempt — so a row tells the same story whichever
 * path processed it. On a throw the row goes back to `FAILED` with the message and the error is
 * rethrown, because `runJobs` owns the backoff and the `maxAttempts` ceiling and would otherwise
 * record a success. It does **not** kick the queue: this already runs inside a drain, and whatever
 * the replay queues (a confirmation email, a gift card, a webhook delivery) is claimed by the same
 * loop.
 */
export async function reprocessStripeEvent(eventId: string): Promise<void> {
  const row = await db.stripeWebhookEvent.findUnique({ where: { id: eventId } });
  // swept, or deleted with its store: there is nothing left to replay and nothing to record
  if (!row) return;
  // a redelivery beat the job to it, or two runners both armed it: dispatch is idempotent, but
  // there is no reason to spend the attempt
  if (row.status === "PROCESSED" || row.status === "IGNORED") return;

  try {
    const outcome = await handleStripeEvent(row.payload as unknown as Stripe.Event);
    await db.stripeWebhookEvent.update({
      where: { id: row.id },
      data: {
        status: outcome.status,
        processedAt: new Date(),
        orderId: outcome.orderId ?? null,
        // the handler resolved a store the route could not name (a dispute payload carries no
        // metadata of ours); never null one the route did name
        storeId: outcome.storeId ?? row.storeId,
        attempts: { increment: 1 },
        error: outcome.note ?? null,
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.stripeWebhookEvent.update({ where: { id: row.id }, data: { status: "FAILED", error: message.slice(0, 2000), attempts: { increment: 1 } } }).catch(() => undefined);
    throw e;
  }
}
