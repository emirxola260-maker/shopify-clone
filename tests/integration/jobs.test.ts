import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The job queue's clock. Every DateTime column holds UTC without a zone; the raw SQL that claims
 * jobs has to compare against the same thing, whatever TimeZone the database session runs in
 * (this dev database runs in Europe/Istanbul, three hours ahead of UTC).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/server/db";
import { STALE_MS, enqueue, listStoreJobs, queueHealth, registerJobHandler, retryJob, runJobs } from "@/server/jobs";
import { claimAndEnqueue, type ClaimAndEnqueueInput } from "@/server/jobs/scan";
import { UserError } from "@/lib/action";
import { GET as healthGET } from "@/app/api/health/route";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
const ran: string[] = [];

beforeAll(async () => {
  ctx = await createTestStore("Jobs");
  registerJobHandler("EXPORT_CSV", async (job) => {
    ran.push(String(job.payload.tag));
  });
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("claiming jobs", () => {
  it("runs in a session that is not on UTC, which is the point of the test", async () => {
    const [{ zone }] = await db.$queryRaw<{ zone: string }[]>`select current_setting('TimeZone') as zone`;
    expect(zone).not.toBe("UTC");
  });

  it("leaves a job due in an hour alone, and takes one that is due", async () => {
    const tag = `jobs-${Date.now().toString(36)}`;
    await enqueue(db, "EXPORT_CSV", { tag: `${tag}-later` }, { storeId: storeId(), runAt: new Date(Date.now() + 3600_000), uniqueKey: `${tag}-later` });
    await enqueue(db, "EXPORT_CSV", { tag: `${tag}-now` }, { storeId: storeId(), runAt: new Date(Date.now() - 1000), uniqueKey: `${tag}-now` });
    await runJobs({ maxJobs: 50, budgetMs: 10_000 });
    expect(ran).toContain(`${tag}-now`);
    expect(ran).not.toContain(`${tag}-later`);
    const later = await db.job.findUniqueOrThrow({ where: { uniqueKey: `${tag}-later` } });
    expect(later.status).toBe("PENDING");
    expect(later.attempts).toBe(0);
  });

  it("stamps lockedAt with the instant it ran, read back through Prisma", async () => {
    const tag = `jobs-lock-${Date.now().toString(36)}`;
    registerJobHandler("EXPORT_CSV", async (job) => {
      if (job.payload.tag === tag) {
        const row = await db.job.findUniqueOrThrow({ where: { uniqueKey: tag } });
        expect(Math.abs((row.lockedAt?.getTime() ?? 0) - Date.now())).toBeLessThan(15_000);
      }
      ran.push(String(job.payload.tag));
    });
    await enqueue(db, "EXPORT_CSV", { tag }, { storeId: storeId(), uniqueKey: tag });
    await runJobs({ maxJobs: 50, budgetMs: 10_000 });
    expect(ran).toContain(tag);
  });
});

/**
 * The claim-first rule a recurring scan has to follow, because enqueue()'s uniqueKey upsert resets
 * attempts, runAt and lastError: the work is taken with a status-guarded updateMany first, and the
 * job is armed only by the caller that won it. Both jobs here are armed for an hour from now so a
 * drain elsewhere cannot run them.
 */
describe("claim-first enqueue", () => {
  it("arms the job when the claim took the work, and not when a second drain finds it gone", async () => {
    const tag = `claim-${Date.now().toString(36)}`;
    const later = () => new Date(Date.now() + 3600_000);
    // the unit of work a scan would look for: a row still in the state it searches
    await enqueue(db, "EXPORT_CSV", { tag: `${tag}-source` }, { storeId: storeId(), runAt: later(), uniqueKey: `${tag}-source` });
    const claim: ClaimAndEnqueueInput["claim"] = (tx) => tx.job.updateMany({ where: { uniqueKey: `${tag}-source`, status: "PENDING" }, data: { status: "CANCELLED" } });

    const first = await claimAndEnqueue({ claim, type: "EXPORT_CSV", payload: { tag: `${tag}-first` }, options: { storeId: storeId(), runAt: later(), uniqueKey: `${tag}-first` } });
    expect(first).toBe(true);
    expect(await db.job.findUnique({ where: { uniqueKey: `${tag}-first` } })).not.toBeNull();

    const second = await claimAndEnqueue({ claim, type: "EXPORT_CSV", payload: { tag: `${tag}-second` }, options: { storeId: storeId(), runAt: later(), uniqueKey: `${tag}-second` } });
    expect(second).toBe(false);
    expect(await db.job.findUnique({ where: { uniqueKey: `${tag}-second` } })).toBeNull();
  });
});

/**
 * The drain is charged against a wall clock, because the cron function it runs inside is killed at
 * maxDuration (src/app/api/cron/jobs/route.ts) and a killed function leaves its claimed job RUNNING.
 * The budget is a floor on when the loop stops looking for more work, not a timeout on the handler
 * already running — so the honest assertion is "budget plus at most one handler".
 */
describe("the drain's time budget", () => {
  const SLEEP_MS = 250;
  const BUDGET_MS = 500;

  it("stops looking for work when the budget is spent and leaves the rest PENDING", async () => {
    const tag = `budget-${Date.now().toString(36)}`;
    registerJobHandler("METAFIELD_CLEANUP", async () => {
      await new Promise((resolve) => setTimeout(resolve, SLEEP_MS));
    });
    // priority 1 beats the default 100, so the drain takes these before anything else the dev
    // database happens to have pending
    for (let i = 0; i < 10; i++) {
      await enqueue(db, "METAFIELD_CLEANUP", { tag }, { storeId: storeId(), priority: 1, uniqueKey: `${tag}-${i}` });
    }

    const started = Date.now();
    await runJobs({ maxJobs: 200, budgetMs: BUDGET_MS });
    const elapsed = Date.now() - started;

    // it may finish the handler it had already started; it may not start another one after that.
    // Draining all ten would take ~2.5s, comfortably past this ceiling.
    expect(elapsed).toBeLessThan(BUDGET_MS + SLEEP_MS + 1_000);
    const mine = await db.job.findMany({ where: { storeId: storeId(), type: "METAFIELD_CLEANUP" }, select: { status: true } });
    expect(mine).toHaveLength(10);
    expect(mine.filter((j) => j.status === "SUCCEEDED").length).toBeGreaterThan(0);
    expect(mine.filter((j) => j.status === "PENDING").length).toBeGreaterThan(0);

    await db.job.deleteMany({ where: { storeId: storeId(), type: "METAFIELD_CLEANUP" } });
  });
});

/**
 * What happens to the job a killed function had already claimed. recoverStale() runs at the top of
 * every drain; STALE_MS is how long it waits before deciding the runner is gone.
 */
describe("recovering a job whose runner died", () => {
  const stale = (ms: number) =>
    db.job.create({
      data: {
        storeId: storeId(),
        type: "BEST_SELLING_RECOMPUTE",
        status: "RUNNING",
        lockedAt: new Date(Date.now() - ms),
        lockedBy: "w-gone",
        // due in an hour, so recovery is the only thing that can touch it in this test
        runAt: new Date(Date.now() + 3_600_000),
      },
    });

  it("puts a job RUNNING past the stale window back to PENDING, and leaves a fresh one alone", async () => {
    const dead = await stale(STALE_MS + 1_000);
    const alive = await stale(STALE_MS - 60_000);

    // maxJobs 0: recoverStale() is the part under test, and this must not drain the dev queue
    await runJobs({ maxJobs: 0, budgetMs: 0 });

    const recovered = await db.job.findUniqueOrThrow({ where: { id: dead.id } });
    expect(recovered.status).toBe("PENDING");
    expect(recovered.lockedAt).toBeNull();
    expect(recovered.lockedBy).toBeNull();
    const untouched = await db.job.findUniqueOrThrow({ where: { id: alive.id } });
    expect(untouched.status).toBe("RUNNING");
    expect(untouched.lockedBy).toBe("w-gone");

    await db.job.deleteMany({ where: { id: { in: [dead.id, alive.id] } } });
  });
});

/**
 * The relationship that made this a bug: a stale window equal to the cron cadence means a killed
 * function's job is recovered only once the next run is already underway. Pinning it here is what
 * stops a later change to either number from silently converging them again.
 */
describe("the stale window against the cron cadence", () => {
  /** Shortest gap between two firings of a five-field cron expression, for the shapes we use. */
  function cronIntervalMs(schedule: string): number {
    const [minute, hour] = schedule.trim().split(/\s+/);
    const everyNMinutes = /^\*\/(\d+)$/.exec(minute);
    if (everyNMinutes && hour === "*") return Number(everyNMinutes[1]) * 60_000;
    const everyNHours = /^\*\/(\d+)$/.exec(hour);
    if (everyNHours) return Number(everyNHours[1]) * 3_600_000;
    if (hour === "*") return 3_600_000; // a fixed minute of every hour
    return 24 * 3_600_000; // a fixed time of day, e.g. the Hobby-plan "0 5 * * *"
  }

  it("recovers a claimed job well before the next cron run, whatever vercel.json says", () => {
    const vercel = JSON.parse(readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")) as {
      crons: { path: string; schedule: string }[];
    };
    const cron = vercel.crons.find((c) => c.path === "/api/cron/jobs");
    expect(cron, "vercel.json no longer schedules /api/cron/jobs").toBeDefined();
    const intervalMs = cronIntervalMs(cron!.schedule);
    expect(intervalMs).toBeGreaterThan(0);
    expect(STALE_MS).toBeLessThan(intervalMs);
    // not merely less: a window that only just fits gives a killed run no margin at all
    expect(STALE_MS).toBeLessThanOrEqual(intervalMs / 2);
  });
});

/**
 * The health probe, which exists so that "is it up?" stops meaning "run the housekeeping".
 * docs/DEPLOY.md's only post-deploy check used to be a GET of /api/cron/jobs, and that route
 * releases expired reservations, retries webhooks, starts due campaigns and drains the queue — a
 * monitor pointed at it would have been doing real work on every ping. So the first thing asserted
 * here is a negative: the probe enqueues nothing and runs nothing.
 */
describe("the health probe", () => {
  const SECRET = "health-probe-test-secret";
  let realSecret: string | undefined;

  beforeAll(() => {
    realSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = SECRET;
  });

  afterAll(() => {
    if (realSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = realSecret;
  });

  const call = (token?: string) =>
    healthGET(new Request("https://shopcraft.test/api/health", { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } }));

  it("answers ok, and tells an anonymous caller nothing else about the store", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("gives the queue's counters to a caller holding CRON_SECRET", async () => {
    const response = await call(SECRET);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.db).toBe("up");
    expect(typeof body.pendingJobs).toBe("number");
    expect(typeof body.failedJobs24h).toBe("number");
    // null when nothing is waiting, a non-negative lateness in milliseconds when something is
    expect(body.oldestPendingAgeMs === null || typeof body.oldestPendingAgeMs === "number").toBe(true);
  });

  it("treats a wrong secret as an anonymous caller rather than refusing", async () => {
    const response = await call("not-the-secret");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("runs no job and enqueues nothing, unlike the cron route", async () => {
    const tag = `health-${Date.now().toString(36)}`;
    // due a second ago and top priority: any drain at all would take this one first
    await enqueue(db, "EXPORT_CSV", { tag }, { storeId: storeId(), priority: 1, runAt: new Date(Date.now() - 1000), uniqueKey: tag });
    const before = await db.job.count();

    await call(SECRET);
    await call();

    expect(await db.job.count()).toBe(before);
    const mine = await db.job.findUniqueOrThrow({ where: { uniqueKey: tag } });
    expect(mine.status).toBe("PENDING");
    expect(mine.attempts).toBe(0);
    expect(ran).not.toContain(tag);
    // and the counters saw it
    const counted = (await (await call(SECRET)).json()) as { pendingJobs: number; oldestPendingAgeMs: number };
    expect(counted.pendingJobs).toBeGreaterThan(0);
    expect(counted.oldestPendingAgeMs).toBeGreaterThanOrEqual(0);

    await db.job.delete({ where: { id: mine.id } });
  });

  it("answers 503 when the database cannot be reached, which is the whole point of the probe", async () => {
    const down = vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("connection refused"));
    try {
      const response = await call();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false });
    } finally {
      down.mockRestore();
    }

    // a trusted caller is told what went wrong, because they are the one who can fix it
    const alsoDown = vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("connection refused"));
    try {
      const response = await call(SECRET);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, db: "down", error: expect.stringContaining("connection refused") });
    } finally {
      alsoDown.mockRestore();
    }
  });

  it("reads the queue through the same function the probe uses", async () => {
    const health = await queueHealth();
    expect(health.db).toBe("up");
    expect(Number.isInteger(health.pendingJobs)).toBe(true);
    expect(Number.isInteger(health.failedJobs24h)).toBe(true);
  });
});

/**
 * Settings › Jobs. Until this list existed, a SEND_EMAIL job that used up its eight attempts was
 * written to console.error on a server nobody reads and shown in no screen at all: the merchant's
 * only symptom was mail that never arrived.
 */
describe("the queue a merchant can see", () => {
  const FAILING = "Handler blew up on purpose";

  /** A job of this store that fails once and is out of attempts, plus the row it left behind. */
  async function failOneJob(tag: string) {
    registerJobHandler("EXPORT_CSV", async (job) => {
      if (job.payload.tag === tag) throw new Error(FAILING);
      ran.push(String(job.payload.tag));
    });
    await enqueue(db, "EXPORT_CSV", { tag }, { storeId: storeId(), priority: 1, uniqueKey: tag, maxAttempts: 1 });
    await runJobs({ maxJobs: 5, budgetMs: 10_000 });
    return db.job.findUniqueOrThrow({ where: { uniqueKey: tag } });
  }

  it("shows a job that used up its attempts, with the handler's own message", async () => {
    const tag = `failed-${Date.now().toString(36)}`;
    const row = await failOneJob(tag);
    expect(row.status).toBe("FAILED");

    const { rows, counts } = await listStoreJobs(storeId(), {});
    const listed = rows.find((r) => r.id === row.id);
    expect(listed).toMatchObject({ type: "EXPORT_CSV", status: "FAILED", attempts: 1, maxAttempts: 1 });
    expect(listed?.lastError).toContain(FAILING);
    expect(counts.failed).toBeGreaterThan(0);

    await db.job.delete({ where: { id: row.id } });
  });

  it("shows this store's jobs and nobody else's, and never the platform's own", async () => {
    const other = await createTestStore("Someone else's queue");
    try {
      const mine = await enqueue(db, "EXPORT_CSV", { tag: "mine" }, { storeId: storeId(), runAt: new Date(Date.now() + 3600_000), uniqueKey: `scope-mine-${Date.now().toString(36)}` });
      const theirs = await enqueue(db, "EXPORT_CSV", { tag: "theirs" }, { storeId: other.store.id, runAt: new Date(Date.now() + 3600_000), uniqueKey: `scope-theirs-${Date.now().toString(36)}` });
      // storeId null is a platform-level job (see the comment on listStoreJobs): no store's staff owns it
      const platform = await enqueue(db, "EXPORT_CSV", { tag: "platform" }, { storeId: null, runAt: new Date(Date.now() + 3600_000), uniqueKey: `scope-platform-${Date.now().toString(36)}` });

      const ids = (await listStoreJobs(storeId(), {})).rows.map((r) => r.id);
      expect(ids).toContain(mine.id);
      expect(ids).not.toContain(theirs.id);
      expect(ids).not.toContain(platform.id);

      await db.job.deleteMany({ where: { id: { in: [mine.id, theirs.id, platform.id] } } });
    } finally {
      await other.cleanup();
    }
  });

  it("re-arms a failed job, and refuses one that belongs to another store", async () => {
    const other = await createTestStore("Not my job");
    try {
      const tag = `retry-${Date.now().toString(36)}`;
      const row = await failOneJob(tag);
      expect(row.status).toBe("FAILED");

      // another store's staff cannot reach it: same id, wrong store
      await expect(retryJob(other.store.id, row.id)).rejects.toThrow(UserError);
      expect((await db.job.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("FAILED");

      await retryJob(storeId(), row.id);
      const rearmed = await db.job.findUniqueOrThrow({ where: { id: row.id } });
      expect(rearmed).toMatchObject({ status: "PENDING", attempts: 0, lastError: null, finishedAt: null, lockedBy: null });
      // and a job that is not FAILED is not something to retry
      await expect(retryJob(storeId(), row.id)).rejects.toThrow(UserError);

      await db.job.delete({ where: { id: row.id } });
    } finally {
      await other.cleanup();
    }
  });
});
