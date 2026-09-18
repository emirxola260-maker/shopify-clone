import "server-only";
import { randomUUID } from "node:crypto";
import type { JobStatus, Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";

// Mirrors the Postgres `JobType` enum: a new job type needs an enum-value migration *and* a line here.
export type JobType =
  | "SEND_EMAIL"
  | "WEBHOOK_DELIVERY"
  | "COLLECTION_RECOMPUTE"
  | "ABANDONED_CHECKOUT_SCAN"
  | "ABANDONED_CHECKOUT_EMAIL"
  | "GIFT_CARD_ISSUE"
  | "RESERVATION_EXPIRY"
  | "CART_CLEANUP"
  | "METAFIELD_CLEANUP"
  | "BEST_SELLING_RECOMPUTE"
  | "STRIPE_EVENT_REPROCESS"
  | "EXPORT_CSV"
  | "CAMPAIGN_SEND";

type Client = Prisma.TransactionClient | typeof db;

export type EnqueueOptions = { storeId?: string | null; runAt?: Date; priority?: number; uniqueKey?: string; maxAttempts?: number };

/**
 * Enqueue a job. Pass a transaction client to make the hand-off atomic with the write
 * that caused it (e.g. order placed → confirmation email). A uniqueKey dedupes pending jobs.
 *
 * Note what the uniqueKey upsert below does on a second call: it sets `attempts: 0`, a fresh
 * `runAt` and `lastError: null` unconditionally. That re-arms a finished key, which is the point —
 * but it also discards the retry budget, so a *recurring scan* that enqueues the same key every
 * drain resets the backoff and the maxAttempts ceiling forever and the job can never reach FAILED.
 * A scan must therefore claim its unit of work with a status-guarded updateMany in the same
 * transaction and enqueue only when it won the claim: see claimAndEnqueue() in ./scan.ts.
 */
export async function enqueue(client: Client, type: JobType, payload: Record<string, unknown>, opts: EnqueueOptions = {}) {
  const data = {
    type,
    payload: payload as Prisma.InputJsonValue,
    storeId: opts.storeId ?? null,
    runAt: opts.runAt ?? new Date(),
    priority: opts.priority ?? 100,
    maxAttempts: opts.maxAttempts ?? 8,
    uniqueKey: opts.uniqueKey ?? null,
  };
  if (!opts.uniqueKey) return client.job.create({ data });
  // re-arm a finished job with the same key, keep a pending one as is
  return client.job.upsert({
    where: { uniqueKey: opts.uniqueKey },
    create: data,
    update: { status: "PENDING", payload: data.payload, runAt: data.runAt, attempts: 0, lastError: null, finishedAt: null, lockedAt: null, lockedBy: null },
  });
}

export type JobRow = { id: string; type: JobType; payload: Record<string, unknown>; storeId: string | null; attempts: number; maxAttempts: number };
type Handler = (job: JobRow) => Promise<void>;

const handlers = new Map<JobType, Handler>();

/** Register the function that processes one job type (see src/server/jobs/handlers.ts). */
export function registerJobHandler(type: JobType, handler: Handler) {
  handlers.set(type, handler);
}

/**
 * Claim the next due job with SKIP LOCKED so concurrent runners never process the same job.
 *
 * Job.runAt and Job.lockedAt are `timestamp without time zone` holding UTC (Prisma's convention); a
 * bare now() is a timestamptz that Postgres would read through the session's TimeZone, claiming a
 * retry hours early on any server not set to UTC. `now() at time zone 'UTC'` is the naive UTC instant
 * those columns hold.
 */
async function claim(worker: string): Promise<JobRow | null> {
  const rows = await db.$queryRaw<JobRow[]>`
    UPDATE "Job" SET "status" = 'RUNNING', "lockedAt" = (now() at time zone 'UTC'), "lockedBy" = ${worker}, "attempts" = "attempts" + 1, "updatedAt" = (now() at time zone 'UTC')
    WHERE "id" = (
      SELECT "id" FROM "Job"
      WHERE "status" = 'PENDING' AND "runAt" <= (now() at time zone 'UTC')
      ORDER BY "priority", "runAt"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "type", "payload", "storeId", "attempts", "maxAttempts"`;
  return rows[0] ?? null;
}

/**
 * Jobs stuck in RUNNING longer than this are assumed crashed and retried.
 *
 * It has to stay well under the cron cadence in vercel.json. At ten minutes against a ten-minute
 * schedule the window equalled the cadence exactly, so a function killed mid-drain left its claimed
 * job RUNNING until the next run was already underway — and if that run was killed too, the job
 * could sit claimed indefinitely. Half the cadence recovers it on the very next run with margin.
 * tests/integration/jobs.test.ts parses vercel.json and pins the relation so the two cannot
 * silently converge again.
 */
export const STALE_MS = 5 * 60_000;

async function recoverStale() {
  await db.$executeRaw`UPDATE "Job" SET "status" = 'PENDING', "lockedAt" = NULL, "lockedBy" = NULL WHERE "status" = 'RUNNING' AND "lockedAt" < (now() at time zone 'UTC') - (${STALE_MS} * interval '1 millisecond')`;
}

/** Process due jobs until none are left or the time budget runs out. */
export async function runJobs({ maxJobs = 50, budgetMs = 20_000 } = {}) {
  const worker = `w-${randomUUID().slice(0, 8)}`;
  const started = Date.now();
  await recoverStale();
  let processed = 0;
  let failed = 0;
  while (processed < maxJobs && Date.now() - started < budgetMs) {
    const job = await claim(worker);
    if (!job) break;
    processed++;
    const handler = handlers.get(job.type);
    try {
      if (!handler) throw new Error(`No handler registered for ${job.type}`);
      await handler(job);
      // updateMany: a job deleted meanwhile (its store was removed) is simply gone, not an error; a job
      // re-armed by enqueue() while it ran (lockedBy cleared) stays PENDING and runs again
      await db.job.updateMany({ where: { id: job.id, status: "RUNNING", lockedBy: worker }, data: { status: "SUCCEEDED", finishedAt: new Date(), lockedAt: null, lockedBy: null } });
    } catch (e) {
      failed++;
      const message = e instanceof Error ? e.message : String(e);
      const exhausted = job.attempts >= job.maxAttempts;
      const backoffMs = Math.min(30_000 * 2 ** (job.attempts - 1), 6 * 3600_000);
      // one job's bookkeeping must never stop the rest of the run
      await db.job
        .updateMany({
          where: { id: job.id, status: "RUNNING", lockedBy: worker },
          data: {
            status: exhausted ? "FAILED" : "PENDING",
            lastError: message.slice(0, 2000),
            runAt: exhausted ? undefined : new Date(Date.now() + backoffMs),
            finishedAt: exhausted ? new Date() : null,
            lockedAt: null,
            lockedBy: null,
          },
        })
        .catch((err) => console.error(`[jobs] could not record the failure of ${job.id}`, err));
      console.error(`[jobs] ${job.type} ${job.id} failed (attempt ${job.attempts}/${job.maxAttempts}): ${message}`);
    }
  }
  return { processed, failed };
}

// ───────────── reading the queue ─────────────

/**
 * What the health probe reports about the queue, for the whole deployment rather than one store.
 *
 * `oldestPendingAgeMs` is how long the oldest *due* job has been waiting — null when nothing is due.
 * That is the number that says the drain has stopped: a backlog of jobs scheduled for tomorrow is
 * not a problem, one job three hours late is. The arithmetic happens in Postgres against
 * `(now() at time zone 'UTC')`, because `Job.runAt` is `timestamp without time zone` holding UTC and
 * this server's clock and the database's are not the same clock.
 */
export type QueueHealth = { db: "up"; pendingJobs: number; oldestPendingAgeMs: number | null; failedJobs24h: number };

export async function queueHealth(): Promise<QueueHealth> {
  const [row] = await db.$queryRaw<{ pending: bigint; oldestDueAgeMs: number | null; failed24h: bigint }[]>`
    SELECT
      count(*) FILTER (WHERE "status" = 'PENDING') AS "pending",
      EXTRACT(EPOCH FROM ((now() at time zone 'UTC') - min("runAt") FILTER (WHERE "status" = 'PENDING' AND "runAt" <= (now() at time zone 'UTC')))) * 1000 AS "oldestDueAgeMs",
      count(*) FILTER (WHERE "status" = 'FAILED' AND "finishedAt" >= (now() at time zone 'UTC') - interval '24 hours') AS "failed24h"
    FROM "Job"`;
  return {
    db: "up",
    pendingJobs: Number(row?.pending ?? 0),
    // EXTRACT yields a numeric, which the driver hands back as a number or a string depending on
    // its scale; Number() takes both, and null stays null because nothing was due
    oldestPendingAgeMs: row?.oldestDueAgeMs == null ? null : Math.max(0, Math.round(Number(row.oldestDueAgeMs))),
    failedJobs24h: Number(row?.failed24h ?? 0),
  };
}

/** One row of Settings › Jobs. Dates are raw; the page formats them in the store's time zone. */
export type StoreJobRow = {
  id: string;
  type: JobType;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  finishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
};

export const STORE_JOBS_PAGE_SIZE = 100;

/**
 * The jobs of one store, newest first, for Settings › Jobs.
 *
 * **`Job.storeId` is nullable and this list shows only rows that carry this store's id.** A job with
 * no store is platform-level work (a rate-window sweep, a cleanup that belongs to the deployment
 * rather than to any merchant); showing it to a store's staff would tell them about machinery they
 * neither own nor can act on, and the retry below would let one store's staff re-arm it. The
 * deployment's own view of those rows is the health probe, which counts every job of every store.
 *
 * With no status filter the list shows the jobs that have not finished — PENDING, RUNNING and
 * FAILED. A SUCCEEDED job is history, and history is what the retention sweep deletes; asking for
 * one explicitly still works.
 */
export async function listStoreJobs(storeId: string, filters: { status?: JobStatus; type?: JobType }): Promise<{ rows: StoreJobRow[]; counts: { pending: number; failed: number } }> {
  const where: Prisma.JobWhereInput = {
    storeId,
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.status ? { status: filters.status } : { status: { in: ["PENDING", "RUNNING", "FAILED"] } }),
  };
  const [rows, pending, failed] = await Promise.all([
    db.job.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: STORE_JOBS_PAGE_SIZE,
      select: { id: true, type: true, status: true, attempts: true, maxAttempts: true, runAt: true, finishedAt: true, lastError: true, createdAt: true },
    }),
    db.job.count({ where: { storeId, status: "PENDING" } }),
    db.job.count({ where: { storeId, status: "FAILED" } }),
  ]);
  return { rows: rows as StoreJobRow[], counts: { pending, failed } };
}

/**
 * Put a failed job back in the queue: a fresh attempt budget, due now, its last error cleared.
 *
 * The write is a status- and store-guarded `updateMany` rather than an `update` on the id, so the
 * worst a wrong id can do is change nothing. Two things it deliberately cannot touch: a job of
 * another store (the `storeId` in the where clause is this store's, and a platform job's is null,
 * which matches nothing), and a job that is not FAILED — re-arming a PENDING one would reset the
 * backoff that is keeping it from hammering whatever it failed against.
 */
export async function retryJob(storeId: string, jobId: string): Promise<{ id: string; type: JobType }> {
  const job = await db.job.findFirst({ where: { id: jobId, storeId }, select: { id: true, type: true, status: true } });
  if (!job) throw new UserError("Job not found");
  if (job.status !== "FAILED") throw new UserError("Only a job that has given up can be retried");
  const { count } = await db.job.updateMany({
    where: { id: jobId, storeId, status: "FAILED" },
    data: { status: "PENDING", attempts: 0, runAt: new Date(), lastError: null, finishedAt: null, lockedAt: null, lockedBy: null },
  });
  // the drain took it back between the read and the write: nothing to do, and nothing to apologise for
  if (count === 0) throw new UserError("That job is already running again");
  return { id: job.id, type: job.type as JobType };
}
