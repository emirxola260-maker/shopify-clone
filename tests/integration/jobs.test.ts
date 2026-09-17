import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The job queue's clock. Every DateTime column holds UTC without a zone; the raw SQL that claims
 * jobs has to compare against the same thing, whatever TimeZone the database session runs in
 * (this dev database runs in Europe/Istanbul, three hours ahead of UTC).
 */

import { db } from "@/server/db";
import { enqueue, registerJobHandler, runJobs } from "@/server/jobs";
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
