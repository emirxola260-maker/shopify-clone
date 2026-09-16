import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The job queue's clock. Every DateTime column holds UTC without a zone; the raw SQL that claims
 * jobs has to compare against the same thing, whatever TimeZone the database session runs in
 * (this dev database runs in Europe/Istanbul, three hours ahead of UTC).
 */

import { db } from "@/server/db";
import { enqueue, registerJobHandler, runJobs } from "@/server/jobs";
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
