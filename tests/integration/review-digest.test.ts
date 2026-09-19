import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * One case needs the transport to fail, which is the only thing about a send this suite cannot do
 * with the real file transport. Everything else goes through it unchanged: the mock delegates.
 */
const mail = vi.hoisted(() => ({ fail: false }));
vi.mock("@/server/email", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/email")>();
  return {
    ...real,
    sendEmail: async (input: Parameters<typeof real.sendEmail>[0]) => {
      if (mail.fail) throw new Error("the mail transport is down");
      return real.sendEmail(input);
    },
  };
});

import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { DEV_MAIL_DIR } from "@/server/email";
import { consume, resetRateLimitMemory, windowFor } from "@/server/api/rate-limit";
import { saveProduct } from "@/server/modules/products";
import { submitReview } from "@/server/modules/reviews";
import { REASON_DISABLED, REASON_REVIEW_THROTTLED, reviewThrottleKey, saveNotificationTemplate } from "@/server/modules/notifications";
import { STAFF_REVIEW_EMAILS_PER_WINDOW, STAFF_REVIEW_WINDOW_MS } from "@/server/modules/notifications/catalog";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

/**
 * A burst of reviews must not become a burst of staff email (docs/PLAN.md Phase 7, wave B).
 *
 * `submitReview` arms one SEND_EMAIL job per stored review, inside the review's own transaction, so
 * a rolled-back review arms nothing — that property is the reason the throttle is not a conditional
 * enqueue. The window is spent at delivery instead: `prepare()`'s STAFF_NEW_REVIEW arm takes a slot
 * off the existing `ApiRateWindow` limiter and, when the window is spent, hands `dispatch` a `skip`,
 * so every held email is a SUPPRESSED row that says why rather than a mail that silently never
 * happened. The one email that does go says how many reviews are waiting.
 *
 * This is a throttle, not a digest: nothing is held back and re-sent later, and there is no
 * multi-review template. What the held reviews have is the moderation queue and the count in the
 * next email.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** A second store, to prove the window is per store and not per platform. */
let other: Awaited<ReturnType<typeof createTestStore>>;
/** Addresses of the throwaway stores individual cases make, so the mail sweep below finds their mail. */
const extraAddresses: string[] = [];
/** Read before anything is sent, so the sweep at the end need not read the whole directory. */
const startedAt = Date.now() - 1;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  // `consume` floors to window boundaries, so a burst that straddles one is two emails and not a
  // throttle failure. The window is an hour and this file runs in about a second: stepping over a
  // boundary that is about to arrive costs at most a moment and makes the cases below deterministic.
  const untilBoundary = windowFor(Date.now(), STAFF_REVIEW_WINDOW_MS).resetAt.getTime() - Date.now();
  if (untilBoundary < 3_000) await new Promise((resolve) => setTimeout(resolve, untilBoundary + 50));

  ctx = await createTestStore("Review throttle");
  other = await createTestStore("Other review throttle");
  registerAllJobHandlers();
  // whatever an earlier file (or an earlier run of this one) spent on these keys is not ours
  resetRateLimitMemory();
});

afterAll(async () => {
  await db.apiRateWindow.deleteMany({ where: { key: { in: [reviewThrottleKey(ctx.store.id), reviewThrottleKey(other.store.id)] } } });
  await ctx.cleanup();
  await other.cleanup();
  // staff notifications go to each store's own address, which is this file's and nobody else's
  const ours = new Set([ctx.store.email, other.store.email, ...extraAddresses]);
  sweepDevMail(startedAt, (to) => to.some((address) => ours.has(address)));
  resetRateLimitMemory();
});

// ───────────── builders ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "CONTINUE",
  tracked: false,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Item",
  handle: "",
  descriptionHtml: "",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

let n = 0;
/** An ACTIVE, published product of `store`. `saveProduct` publishes what it sets ACTIVE. */
async function makeProduct(title = `Throttled item ${++n}`, store = storeId()) {
  const { id } = await saveProduct(store, null, productInput({ title }));
  return db.product.findUniqueOrThrow({ where: { id }, select: { id: true, title: true } });
}

const submission = (over: Record<string, unknown> = {}) => ({ rating: 5, title: "Lovely", body: "Exactly as described.", authorName: "Ada", email: "ada@example.com", ...over });

// ───────────── drivers ─────────────

/**
 * Submit `count` reviews of one product and drain exactly the jobs they armed.
 *
 * runJobs() claims across the whole database, so everything else is parked two days out (past any
 * session offset) first, RUNNING rows included — its stale-job recovery would otherwise claim those
 * too. The same shape tests/integration/reviews.test.ts uses for one job.
 */
async function drain(mine: string[], { expect: status = "SUCCEEDED" }: { expect?: "SUCCEEDED" | "PENDING" } = {}) {
  const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { notIn: mine } }, select: { id: true, runAt: true } });
  await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
  try {
    await runJobs({ maxJobs: mine.length + 2, budgetMs: 20_000 });
  } finally {
    for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
  }
  // another builder's suite may enqueue against this same database while we drain, so what is
  // asserted is our own jobs' outcome rather than how many the runner happened to process
  const after = await db.job.findMany({ where: { id: { in: mine } }, select: { status: true, lastError: true } });
  expect(after.map((j) => j.status)).toEqual(Array(mine.length).fill(status));
  return after;
}

async function submitAndDrain(productId: string, count: number, store = storeId()) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push((await submitReview(store, productId, submission({ authorName: `Reviewer ${ids.length + 1}` }))).id);
  const ours = await db.job.findMany({ where: { uniqueKey: { in: ids.map((id) => `staff-new-review:${id}`) } }, select: { id: true } });
  expect(ours).toHaveLength(count);
  // a held email is a finished job, not a failed one: the throttle is an outcome, never an error
  for (const job of await drain(ours.map((j) => j.id))) expect(job.lastError).toBeNull();
  return ids;
}

const deliveries = (store: string) => db.notificationDelivery.findMany({ where: { storeId: store, kind: "STAFF_NEW_REVIEW" }, orderBy: { createdAt: "asc" } });

/** Emails the file transport wrote since `since`, addressed to `to`, newest first. */
const mailTo = (since: number, to: string) =>
  readdirSync(DEV_MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()
    .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string; text: string })
    .filter((m) => m.to.includes(to));

// ───────────── tests ─────────────

describe("the staff new-review email throttle", () => {
  it("sends one email for a burst and suppresses the rest with the throttle's reason", async () => {
    const product = await makeProduct("Throttled Kettle");
    const since = Date.now() - 1;
    const burst = 3;
    expect(STAFF_REVIEW_EMAILS_PER_WINDOW, "the case below assumes a burst outruns the window").toBeLessThan(burst);

    await submitAndDrain(product.id, burst);

    const rows = await deliveries(storeId());
    expect(rows).toHaveLength(burst);
    const sent = rows.filter((r) => r.status === "SENT");
    const held = rows.filter((r) => r.status === "SUPPRESSED");
    expect(sent).toHaveLength(STAFF_REVIEW_EMAILS_PER_WINDOW);
    expect(held).toHaveLength(burst - STAFF_REVIEW_EMAILS_PER_WINDOW);
    // nothing goes missing silently: every held email is a row saying which rule held it
    for (const row of held) expect(row.error).toBe(REASON_REVIEW_THROTTLED);
    // the store lists no staff notification recipients, so it falls back to its own address
    expect(sent[0].recipient).toBe(ctx.store.email);

    // exactly one email reached the transport, and it says how many reviews are waiting
    const mail = mailTo(since, ctx.store.email);
    expect(mail).toHaveLength(STAFF_REVIEW_EMAILS_PER_WINDOW);
    expect(mail[0].text).toContain(`${burst} reviews are waiting`);
    expect(await db.review.count({ where: { storeId: storeId(), status: "PENDING" } })).toBe(burst);
  });

  it("counts each store's window separately", async () => {
    // the first store's window is spent by the case above; this one has never been mailed
    const product = await makeProduct("Other Kettle", other.store.id);
    const since = Date.now() - 1;

    await submitAndDrain(product.id, 1, other.store.id);

    const rows = await deliveries(other.store.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("SENT");
    expect(rows[0].error).toBeNull();
    const mail = mailTo(since, other.store.email);
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain("1 review is waiting");
  });

  it("sends again once the clock crosses the next window boundary", async () => {
    // `consume` floors to window boundaries (`windowFor`), so waiting proves nothing and would take an
    // hour. Crossing the boundary changes exactly one thing — which row the key counts in — so the
    // spent window is moved a whole window into the past, and the in-process short-circuit (which is
    // keyed by window start, and is what answers the second call of a burst without a query) is
    // cleared with it.
    const key = reviewThrottleKey(storeId());
    const { start } = windowFor(Date.now(), STAFF_REVIEW_WINDOW_MS);
    const moved = await db.apiRateWindow.updateMany({ where: { key }, data: { windowStart: new Date(start.getTime() - STAFF_REVIEW_WINDOW_MS) } });
    expect(moved.count, "the burst above spent a window under this key").toBe(1);
    resetRateLimitMemory();

    const before = (await deliveries(storeId())).length;
    const product = await makeProduct("Next Window Kettle");
    const since = Date.now() - 1;
    await submitAndDrain(product.id, 1);

    const rows = await deliveries(storeId());
    expect(rows).toHaveLength(before + 1);
    const latest = rows[rows.length - 1];
    expect(latest.status).toBe("SENT");
    // and the count it carries is everything still waiting, the three the first burst left included
    const pending = await db.review.count({ where: { storeId: storeId(), status: "PENDING" } });
    const mail = mailTo(since, ctx.store.email);
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain(`${pending} reviews are waiting`);
  });

  it("sends on the retry after a transport failure, instead of holding the email it never sent", async () => {
    /*
     * The failure mode this pins: attempt 1 spends the slot and throws, the job goes back to PENDING,
     * and attempt 2 — asking the throttle again — is told another email went within the hour. The
     * answer is SUPPRESSED, which the queue reads as a finished job, so the review generates no email
     * at all while the delivery log claims one was sent. A slot is therefore spent once per job run,
     * not once per attempt.
     */
    const store = await createTestStore("Retry after a dead transport");
    extraAddresses.push(store.store.email);
    try {
      const product = await makeProduct("Retry Kettle", store.store.id);
      const since = Date.now() - 1;
      const review = await submitReview(store.store.id, product.id, submission());
      const job = await db.job.findFirstOrThrow({ where: { uniqueKey: `staff-new-review:${review.id}` }, select: { id: true } });

      mail.fail = true;
      await drain([job.id], { expect: "PENDING" });
      mail.fail = false;
      const failed = await db.notificationDelivery.findMany({ where: { storeId: store.store.id, kind: "STAFF_NEW_REVIEW" } });
      expect(failed).toHaveLength(1);
      expect(failed[0].status).toBe("FAILED");
      // the window is spent by now — which is exactly what used to hold the retry
      const window = await db.apiRateWindow.findFirstOrThrow({ where: { key: reviewThrottleKey(store.store.id) } });
      expect(window.count).toBe(STAFF_REVIEW_EMAILS_PER_WINDOW);

      await db.job.update({ where: { id: job.id }, data: { runAt: new Date() } });
      await drain([job.id], { expect: "SUCCEEDED" });

      const rows = await db.notificationDelivery.findMany({ where: { storeId: store.store.id, kind: "STAFF_NEW_REVIEW" } });
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("SENT");
      expect(rows[0].error).toBeNull();
      expect(mailTo(since, store.store.email)).toHaveLength(1);
      // and the retry did not take a second slot off the store's hour
      expect((await db.apiRateWindow.findFirstOrThrow({ where: { key: reviewThrottleKey(store.store.id) } })).count).toBe(STAFF_REVIEW_EMAILS_PER_WINDOW);
    } finally {
      mail.fail = false;
      await db.apiRateWindow.deleteMany({ where: { key: reviewThrottleKey(store.store.id) } });
      await store.cleanup();
    }
  });

  it("spends no window on an email the store has switched off, and says so instead", async () => {
    /*
     * Two things at once, and the second is why the first matters. A store that turns this kind off
     * must read "Turned off in Settings › Notifications" in its delivery log, not "another one was
     * sent within the hour" — the throttle did not stop it, the store did. And the hour it never used
     * must still be there afterwards, or the first review after switching the kind back on is held by
     * a window that was spent on emails nobody ever sent.
     */
    const store = await createTestStore("Reviews switched off");
    extraAddresses.push(store.store.email);
    const staff = { kind: "user", id: "staff", name: "Staff" } as const;
    try {
      await saveNotificationTemplate(store.store.id, { kind: "STAFF_NEW_REVIEW", enabled: false, subject: "", intro: "" }, staff);
      const product = await makeProduct("Switched Off Kettle", store.store.id);
      const first = await submitReview(store.store.id, product.id, submission());
      await drain([(await db.job.findFirstOrThrow({ where: { uniqueKey: `staff-new-review:${first.id}` }, select: { id: true } })).id]);

      const off = await db.notificationDelivery.findMany({ where: { storeId: store.store.id, kind: "STAFF_NEW_REVIEW" } });
      expect(off).toHaveLength(1);
      expect(off[0].status).toBe("SUPPRESSED");
      expect(off[0].error).toBe(REASON_DISABLED);
      expect(await db.apiRateWindow.count({ where: { key: reviewThrottleKey(store.store.id) } })).toBe(0);

      /*
       * And the merchant placeholder, saved through the validator that decides what a subject may
       * name: `{{pending_review_count}}` is offered for this kind, so it saves, and the subject that
       * is delivered carries the real count — both reviews, the held one included.
       */
      await saveNotificationTemplate(store.store.id, { kind: "STAFF_NEW_REVIEW", enabled: true, subject: "{{pending_review_count}} waiting for you", intro: "" }, staff);
      const since = Date.now() - 1;
      const second = await submitReview(store.store.id, product.id, submission({ authorName: "Grace" }));
      await drain([(await db.job.findFirstOrThrow({ where: { uniqueKey: `staff-new-review:${second.id}` }, select: { id: true } })).id]);

      const rows = await db.notificationDelivery.findMany({ where: { storeId: store.store.id, kind: "STAFF_NEW_REVIEW" }, orderBy: { createdAt: "asc" } });
      expect(rows).toHaveLength(2);
      expect(rows[1].status).toBe("SENT");
      expect(rows[1].subject).toBe("2 waiting for you");
      const sent = mailTo(since, store.store.email);
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toBe("2 waiting for you");
    } finally {
      await db.apiRateWindow.deleteMany({ where: { key: reviewThrottleKey(store.store.id) } });
      await store.cleanup();
    }
  });

  it("spends the same window the limiter spends, under a key of the store's own", async () => {
    // the throttle is the shared ApiRateWindow limiter, not a counter of its own: a slot taken here
    // is the slot the next review email would have had
    const key = reviewThrottleKey(other.store.id);
    const row = await db.apiRateWindow.findFirstOrThrow({ where: { key } });
    expect(row.count).toBe(STAFF_REVIEW_EMAILS_PER_WINDOW);
    expect(key).not.toBe(reviewThrottleKey(storeId()));

    const spent = await consume(key, STAFF_REVIEW_EMAILS_PER_WINDOW, STAFF_REVIEW_WINDOW_MS);
    expect(spent.allowed).toBe(false);
  });
});
