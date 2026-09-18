import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The job queue's clock. Every DateTime column holds UTC without a zone; the raw SQL that claims
 * jobs has to compare against the same thing, whatever TimeZone the database session runs in
 * (this dev database runs in Europe/Istanbul, three hours ahead of UTC).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/server/db";
import { STALE_MS, enqueue, registerJobHandler, runJobs } from "@/server/jobs";
import { claimAndEnqueue, type ClaimAndEnqueueInput } from "@/server/jobs/scan";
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
