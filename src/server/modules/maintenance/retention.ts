import "server-only";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";

/**
 * What the database is allowed to forget.
 *
 * Four tables grow with traffic and had no delete path of any kind: `StorefrontEvent` (one row per
 * page view, two writers), `Job`, `NotificationDelivery` and `StripeWebhookEvent` — the only DELETE
 * any of them had was the FK cascade that runs when a whole store is removed. Abandoned carts were
 * worse than unswept: `JobType.CART_CLEANUP` has existed in the enum since Phase 2 with no handler
 * and no enqueue, so every cart a shopper walked away from stayed `ACTIVE` forever, holding its
 * lines, its discount codes and its addresses with it.
 *
 * Three rules this file is built on.
 *
 * 1. **`Event` is swept by nothing.** It is the merchant-visible timeline behind the activity log
 *    and the order, customer and gift-card histories (`customers/queries.ts`,
 *    `gift-cards/admin.ts`). The gap inventory called it "StoreEvent" and grouped it with the
 *    storefront beacon; they are not the same table and only one of them is machine exhaust.
 *    Nothing here names it, and `tests/integration/retention.test.ts` asserts that twice — once
 *    against old rows that must survive, once against the source of this file — so a later pass
 *    cannot add it by analogy.
 * 2. **Every cutoff is a JS `Date` bound as a parameter.** These columns are
 *    `timestamp without time zone` holding naive UTC (Prisma's convention), while a session runs in
 *    whatever zone the server has — Europe/Istanbul on this project's development database. A bare
 *    `now()` is a `timestamptz`, and comparing it against a naive column reads that column through
 *    the session zone, moving the effective threshold by the whole offset: east of UTC the sweep
 *    takes rows hours before their time, west of it leaves them hours past it. `(now() at time zone
 *    'UTC')` is the other correct spelling, used where there is no JS clock to bind (see
 *    `src/server/jobs/index.ts`); here there is one, and binding it is also what lets a test pass
 *    its own `now`.
 * 3. **A pass is cheap and bounded.** Each statement deletes at most `SWEEP_LIMIT` rows by id, the
 *    shape `runWebhookMaintenance` established, and the whole pass stops at a wall-clock deadline it
 *    shares with the queue drain — the cron has ~55 seconds for housekeeping *and* every customer
 *    visible email and webhook delivery in the queue. What is left over is taken next run.
 *
 * Nothing here invalidates a cache tag: no `tags.*` entry in `src/server/cache.ts` covers carts,
 * storefront events, jobs, deliveries or the Stripe ledger, and nothing under `use cache` reads
 * them. Nothing here writes an `Event` either — housekeeping is not something a merchant did.
 */

// ───────────────────────── thresholds ─────────────────────────

/**
 * Storefront analytics. Long, because the admin's own range presets go back a year
 * (`RANGE_PRESETS` in `src/lib/analytics/dates.ts` offers `last_12_months`) and the dashboard's
 * session and visitor figures are computed from these rows — a 180-day floor would silently blank
 * the older half of a report the admin still renders. 400 days keeps every preset's primary window
 * whole with a month of slack.
 */
export const STOREFRONT_EVENT_RETENTION_DAYS = 400;
/** A succeeded job is a receipt nobody reads. */
export const JOB_SUCCEEDED_RETENTION_DAYS = 7;
/**
 * A failed job is the only record its failure leaves — `runJobs()` writes the message onto the row
 * and nowhere else, and the queue-visibility screen reads it from there. Swept slowly, and far
 * behind the succeeded ones.
 */
export const JOB_FAILED_RETENTION_DAYS = 90;
/** The delivery log behind the notifications screen: recent enough to answer "did that send?". */
export const NOTIFICATION_DELIVERY_RETENTION_DAYS = 90;
/**
 * The replay-idempotency ledger. Stripe retries a webhook for three days, so this floor has to stay
 * far above that: a row deleted while Stripe is still redelivering its event is a payment processed
 * twice. Only `PROCESSED` rows go — `RECEIVED`, `FAILED` and `IGNORED` are the ones somebody may
 * still need to look at or reprocess.
 */
export const STRIPE_WEBHOOK_EVENT_RETENTION_DAYS = 30;

/**
 * An `ACTIVE` cart nobody has touched for this long is not coming back.
 *
 * This is the one floor in this file with a merchant-visible screen behind it. The Abandoned
 * checkouts list (`listAbandonedCheckouts`, src/server/modules/orders/queries.ts) and its detail and
 * recovery pages read these exact rows and have no date filter of their own, so the screen silently
 * becomes a rolling window this many days wide. Sixty days is deliberate and not the 400 the
 * storefront-event floor got: a recovery email is worth sending for days, not months — the app's own
 * recovery link dies after CART_RECOVERY_LINK_DAYS (30) — so a checkout twice past that is a row
 * nobody will act on, while a storefront event twice past its window is still a point on a chart the
 * merchant is reading. Widening this is a decision about that screen, not about disk.
 */
export const ABANDONED_CART_RETENTION_DAYS = 60;
/** How long a sent recovery link stays live. Deleting its cart turns a link in delivered mail dead. */
export const CART_RECOVERY_LINK_DAYS = 30;
/**
 * How long a cart with an open PaymentIntent is kept after payment was started. The Stripe webhook
 * resolves an intent back to its cart, so deleting one under an intent that has not been cancelled
 * is the one way this sweep could lose money.
 */
export const CART_PAYMENT_GRACE_DAYS = 90;

/**
 * Rows one statement may delete. The cron fires every ten minutes here, but on a plan where it
 * only fires daily a single pass has to clear a whole day — the cap is set for that worse case.
 */
export const SWEEP_LIMIT = 20_000;
/**
 * Carts are capped far lower than rows: each delete cascades to lines, discount codes, applied gift
 * cards, holds and reservations, and the job that runs it shares the queue with customer-visible
 * work. What is left over is taken by the next cleanup.
 */
export const CART_SWEEP_LIMIT = 2_000;
/** At most one cart cleanup per this window, however often the cron runs. */
export const CART_CLEANUP_INTERVAL_MS = 6 * 3_600_000;
/** Behind every customer-visible job in the queue (`enqueue`'s default is 100; lower runs first). */
export const CART_CLEANUP_PRIORITY = 200;

/**
 * Wall clock one sweep may spend when the caller imposes no deadline of its own — which is the case
 * on the cron, because `MaintenanceTask.run` takes no arguments and the route's clock does not reach
 * in here. `runMaintenanceTasks` will not *start* a pass past its deadline, so the only overrun this
 * pass can cause is its own budget on top of that; keeping the budget at the route's own `RESERVE_MS`
 * (5s, the head-room it leaves between the last await and the platform's kill) means the worst case
 * lands on `maxDuration` rather than past it, and costs the drain a run it would have had nothing
 * left for anyway. Whatever a short run does not reach is named in `skipped` and taken next time.
 */
const RETENTION_BUDGET_MS = 5_000;
/**
 * The same, for the cart cleanup — which is a job, not a pass, so it is charged against whichever
 * drain claimed it. It has to stay **below the smallest of those budgets**, because `runJobs` checks
 * its own clock between jobs and never during one: the cheapest drain is `kickJobs()`, which runs
 * inside `after()` on an ordinary storefront or admin request with `budgetMs: 15_000`, and this job's
 * priority (200, behind everything customer-facing) means it is normally claimed at the *tail* of
 * that budget rather than the head. A cleanup that outlived the request would be killed mid-run,
 * leave its Job row RUNNING until `recoverStale()` finds it five minutes later, and burn one of its
 * three attempts for nothing. A few seconds is the only budget that is honest whenever it is
 * claimed, so it gets the same five the row sweeps get, and whatever a short run does not reach is
 * taken by the next one — which is the pass's whole design.
 */
const CART_CLEANUP_BUDGET_MS = 5_000;

const DAY_MS = 86_400_000;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

// ───────────────────────── the row sweeps ─────────────────────────

export type SweepOptions = {
  /** `Date.now()` value to stop at. Past it, the remaining steps are named in `skipped` and skipped. */
  deadlineAt?: number;
  /** Rows one statement may take. */
  limit?: number;
};

export type RetentionSweepResult = {
  storefrontEvents: number;
  jobs: number;
  notificationDeliveries: number;
  stripeWebhookEvents: number;
  /** 1 when this run armed a `CART_CLEANUP` job, 0 when one was already in flight or recent. */
  cartCleanupQueued: number;
  /** Steps the deadline arrived before. Empty on a healthy run; a growing list means the cron is short. */
  skipped: string[];
};

/**
 * Delete what four append-only tables no longer need, and arm the cart cleanup.
 *
 * Called from `src/server/maintenance/tasks.ts` as the `retention` pass, so its result is a public
 * key of the cron response. Deliberately platform-wide, like `runWebhookMaintenance`: these tables
 * are infrastructure, the deletes are driven by the timestamp indexes that groundwork added
 * (`StorefrontEvent(occurredAt)`, `NotificationDelivery(createdAt)`, `Job(status, finishedAt)`),
 * and a per-store loop would trade those for one seek per store to delete nothing.
 */
export async function runRetentionSweep(now = new Date(), opts: SweepOptions = {}): Promise<RetentionSweepResult> {
  const deadlineAt = opts.deadlineAt ?? Date.now() + RETENTION_BUDGET_MS;
  const limit = opts.limit ?? SWEEP_LIMIT;
  const skipped: string[] = [];

  /** Run one statement, or name it and move on when the clock has run out. */
  const step = async (name: string, run: () => Promise<number>): Promise<number> => {
    if (Date.now() >= deadlineAt) {
      skipped.push(name);
      return 0;
    }
    return run();
  };

  const storefrontEvents = await step(
    "storefrontEvents",
    () => db.$executeRaw`
      DELETE FROM "StorefrontEvent" WHERE "id" IN (
        SELECT "id" FROM "StorefrontEvent" WHERE "occurredAt" < ${daysBefore(now, STOREFRONT_EVENT_RETENTION_DAYS)} LIMIT ${limit}
      )`,
  );

  // two statuses, two ages, one count: a PENDING or RUNNING job is live work and is never touched,
  // whatever its age, because nothing but the row itself says the work is still owed
  const succeededJobs = await step(
    "jobsSucceeded",
    () => db.$executeRaw`
      DELETE FROM "Job" WHERE "id" IN (
        SELECT "id" FROM "Job" WHERE "status" = 'SUCCEEDED' AND "finishedAt" < ${daysBefore(now, JOB_SUCCEEDED_RETENTION_DAYS)} LIMIT ${limit}
      )`,
  );
  const failedJobs = await step(
    "jobsFailed",
    () => db.$executeRaw`
      DELETE FROM "Job" WHERE "id" IN (
        SELECT "id" FROM "Job" WHERE "status" = 'FAILED' AND "finishedAt" < ${daysBefore(now, JOB_FAILED_RETENTION_DAYS)} LIMIT ${limit}
      )`,
  );

  const notificationDeliveries = await step(
    "notificationDeliveries",
    () => db.$executeRaw`
      DELETE FROM "NotificationDelivery" WHERE "id" IN (
        SELECT "id" FROM "NotificationDelivery" WHERE "createdAt" < ${daysBefore(now, NOTIFICATION_DELIVERY_RETENTION_DAYS)} LIMIT ${limit}
      )`,
  );

  const stripeWebhookEvents = await step(
    "stripeWebhookEvents",
    () => db.$executeRaw`
      DELETE FROM "StripeWebhookEvent" WHERE "id" IN (
        SELECT "id" FROM "StripeWebhookEvent" WHERE "status" = 'PROCESSED' AND "receivedAt" < ${daysBefore(now, STRIPE_WEBHOOK_EVENT_RETENTION_DAYS)} LIMIT ${limit}
      )`,
  );

  const cartCleanupQueued = await step("cartCleanup", () => armCartCleanup(now));

  return { storefrontEvents, jobs: succeededJobs + failedJobs, notificationDeliveries, stripeWebhookEvents, cartCleanupQueued, skipped };
}

/**
 * Arm one cart cleanup, if none is in flight or recent.
 *
 * Deliberately **without** a `uniqueKey`. `enqueue()`'s unique upsert re-arms a finished key with
 * `attempts: 0` and `lastError: null`, which is right for a new unit of work and wrong for a
 * recurring scan: a cleanup that fails would have its retry budget reset every ten minutes, never
 * reach FAILED and never surface its error — the trap `src/server/jobs/scan.ts` documents. The
 * existence check does the deduplication instead, so at most one cleanup is ever pending, a failing
 * one is allowed to die where the queue-visibility screen can read it, and the next one is created
 * `CART_CLEANUP_INTERVAL_MS` after the last one finished.
 *
 * Two crons overlapping could still arm two; the cost of that is a second job that finds nothing.
 */
async function armCartCleanup(now: Date): Promise<number> {
  const existing = await db.job.findFirst({
    where: {
      type: "CART_CLEANUP",
      OR: [{ status: { in: ["PENDING", "RUNNING"] } }, { finishedAt: { gte: new Date(now.getTime() - CART_CLEANUP_INTERVAL_MS) } }],
    },
    select: { id: true },
  });
  if (existing) return 0;
  // no storeId: the cleanup is platform-wide, like the sweeps above
  await enqueue(db, "CART_CLEANUP", {}, { priority: CART_CLEANUP_PRIORITY, maxAttempts: 3 });
  return 1;
}

// ───────────────────────── the cart cleanup ─────────────────────────

export type CartCleanupResult = {
  carts: number;
  /** Orphaned addresses removed with them — a cart's addresses belong to nothing else. */
  addresses: number;
  storesSwept: number;
  /** True when the limit or the deadline stopped the run before every store was visited. */
  stoppedEarly: boolean;
};

/**
 * Delete abandoned carts, store by store. The handler behind `JobType.CART_CLEANUP`
 * (`src/server/jobs/handlers.ts`), armed by `runRetentionSweep`.
 *
 * **Why a job and not another statement in the sweep.** Every delete above is one indexed
 * statement over a table nobody is reading. This one is many statements of unknown cost — one per
 * store, five exclusions each, cascading into six child tables — and the only index that answers it
 * is `Cart(storeId, status, lastActivityAt)`, which forces the per-store loop. Run inline it would
 * spend the budget the drain needs for mail and webhook deliveries; run as a job it gets the claim
 * with SKIP LOCKED, the backoff, a FAILED row that keeps its error, and a priority that puts it
 * behind everything a customer is waiting for.
 *
 * **What is never deleted**, each because the cart is still somebody's business:
 *
 * - a cart that became an order — `Order.cartId` is `SET NULL`, so the order would survive, but the
 *   trail from the order back to what the shopper actually did would not;
 * - a cart holding a live `GiftCardHold` or `InventoryReservation` (neither consumed nor released).
 *   The hold cascades with the cart, and then the only remaining trace of money taken off a gift
 *   card is its `GiftCardTransaction` pair. Releasing holds is checkout maintenance's job
 *   (`releaseExpiredCheckoutGiftCardHolds`, `releaseExpiredReservations`), which runs in the same
 *   cron a few lines earlier — so such a cart is skipped silently, nothing is written, and it
 *   becomes eligible on a later run once its holder has let go;
 * - a cart whose recovery link is still live, because that link is in mail already delivered;
 * - a cart under a Stripe PaymentIntent that has not been cancelled and is inside the grace window;
 * - any cart that is not `ACTIVE`: `COMPLETED` is the record of a checkout, and `MERGED`/`EXPIRED`
 *   are somebody else's states to own.
 */
export async function runCartCleanup(now = new Date(), opts: SweepOptions = {}): Promise<CartCleanupResult> {
  const deadlineAt = opts.deadlineAt ?? Date.now() + CART_CLEANUP_BUDGET_MS;
  const abandonedBefore = daysBefore(now, ABANDONED_CART_RETENTION_DAYS);
  const recoveryDeadBefore = daysBefore(now, CART_RECOVERY_LINK_DAYS);
  const paymentDeadBefore = daysBefore(now, CART_PAYMENT_GRACE_DAYS);

  let remaining = opts.limit ?? CART_SWEEP_LIMIT;
  let carts = 0;
  let addresses = 0;
  let storesSwept = 0;
  let stoppedEarly = false;

  // ordered by id so a run cut short always resumes from a well-defined place rather than
  // re-visiting whichever stores Postgres happened to return first
  const stores = await db.store.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  for (const store of stores) {
    if (remaining <= 0 || Date.now() >= deadlineAt) {
      stoppedEarly = true;
      break;
    }
    const limitNow = remaining;
    // RETURNING the address ids: a cart's addresses are its own snapshots, and nothing cascades them
    const deleted = await db.$queryRaw<{ shippingAddressId: string | null; billingAddressId: string | null }[]>`
      DELETE FROM "Cart" WHERE "id" IN (
        SELECT c."id" FROM "Cart" c
        WHERE c."storeId" = ${store.id}
          AND c."status" = 'ACTIVE'
          AND c."lastActivityAt" < ${abandonedBefore}
          AND NOT EXISTS (SELECT 1 FROM "Order" o WHERE o."cartId" = c."id")
          AND NOT EXISTS (SELECT 1 FROM "GiftCardHold" h WHERE h."cartId" = c."id" AND h."consumedAt" IS NULL AND h."releasedAt" IS NULL)
          AND NOT EXISTS (SELECT 1 FROM "InventoryReservation" r WHERE r."cartId" = c."id" AND r."consumedAt" IS NULL AND r."releasedAt" IS NULL)
          AND (c."recoveryEmailState" NOT IN ('SCHEDULED', 'SENT') OR COALESCE(c."recoveryEmailSentAt", c."lastActivityAt") < ${recoveryDeadBefore})
          AND (
            c."stripePaymentIntentId" IS NULL
            OR COALESCE(c."stripePaymentIntentStatus", '') = 'canceled'
            OR COALESCE(c."paymentStartedAt", c."lastActivityAt") < ${paymentDeadBefore}
          )
        ORDER BY c."lastActivityAt"
        LIMIT ${remaining}
      )
      RETURNING "shippingAddressId", "billingAddressId"`;

    carts += deleted.length;
    remaining -= deleted.length;
    storesSwept++;
    // the statement came back exactly full, so this store may still have carts nobody looked at —
    // including when it was the last store in the list, which the check at the top of the loop
    // never reaches. Reported here rather than there, so `stoppedEarly` cannot claim a complete run
    // it did not make (nor claim an incomplete one merely because the clock ran out after the work)
    if (deleted.length >= limitNow) stoppedEarly = true;

    const addressIds = [...new Set(deleted.flatMap((c) => [c.shippingAddressId, c.billingAddressId]).filter((id): id is string => id !== null))];
    if (addressIds.length) {
      // every back-relation guarded: this may only remove a snapshot nothing points at any more,
      // which is the same rule `setShippingAddress` follows when it replaces one
      const { count } = await db.mailingAddress.deleteMany({
        where: {
          id: { in: addressIds },
          ordersBilling: { none: {} },
          ordersShipping: { none: {} },
          draftsBilling: { none: {} },
          draftsShipping: { none: {} },
          cartsBilling: { none: {} },
          cartsShipping: { none: {} },
          fulfillmentOrders: { none: {} },
        },
      });
      addresses += count;
    }
  }

  return { carts, addresses, storesSwept, stoppedEarly };
}
