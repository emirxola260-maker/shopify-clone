import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import type { Prisma } from "@/generated/prisma/client";
import { DEV_MAIL_DIR } from "@/server/email";
import type { JobRow } from "@/server/jobs";
import { UserError } from "@/lib/action";
import {
  applyResubscribe,
  applyUnsubscribe,
  audienceWhere,
  campaignJobKey,
  campaignResumeBlocker,
  CampaignFieldError,
  cancelCampaign,
  countAudience,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  listCampaigns,
  runCampaignBatch,
  renderCampaignPreview,
  resumeCampaign,
  scanDueCampaigns,
  scheduleCampaign,
  sendCampaignNow,
  sendCampaignTest,
  signUnsubscribeToken,
  unscheduleCampaign,
  unsubscribeTarget,
  updateCampaign,
  type CampaignContent,
} from "@/server/modules/campaigns";
import { saveProduct } from "@/server/modules/products";
import { listActivity } from "@/server/modules/staff/activity";
import { campaignBlockView, campaignStore } from "@/server/modules/campaigns/render";
import { can, parseStoredPermission } from "@/server/modules/staff/roles";
import { CAMPAIGN_TITLE_MAX } from "@/lib/marketing/campaign";
import { campaignDraftSchema } from "@/lib/schemas/campaign";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Email campaigns against the real database (docs/PLAN.md Appendix T).
 *
 * What it is here to prove: only a SUBSCRIBED customer with an address is ever materialized, a
 * segment can narrow that set but never widen it; a send walks its audience in batches and leaves
 * exactly one delivery row per customer; a batch replayed after a lost response mails nobody twice;
 * consent read again immediately before the send turns a late unsubscribe into SKIPPED rather than
 * an email; cancel stops the rest; a stopped campaign is resumed rather than replaced, so nobody it
 * already reached is mailed a second time and its delivery log survives; and the unsubscribe token
 * flips consent and leaves the customer's own timeline entry behind.
 *
 * Services only, like every other integration file here: the cached storefront reads call
 * cacheLife(), which throws outside a Next render, and the campaign path deliberately never touches
 * them.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
/** Read before anything has been sent, so the sweep at the end need not read the whole directory. */
const startedAt = Date.now() - 1;
const storeId = () => ctx.store.id;
const store = () => ({ id: ctx.store.id, currencyCode: ctx.store.currencyCode, ianaTimezone: ctx.store.ianaTimezone });

beforeAll(async () => {
  ctx = await createTestStore("Campaigns");
  other = await createTestStore("Other Campaigns");
});

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  // this file is by far .data/mail's biggest writer and nothing else ever prunes it; every address
  // it mails comes from nextEmail(), so the sweep can name exactly its own and nobody else's
  sweepDevMail(startedAt, (to) => to.some((address) => OUR_ADDRESS.test(address)));
});

// ───────────── builders ─────────────

let seq = 0;
const nextEmail = () => `c${Date.now().toString(36)}-${seq++}@example.com`;
/** Every address this file mails, and no address any other writer of .data/mail uses. */
const OUR_ADDRESS = /^c[0-9a-z]+-\d+@example\.com$/;

async function makeCustomer(over: { state?: "SUBSCRIBED" | "UNSUBSCRIBED" | "PENDING" | "NOT_SUBSCRIBED"; email?: string | null; tags?: string[]; firstName?: string; storeId?: string } = {}) {
  return db.customer.create({
    data: {
      storeId: over.storeId ?? storeId(),
      email: over.email === null ? null : (over.email ?? nextEmail()),
      firstName: over.firstName ?? "Ada",
      tags: over.tags ?? [],
      emailMarketingState: over.state ?? "SUBSCRIBED",
      emailMarketingOptInLevel: "SINGLE_OPT_IN",
    },
    select: { id: true, email: true },
  });
}

const draft = (over: Record<string, unknown> = {}) => ({
  title: `Campaign ${seq}`,
  subject: "Hello {{customer_first_name}}",
  preheader: null,
  bodyHtml: "<p>Something new is here.</p>",
  audience: "ALL_SUBSCRIBED",
  segmentId: null,
  block: "NONE",
  productId: null,
  collectionId: null,
  ...over,
});

/** One CAMPAIGN_SEND run, as the queue would call the handler. */
const jobFor = (jobStoreId: string, campaignId: string, over: Partial<JobRow> = {}): JobRow => ({
  id: "test-job",
  type: "CAMPAIGN_SEND",
  payload: { storeId: jobStoreId, campaignId },
  storeId: jobStoreId,
  attempts: 1,
  maxAttempts: 8,
  ...over,
});

const mailSince = (since: number) =>
  readdirSync(DEV_MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string; headers?: Record<string, string> });

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 1800,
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
  title: "Harbour Mug",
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
  variants: [variantInput()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

// ───────────── the audience ─────────────

describe("who a campaign is allowed to reach", () => {
  it("takes SUBSCRIBED customers with an address, and nobody else", async () => {
    const yes = await makeCustomer();
    const pending = await makeCustomer({ state: "PENDING" });
    const out = await makeCustomer({ state: "UNSUBSCRIBED" });
    const never = await makeCustomer({ state: "NOT_SUBSCRIBED" });
    const noAddress = await makeCustomer({ email: null });

    const where = await audienceWhere(store(), { audience: "ALL_SUBSCRIBED", segmentId: null });
    const ids = (await db.customer.findMany({ where, select: { id: true } })).map((c) => c.id);
    expect(ids).toContain(yes.id);
    // PENDING said yes once and never confirmed: the account checkbox counts it, bulk mail does not
    for (const c of [pending, out, never, noAddress]) expect(ids).not.toContain(c.id);
  });

  it("lets a segment narrow the audience but never widen it", async () => {
    const vip = await makeCustomer({ tags: ["vip"] });
    const vipUnsubscribed = await makeCustomer({ tags: ["vip"], state: "UNSUBSCRIBED" });
    const plain = await makeCustomer();
    const segment = await db.customerSegment.create({ data: { storeId: storeId(), name: `VIPs ${seq++}`, query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });

    const where = await audienceWhere(store(), { audience: "SEGMENT", segmentId: segment.id });
    const ids = (await db.customer.findMany({ where, select: { id: true } })).map((c) => c.id);
    expect(ids).toEqual([vip.id]);
    expect(ids).not.toContain(vipUnsubscribed.id);
    expect(ids).not.toContain(plain.id);
  });

  it("refuses a segment that has been deleted rather than reaching nobody in silence", async () => {
    const segment = await db.customerSegment.create({ data: { storeId: storeId(), name: `Gone ${seq++}`, query: "number_of_orders >= 1" }, select: { id: true } });
    await db.customerSegment.delete({ where: { id: segment.id } });
    await expect(countAudience(store(), { audience: "SEGMENT", segmentId: segment.id })).rejects.toThrow(/deleted/i);
  });

  it("never reaches another store's customers", async () => {
    const theirs = await makeCustomer({ storeId: other.store.id });
    const where = await audienceWhere(store(), { audience: "ALL_SUBSCRIBED", segmentId: null });
    const ids = (await db.customer.findMany({ where, select: { id: true } })).map((c) => c.id);
    expect(ids).not.toContain(theirs.id);
  });
});

// ───────────── writing one ─────────────

describe("writing a campaign", () => {
  it("stores it as a draft, sanitizing the body, and puts it on the activity log", async () => {
    const { id } = await createCampaign(storeId(), draft({ title: "Sanitized", bodyHtml: '<p>Hi<script>alert(1)</script></p><a href="javascript:x">x</a>' }), null);
    const campaign = await getCampaign(storeId(), id);
    expect(campaign?.status).toBe("DRAFT");
    expect(campaign?.bodyHtml).toContain("<p>Hi</p>");
    expect(campaign?.bodyHtml).not.toContain("script");
    expect(campaign?.bodyHtml).not.toContain("javascript:");

    const event = await db.event.findFirst({ where: { storeId: storeId(), action: "campaign_created" }, orderBy: { createdAt: "desc" } });
    expect(event?.subjectType).toBe("STORE");
    expect(event?.message).toContain("Sanitized");
  });

  it("refuses a segment, a product or a collection belonging to another store", async () => {
    const theirSegment = await db.customerSegment.create({ data: { storeId: other.store.id, name: `Theirs ${seq++}`, query: "number_of_orders >= 1" }, select: { id: true } });
    await expect(createCampaign(storeId(), draft({ audience: "SEGMENT", segmentId: theirSegment.id }), null)).rejects.toThrow(/no longer here/i);

    const theirProduct = await db.product.create({ data: { storeId: other.store.id, title: "Theirs", handle: `theirs-${seq++}` }, select: { id: true } });
    await expect(createCampaign(storeId(), draft({ block: "PRODUCT", productId: theirProduct.id }), null)).rejects.toThrow(/no longer here/i);

    const theirCollection = await db.collection.create({ data: { storeId: other.store.id, title: "Theirs", handle: `theirs-c-${seq++}` }, select: { id: true } });
    await expect(createCampaign(storeId(), draft({ block: "COLLECTION", collectionId: theirCollection.id }), null)).rejects.toThrow(/no longer here/i);
  });

  it("refuses to read or change a campaign id belonging to another store", async () => {
    const { id } = await createCampaign(other.store.id, draft({ title: "Theirs" }), null);
    expect(await getCampaign(storeId(), id)).toBeNull();
    await expect(updateCampaign(storeId(), id, draft(), null)).rejects.toThrow(UserError);
    await expect(deleteCampaign(store(), id, null)).rejects.toThrow(UserError);
    await expect(cancelCampaign(storeId(), id, null)).rejects.toThrow(UserError);
    await expect(duplicateCampaign(storeId(), id, null)).rejects.toThrow(UserError);
    // and the other store still has it
    expect(await getCampaign(other.store.id, id)).not.toBeNull();
  });

  it("refuses to send a campaign nobody would receive", async () => {
    const empty = await createTestStore("No subscribers");
    try {
      const { id } = await createCampaign(empty.store.id, draft(), null);
      await expect(sendCampaignNow({ id: empty.store.id, currencyCode: "USD", ianaTimezone: "UTC" }, id, null)).rejects.toThrow(/subscribed/i);
    } finally {
      await empty.cleanup();
    }
  });

  it("refuses to send a campaign with an empty body", async () => {
    await makeCustomer();
    const { id } = await createCampaign(storeId(), draft({ bodyHtml: "" }), null);
    await expect(sendCampaignNow(store(), id, null)).rejects.toThrow(/body/i);
  });
});

// ───────────── sending ─────────────

describe("sending", () => {
  it("walks the audience in batches, mails each subscriber once, and finishes SENT", async () => {
    const mine = await createTestStore("One send");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      const subscribed = [];
      for (let i = 0; i < 25; i++) subscribed.push(await makeCustomer({ storeId: mine.store.id }));
      const skipped = await makeCustomer({ storeId: mine.store.id, state: "UNSUBSCRIBED" });

      const { id } = await createCampaign(mine.store.id, draft({ title: "Batched", subject: "Hello {{customer_first_name}}" }), null);
      const since = Date.now() - 1;
      const readiness = await sendCampaignNow(context, id, null);
      expect(readiness.audienceSize).toBe(25);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SENDING");

      const job = jobFor(mine.store.id, id);
      // first run: the whole audience is materialized, one batch of 20 goes out
      await runCampaignBatch(job);
      let campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENDING");
      expect(campaign?.audienceSize).toBe(25);
      expect(campaign?.sentCount).toBe(20);
      // and the run re-armed itself rather than stopping with work left
      const armed = await db.job.findUnique({ where: { uniqueKey: campaignJobKey(id) }, select: { status: true, attempts: true } });
      expect(armed?.status).toBe("PENDING");
      expect(armed?.attempts).toBe(0);

      await runCampaignBatch(job);
      campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENT");
      expect(campaign?.sentCount).toBe(25);
      expect(campaign?.finishedAt).not.toBeNull();

      const rows = await db.campaignDelivery.findMany({ where: { campaignId: id }, select: { customerId: true, status: true } });
      expect(rows).toHaveLength(25);
      expect(new Set(rows.map((r) => r.customerId)).size).toBe(25);
      expect(rows.every((r) => r.status === "SENT")).toBe(true);
      expect(rows.some((r) => r.customerId === skipped.id)).toBe(false);

      const mail = mailSince(since).filter((m) => m.subject === "Hello Ada");
      const recipients = new Set(mail.flatMap((m) => m.to));
      for (const c of subscribed) expect(recipients.has(c.email!)).toBe(true);
      expect(recipients.has(skipped.email!)).toBe(false);
      // every one carries a way out, in the footer and in the header a mail client reads
      expect(mail[0].headers?.["List-Unsubscribe"]).toMatch(/^<https?:\/\/.+\/unsubscribe\/v1~.+>$/);
      expect(mail[0].html).toContain("/unsubscribe/v1~");
      // the job wrote the closing event itself, so it is attributed to the app and not to a person
      const done = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_sent" } });
      expect(done?.attributeToApp).toBe(true);
      expect(done?.appTitle).toBe("Campaigns");
      // and that is what the activity log shows: the sender names itself, where a row with no user
      // id used to arrive there as nobody at all
      const logged = await listActivity(mine.store.id, { page: 1 });
      expect(logged.rows.find((r) => r.action === "campaign_sent")?.actor).toEqual({ kind: "app", title: "Campaigns" });
    } finally {
      await mine.cleanup();
    }
  });

  it("mails nobody twice when a half-finished batch is replayed", async () => {
    const mine = await createTestStore("Mid-send replay");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Half sent", subject: "Half sent" }), null);
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);

      // one batch: twenty gone, five still queued, the campaign still SENDING — the state a job
      // whose response was lost (or whose run was declared stale) comes back to
      await runCampaignBatch(job);
      const first = await db.campaignDelivery.findMany({ where: { campaignId: id, status: "SENT" }, select: { recipient: true } });
      expect(first).toHaveLength(20);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SENDING");

      const since = Date.now() - 1;
      await runCampaignBatch(job);

      // the five that were waiting got theirs, and not one of the twenty got a second copy
      const mail = mailSince(since).filter((m) => m.subject === "Half sent");
      expect(mail).toHaveLength(5);
      const again = new Set(mail.flatMap((m) => m.to));
      for (const row of first) expect(again.has(row.recipient)).toBe(false);
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENT");
      expect(campaign?.sentCount).toBe(25);
    } finally {
      await mine.cleanup();
    }
  });

  it("mails nobody twice when two runs of one batch overlap", async () => {
    const mine = await createTestStore("Concurrent runs");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 10; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Twice", subject: "Twice over" }), null);
      await sendCampaignNow(context, id, null);

      // two workers on one CAMPAIGN_SEND row. recoverStale() hands a job that is merely slow back to
      // the queue after ten minutes without knowing the first worker is still inside its send loop,
      // so this is the shape of a real drain, not a contrived one
      const since = Date.now() - 1;
      const job = jobFor(mine.store.id, id);
      const runs = await Promise.allSettled([runCampaignBatch(job), runCampaignBatch(job)]);
      expect(runs.every((r) => r.status === "fulfilled")).toBe(true);

      const mail = mailSince(since).filter((m) => m.subject === "Twice over");
      const recipients = mail.flatMap((m) => m.to);
      // ten customers, ten emails: every address appears exactly once on disk, not just once in the log
      expect(recipients).toHaveLength(10);
      expect(new Set(recipients).size).toBe(10);
      const rows = await db.campaignDelivery.findMany({ where: { campaignId: id }, select: { status: true } });
      expect(rows).toHaveLength(10);
      expect(rows.every((r) => r.status === "SENT")).toBe(true);
      expect((await getCampaign(mine.store.id, id))?.sentCount).toBe(10);
    } finally {
      await mine.cleanup();
    }
  });

  it("mails nobody twice when a finished batch is replayed", async () => {
    const mine = await createTestStore("Replay");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Replayed", subject: "Replayed" }), null);
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);
      await runCampaignBatch(job);
      expect((await getCampaign(mine.store.id, id))?.sentCount).toBe(2);

      const since = Date.now() - 1;
      // the handler running again on a finished campaign: nothing materialized, nothing sent
      await runCampaignBatch(job);
      await runCampaignBatch(job);
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(2);
      expect((await getCampaign(mine.store.id, id))?.sentCount).toBe(2);
      expect(mailSince(since).filter((m) => m.subject === "Replayed")).toHaveLength(0);
    } finally {
      await mine.cleanup();
    }
  });

  it("skips a customer who unsubscribed between being queued and being mailed", async () => {
    const mine = await createTestStore("Late unsubscribe");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Late", subject: "Late" }), null);
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);
      await runCampaignBatch(job);

      // one of the five still queued changes their mind before the next batch reaches them
      const waiting = await db.campaignDelivery.findFirstOrThrow({ where: { campaignId: id, status: "PENDING" }, select: { customerId: true, recipient: true } });
      await db.customer.update({ where: { id: waiting.customerId! }, data: { emailMarketingState: "UNSUBSCRIBED" } });

      const since = Date.now() - 1;
      await runCampaignBatch(job);
      const row = await db.campaignDelivery.findFirstOrThrow({ where: { campaignId: id, customerId: waiting.customerId } });
      expect(row.status).toBe("SKIPPED");
      expect(row.error).toMatch(/unsubscribed/i);
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENT");
      expect(campaign?.sentCount).toBe(24);
      expect(campaign?.skippedCount).toBe(1);
      expect(mailSince(since).some((m) => m.to.includes(waiting.recipient))).toBe(false);
    } finally {
      await mine.cleanup();
    }
  });

  it("stops at the next email when the campaign is cancelled mid-send", async () => {
    const mine = await createTestStore("Cancelled");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Stopped", subject: "Stopped" }), null);
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);
      await runCampaignBatch(job);
      expect((await getCampaign(mine.store.id, id))?.sentCount).toBe(20);

      const stopped = await cancelCampaign(mine.store.id, id, null);
      expect(stopped.cancelled).toBe(5);

      const since = Date.now() - 1;
      await runCampaignBatch(job);
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("CANCELLED");
      expect(campaign?.sentCount).toBe(20);
      expect(await db.campaignDelivery.count({ where: { campaignId: id, status: "CANCELLED" } })).toBe(5);
      expect(mailSince(since).filter((m) => m.subject === "Stopped")).toHaveLength(0);
      // cancelling is not a second send: the campaign cannot be started again
      await expect(sendCampaignNow(context, id, null)).rejects.toThrow(UserError);
    } finally {
      await mine.cleanup();
    }
  });

  it("refuses to delete a campaign that is sending, and allows it once cancelled", async () => {
    const mine = await createTestStore("Delete");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Deletable", subject: "Deletable" }), null);
      await sendCampaignNow(context, id, null);
      await expect(deleteCampaign(context, id, null)).rejects.toThrow(/can't be deleted/i);
      await cancelCampaign(mine.store.id, id, null);
      await deleteCampaign(context, id, null);
      expect(await getCampaign(mine.store.id, id)).toBeNull();
      // and a job left under its key finds nothing to do rather than burning eight attempts
      await expect(runCampaignBatch(jobFor(mine.store.id, id))).resolves.toBeUndefined();
    } finally {
      await mine.cleanup();
    }
  });

  it("ends a campaign terminally when its segment disappears mid-send instead of retrying forever", async () => {
    const mine = await createTestStore("Broken segment");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id, tags: ["vip"] });
      const segment = await db.customerSegment.create({ data: { storeId: mine.store.id, name: "VIPs", query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Segmented", subject: "Segmented", audience: "SEGMENT", segmentId: segment.id }), null);
      await sendCampaignNow(context, id, null);
      await db.customerSegment.delete({ where: { id: segment.id } });
      // the FK is ON DELETE SET NULL, so the campaign survives with no segment at all
      expect((await getCampaign(mine.store.id, id))?.segmentId).toBeNull();

      await runCampaignBatch(jobFor(mine.store.id, id));
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("CANCELLED");
      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_send_failed" } });
      expect(event?.attributeToApp).toBe(true);
      expect(event?.message).toMatch(/deleted/i);
    } finally {
      await mine.cleanup();
    }
  });

  it("ends the campaign when a batch burns the job's last attempt, instead of leaving it SENDING", async () => {
    const mine = await createTestStore("Last attempt");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Doomed", subject: "Doomed" }), null);
      await sendCampaignNow(context, id, null);

      // not a UserError and not a bad address: the infrastructure failing, on the eighth try. This is
      // the only reason the handler takes the whole job row rather than its payload.
      const boom = vi.spyOn(db.campaignDelivery, "createMany").mockRejectedValueOnce(new Error("connection reset"));
      try {
        await expect(runCampaignBatch(jobFor(mine.store.id, id, { attempts: 8, maxAttempts: 8 }))).rejects.toThrow(/connection reset/);
      } finally {
        boom.mockRestore();
      }

      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("CANCELLED");
      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_send_failed" } });
      expect(event?.attributeToApp).toBe(true);
      expect(event?.message).toMatch(/connection reset/);
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── resuming ─────────────

/**
 * The failure this whole area exists to prevent: a campaign that stopped halfway, replaced by a
 * copy. A copy is a new campaignId, so the `@@unique([campaignId, customerId])` on the delivery log
 * protects nobody and everyone already reached gets a second copy. Resuming is the same campaign,
 * the same log, and only the recipients it never got to.
 */
describe("resuming a stopped campaign", () => {
  it("mails only the customers it never reached, and keeps the log of the ones it did", async () => {
    const mine = await createTestStore("Resumed");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Resumed", subject: "Resumed" }), null);
      const since = Date.now() - 1;
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);

      // twenty gone, five still queued, and then the merchant stops it
      await runCampaignBatch(job);
      const mailedFirst = await db.campaignDelivery.findMany({ where: { campaignId: id, status: "SENT" }, select: { recipient: true } });
      expect(mailedFirst).toHaveLength(20);
      expect((await cancelCampaign(mine.store.id, id, null)).cancelled).toBe(5);

      // the log of who was mailed cascades on the campaign, so it cannot be deleted out from under
      // the resume: this is the delete that used to be allowed
      await expect(deleteCampaign(context, id, null)).rejects.toThrow(/can't be deleted/i);

      expect((await resumeCampaign(context, id, null)).requeued).toBe(5);
      const resumed = await getCampaign(mine.store.id, id);
      expect(resumed?.status).toBe("SENDING");
      expect(resumed?.cancelledAt).toBeNull();
      expect(resumed?.finishedAt).toBeNull();
      // not a fresh send: the cursor, the total and the counts of what already went out all survived
      expect(resumed?.audienceSize).toBe(25);
      expect(resumed?.sentCount).toBe(20);
      expect(resumed?.sendCursor).not.toBeNull();
      expect(await db.campaignDelivery.count({ where: { campaignId: id, status: "SENT" } })).toBe(20);
      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_send_resumed" } });
      expect(event?.message).toContain("Resumed");

      await runCampaignBatch(job);
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENT");
      expect(campaign?.sentCount).toBe(25);

      // one row per customer, all of them SENT
      const rows = await db.campaignDelivery.findMany({ where: { campaignId: id }, select: { customerId: true, status: true } });
      expect(rows).toHaveLength(25);
      expect(new Set(rows.map((r) => r.customerId)).size).toBe(25);
      expect(rows.every((r) => r.status === "SENT")).toBe(true);

      // and on disk, which is where a second copy would actually show up
      const recipients = mailSince(since)
        .filter((m) => m.subject === "Resumed")
        .flatMap((m) => m.to);
      expect(recipients).toHaveLength(25);
      expect(new Set(recipients).size).toBe(25);

      // a campaign that finished is not a campaign to resume, and still cannot be deleted — with the
      // refusal a SENT campaign deserves, not the one that sends the merchant to the Resume button
      await expect(resumeCampaign(context, id, null)).rejects.toThrow(UserError);
      await expect(deleteCampaign(context, id, null)).rejects.toThrow(/sending or has been sent/i);
    } finally {
      await mine.cleanup();
    }
  });

  it("arms one job however many times it is resumed, and the batch it arms mails each customer once", async () => {
    const mine = await createTestStore("Resumed twice");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Raced", subject: "Raced" }), null);
      await sendCampaignNow(context, id, null);
      const job = jobFor(mine.store.id, id);
      await runCampaignBatch(job);
      await cancelCampaign(mine.store.id, id, null);

      // two merchants (or two clicks) on the Resume button: the claim is CANCELLED → SENDING, so one
      // of them moves the row and the other finds nothing to move
      const both = await Promise.allSettled([resumeCampaign(context, id, null), resumeCampaign(context, id, null)]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const refused = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(refused.reason).toBeInstanceOf(UserError);
      // and a third, while it is sending again, is refused for the same reason
      await expect(resumeCampaign(context, id, null)).rejects.toThrow(UserError);
      expect(await db.campaignDelivery.count({ where: { campaignId: id, status: "PENDING" } })).toBe(5);

      // the resumed queue drained by two workers at once, the shape recoverStale() produces
      const since = Date.now() - 1;
      const runs = await Promise.allSettled([runCampaignBatch(job), runCampaignBatch(job)]);
      expect(runs.every((r) => r.status === "fulfilled")).toBe(true);
      const recipients = mailSince(since)
        .filter((m) => m.subject === "Raced")
        .flatMap((m) => m.to);
      expect(recipients).toHaveLength(5);
      expect(new Set(recipients).size).toBe(5);
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENT");
      expect(campaign?.sentCount).toBe(25);
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(25);
    } finally {
      await mine.cleanup();
    }
  });

  it("refuses to resume a campaign whose segment has been deleted, instead of resuming into nothing", async () => {
    const mine = await createTestStore("Resume broken segment");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id, tags: ["vip"] });
      const segment = await db.customerSegment.create({ data: { storeId: mine.store.id, name: "VIPs", query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Segmented", subject: "Segmented", audience: "SEGMENT", segmentId: segment.id }), null);
      await sendCampaignNow(context, id, null);
      await db.customerSegment.delete({ where: { id: segment.id } });

      // the batch abandons it, which is the other road into CANCELLED
      await runCampaignBatch(jobFor(mine.store.id, id));
      expect((await getCampaign(mine.store.id, id))?.status).toBe("CANCELLED");

      // the commonest reason a campaign was abandoned is still true when the merchant hits Resume
      await expect(resumeCampaign(context, id, null)).rejects.toThrow(/deleted/i);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("CANCELLED");
      expect(await db.event.count({ where: { storeId: mine.store.id, action: "campaign_send_resumed" } })).toBe(0);
    } finally {
      await mine.cleanup();
    }
  });

  it("refuses to resume a schedule that was cancelled before it mailed anybody, and lets it be deleted", async () => {
    const mine = await createTestStore("Cancelled schedule");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 3; i++) await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Never sent", subject: "Never sent" }), null);
      await scheduleCampaign(context, id, new Date(Date.now() + 3_600_000), null);
      await cancelCampaign(mine.store.id, id, null);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("CANCELLED");
      // the log is empty: this campaign never started walking its audience
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(0);

      // "Resume" here would not carry on from anywhere — it would mail the whole list
      const since = Date.now() - 1;
      await expect(resumeCampaign(context, id, null)).rejects.toThrow(/nothing to carry on from/i);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("CANCELLED");
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(0);
      expect(mailSince(since).filter((m) => m.subject === "Never sent")).toHaveLength(0);
      expect(await campaignResumeBlocker(context, (await getCampaign(mine.store.id, id))!, 0)).toMatch(/nothing to carry on from/i);

      // and with nothing to resume it is an ordinary deletable campaign
      await deleteCampaign(context, id, null);
      expect(await getCampaign(mine.store.id, id)).toBeNull();
    } finally {
      await mine.cleanup();
    }
  });

  it("lets a half-sent campaign that can never be resumed be deleted, instead of leaving the merchant stuck with it", async () => {
    const mine = await createTestStore("Unresumable");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 25; i++) await makeCustomer({ storeId: mine.store.id, tags: ["vip"] });
      const segment = await db.customerSegment.create({ data: { storeId: mine.store.id, name: "VIPs", query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Stuck", subject: "Stuck", audience: "SEGMENT", segmentId: segment.id }), null);
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));
      expect((await cancelCampaign(mine.store.id, id, null)).cancelled).toBe(5);
      expect(await db.campaignDelivery.count({ where: { campaignId: id, status: "SENT" } })).toBe(20);

      // the audience it was sent to is gone, and a CANCELLED campaign cannot be edited to another
      await db.customerSegment.delete({ where: { id: segment.id } });
      await expect(resumeCampaign(context, id, null)).rejects.toThrow(/deleted/i);
      await expect(updateCampaign(mine.store.id, id, draft({ title: "Stuck", subject: "Stuck" }), null)).rejects.toThrow(/can't be edited/i);
      expect(await campaignResumeBlocker(context, (await getCampaign(mine.store.id, id))!, 25)).toMatch(/deleted/i);

      // before this, the delete was refused too — and its refusal told the merchant to resume it
      await deleteCampaign(context, id, null);
      expect(await getCampaign(mine.store.id, id)).toBeNull();
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(0);
      await db.job.deleteMany({ where: { uniqueKey: campaignJobKey(id) } });
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── duplicating ─────────────

describe("duplicating a campaign", () => {
  it("copies what was written and nothing about the send", async () => {
    const mine = await createTestStore("Duplicated");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      for (let i = 0; i < 3; i++) await makeCustomer({ storeId: mine.store.id, tags: ["vip"] });
      const segment = await db.customerSegment.create({ data: { storeId: mine.store.id, name: "VIPs", query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Harbour Mug", handle: "harbour-mug" }), null);
      const subject = `Monthly news ${seq++}`;
      const { id } = await createCampaign(
        mine.store.id,
        draft({
          title: "Monthly news",
          subject,
          preheader: "The mug has landed",
          bodyHtml: "<p>Something new is here.</p>",
          audience: "SEGMENT",
          segmentId: segment.id,
          block: "PRODUCT",
          productId: product.id,
        }),
        null,
      );

      // sent to completion: everything below is about what a copy does *not* carry
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));
      const source = (await getCampaign(mine.store.id, id))!;
      expect(source.status).toBe("SENT");
      expect(source.sentCount).toBe(3);
      const sourceLog = await db.campaignDelivery.count({ where: { campaignId: id } });
      expect(sourceLog).toBe(3);

      const since = Date.now() - 1;
      const { id: copyId } = await duplicateCampaign(mine.store.id, id, null);
      expect(copyId).not.toBe(id);
      const copy = (await getCampaign(mine.store.id, copyId))!;

      // what the merchant wrote, word for word
      expect(copy.title).toBe("Copy of Monthly news");
      expect(copy.subject).toBe(source.subject);
      expect(copy.preheader).toBe(source.preheader);
      expect(copy.bodyHtml).toBe(source.bodyHtml);
      expect(copy.audience).toBe("SEGMENT");
      expect(copy.segmentId).toBe(segment.id);
      expect(copy.block).toBe("PRODUCT");
      expect(copy.productId).toBe(product.id);
      expect(copy.collectionId).toBeNull();

      // and nothing about the send it came from
      expect(copy.status).toBe("DRAFT");
      expect(copy.sentCount).toBe(0);
      expect(copy.failedCount).toBe(0);
      expect(copy.skippedCount).toBe(0);
      expect(copy.scheduledAt).toBeNull();
      expect(copy.startedAt).toBeNull();
      expect(copy.finishedAt).toBeNull();
      expect(copy.cancelledAt).toBeNull();
      expect(copy.sendCursor).toBeNull();
      expect(copy.audienceSize).toBeNull();
      // the delivery log is the record of one send, and this draft has sent nothing
      expect(await db.campaignDelivery.count({ where: { campaignId: copyId } })).toBe(0);
      expect(await db.job.count({ where: { uniqueKey: campaignJobKey(copyId) } })).toBe(0);

      // the campaign it was copied from is exactly where it was
      const after = (await getCampaign(mine.store.id, id))!;
      expect(after.status).toBe("SENT");
      expect(after.sentCount).toBe(3);
      expect(after.finishedAt).not.toBeNull();
      expect(await db.campaignDelivery.count({ where: { campaignId: id } })).toBe(sourceLog);
      // and copying is not sending: nobody was mailed again
      expect(mailSince(since).filter((m) => m.subject === subject)).toHaveLength(0);

      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_duplicated" } });
      expect(event?.subjectType).toBe("STORE");
      expect(event?.message).toContain("Monthly news");
    } finally {
      await mine.cleanup();
    }
  });

  it("keeps the copy's name within the length the editor accepts", async () => {
    const longest = "N".repeat(CAMPAIGN_TITLE_MAX);
    const { id } = await createCampaign(storeId(), draft({ title: longest }), null);
    const { id: copyId } = await duplicateCampaign(storeId(), id, null);
    const copy = (await getCampaign(storeId(), copyId))!;
    expect(copy.title.length).toBe(CAMPAIGN_TITLE_MAX);
    expect(copy.title.startsWith("Copy of N")).toBe(true);
    // and the copy is a campaign the editor would accept back, which is the point of the clamp
    expect(campaignDraftSchema.safeParse({ ...draft(), title: copy.title }).success).toBe(true);
  });

  it("does not cut a long title through the middle of an emoji", async () => {
    // "🎉" is two UTF-16 code units, and the clamp lands exactly between them if it counts units:
    // the copy's name would end in a lone surrogate, which the schema's own `.max()` accepts (it
    // counts units too) and which the driver hands Postgres as U+FFFD — a campaign named "…AAA�".
    const title = "A".repeat(CAMPAIGN_TITLE_MAX - "Copy of ".length - 1) + "🎉";
    const { id } = await createCampaign(storeId(), draft({ title }), null);
    const { id: copyId } = await duplicateCampaign(storeId(), id, null);
    const stored = (await getCampaign(storeId(), copyId))!.title;
    expect(stored).not.toContain("�");
    expect([...stored].every((ch) => ch.codePointAt(0)! < 0xd800 || ch.codePointAt(0)! > 0xdfff)).toBe(true);
    expect(stored.length).toBeLessThanOrEqual(CAMPAIGN_TITLE_MAX);
    // what it lost is the tail, and what it kept is the part that says what the row is
    expect(stored.startsWith("Copy of A")).toBe(true);
    expect(campaignDraftSchema.safeParse({ ...draft(), title: stored }).success).toBe(true);
  });

  it("refuses a campaign whose segment has been deleted, with the field error a new campaign gets", async () => {
    const mine = await createTestStore("Duplicate broken segment");
    try {
      const segment = await db.customerSegment.create({ data: { storeId: mine.store.id, name: "VIPs", query: "customer_tags CONTAINS 'vip'" }, select: { id: true } });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Segmented", audience: "SEGMENT", segmentId: segment.id }), null);
      // SetNull, so the row keeps SEGMENT and loses the segment: unsendable, and not worth copying
      await db.customerSegment.delete({ where: { id: segment.id } });
      const source = (await getCampaign(mine.store.id, id))!;
      expect(source.audience).toBe("SEGMENT");
      expect(source.segmentId).toBeNull();

      const refusal = await duplicateCampaign(mine.store.id, id, null).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(CampaignFieldError);
      const fieldError = refusal as CampaignFieldError;
      // the field carries the create path's own words, for any caller that has that field on screen
      const fromCreate = campaignDraftSchema.safeParse({ ...draft(), audience: "SEGMENT", segmentId: null });
      const issue = fromCreate.success ? null : fromCreate.error.issues.find((i) => i.path[0] === "segmentId");
      expect(issue?.message).toBeTruthy();
      expect(fieldError.fieldErrors.segmentId).toEqual([issue!.message]);
      // but the message — which is the whole of what the Duplicate toast shows — is not an
      // instruction about a field on a screen that has no fields: it names what decayed
      expect(fieldError.message).not.toBe(issue!.message);
      expect(fieldError.message).toMatch(/segment/i);
      expect(fieldError.message).toMatch(/deleted/i);
      expect(fieldError.message).toMatch(/Write a new campaign instead\./);

      // and nothing was written on the way to the refusal
      expect(await db.campaign.count({ where: { storeId: mine.store.id } })).toBe(1);
      expect(await db.event.count({ where: { storeId: mine.store.id, action: "campaign_duplicated" } })).toBe(0);
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── scheduling ─────────────

describe("scheduling", () => {
  it("compares scheduledAt in a session that is not on UTC, which is the point of the test", async () => {
    // the same guard tests/integration/jobs.test.ts puts on Job.runAt: scheduledAt is naive UTC, and
    // the comparison below happens in JS against new Date() rather than in SQL against a bare now(),
    // which Postgres would read through this session's zone
    const [{ zone }] = await db.$queryRaw<{ zone: string }[]>`select current_setting('TimeZone') as zone`;
    expect(zone).not.toBe("UTC");
  });

  it("does nothing before its time and claims it once due", async () => {
    const mine = await createTestStore("Scheduled");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Later", subject: "Later" }), null);
      const at = new Date(Date.now() + 3_600_000);
      await scheduleCampaign(context, id, at, null);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SCHEDULED");

      const since = Date.now() - 1;
      await scanDueCampaigns();
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SCHEDULED");
      expect(await db.job.findUnique({ where: { uniqueKey: campaignJobKey(id) } })).toBeNull();
      expect(mailSince(since).filter((m) => m.subject === "Later")).toHaveLength(0);

      // its time comes
      await db.campaign.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });
      await scanDueCampaigns();
      const campaign = await getCampaign(mine.store.id, id);
      expect(campaign?.status).toBe("SENDING");
      expect(await db.job.findUnique({ where: { uniqueKey: campaignJobKey(id) }, select: { status: true } })).toMatchObject({ status: "PENDING" });
      // and a second scan does not claim it again
      expect(await scanDueCampaigns()).toBe(0);

      await runCampaignBatch(jobFor(mine.store.id, id));
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SENT");
      expect(mailSince(since).filter((m) => m.subject === "Later")).toHaveLength(1);
    } finally {
      await mine.cleanup();
    }
  });

  it("refuses to send a scheduled campaign that was edited into something unsendable", async () => {
    const mine = await createTestStore("Edited after scheduling");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Emptied", subject: "Emptied" }), null);
      await scheduleCampaign(context, id, new Date(Date.now() + 3_600_000), null);

      // a SCHEDULED campaign is still editable — that is the point of scheduling one — so the check
      // that passed at scheduling time says nothing about what it holds when its moment comes
      await updateCampaign(mine.store.id, id, draft({ title: "Emptied", subject: "Emptied", bodyHtml: "" }), null);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SCHEDULED");
      await db.campaign.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });

      const since = Date.now() - 1;
      await scanDueCampaigns();
      const campaign = await getCampaign(mine.store.id, id);
      // nothing blank went out, and the campaign says why on the log rather than vanishing quietly
      expect(campaign?.status).toBe("CANCELLED");
      expect(mailSince(since).filter((m) => m.subject === "Emptied")).toHaveLength(0);
      expect(await db.job.findUnique({ where: { uniqueKey: campaignJobKey(id) } })).toBeNull();
      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_send_failed" } });
      expect(event?.message).toMatch(/body/i);
      expect(event?.attributeToApp).toBe(true);
    } finally {
      await mine.cleanup();
    }
  });

  it("takes a campaign off the schedule without ending it, so it can be scheduled again", async () => {
    const mine = await createTestStore("Unscheduled draft");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Moved", subject: "Moved" }), null);
      await scheduleCampaign(context, id, new Date(Date.now() + 3_600_000), null);

      await unscheduleCampaign(mine.store.id, id, null);
      const back = await getCampaign(mine.store.id, id);
      expect(back?.status).toBe("DRAFT");
      expect(back?.scheduledAt).toBeNull();
      const event = await db.event.findFirst({ where: { storeId: mine.store.id, action: "campaign_unscheduled" } });
      expect(event?.message).toContain("Moved");

      // the whole point: a merchant who wanted a different date still has their campaign
      await scheduleCampaign(context, id, new Date(Date.now() + 7_200_000), null);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("SCHEDULED");
      // and it is not the way to stop a send that has started
      await sendCampaignNow(context, id, null);
      await expect(unscheduleCampaign(mine.store.id, id, null)).rejects.toThrow(/unscheduled/i);
      await cancelCampaign(mine.store.id, id, null);
    } finally {
      await mine.cleanup();
    }
  });

  it("lets a scheduled campaign be cancelled before it fires", async () => {
    const mine = await createTestStore("Unscheduled");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, draft({ title: "Never", subject: "Never" }), null);
      await scheduleCampaign(context, id, new Date(Date.now() + 3_600_000), null);
      await cancelCampaign(mine.store.id, id, null);
      await db.campaign.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });
      expect(await scanDueCampaigns()).toBe(0);
      expect((await getCampaign(mine.store.id, id))?.status).toBe("CANCELLED");
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── unsubscribe ─────────────

describe("the unsubscribe link", () => {
  it("flips consent, writes the customer's timeline entry and can be walked back", async () => {
    const customer = await makeCustomer();
    const { id: campaignId } = await createCampaign(storeId(), draft({ title: "Consent" }), null);
    const claim = { storeId: storeId(), customerId: customer.id, campaignId };
    // the token is what the footer carries; nothing else identifies the customer
    expect(signUnsubscribeToken(claim)).toContain("v1~");

    expect(await applyUnsubscribe(storeId(), claim)).toEqual({ changed: true });
    expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).emailMarketingState).toBe("UNSUBSCRIBED");

    const event = await db.event.findFirst({ where: { storeId: storeId(), subjectType: "CUSTOMER", subjectId: customer.id }, orderBy: { createdAt: "desc" } });
    expect(event?.action).toBe("email_marketing_consent");
    expect(event?.message).toContain("Unsubscribed");
    expect(event?.message).toContain("Consent");

    // and they leave the audience of the next campaign at once
    const where = await audienceWhere(store(), { audience: "ALL_SUBSCRIBED", segmentId: null });
    expect((await db.customer.findMany({ where, select: { id: true } })).map((c) => c.id)).not.toContain(customer.id);

    expect(await applyResubscribe(storeId(), claim)).toEqual({ changed: true });
    const back = await db.customer.findUniqueOrThrow({ where: { id: customer.id } });
    expect(back.emailMarketingState).toBe("SUBSCRIBED");
    expect(back.emailMarketingOptInLevel).toBe("SINGLE_OPT_IN");
  });

  it("is nobody at all when the token names another store's customer or campaign", async () => {
    const theirs = await makeCustomer({ storeId: other.store.id });
    const mine = await makeCustomer();
    const { id: campaignId } = await createCampaign(storeId(), draft(), null);
    // this is the branch the page turns into a 404: the host resolved to one store, the token names
    // a customer of another, and the two never meet
    expect(await unsubscribeTarget(storeId(), { storeId: storeId(), customerId: theirs.id, campaignId })).toBeNull();
    expect(await unsubscribeTarget(other.store.id, { storeId: other.store.id, customerId: mine.id, campaignId })).toBeNull();
    // the customer's own store still resolves them, campaign and all
    const target = await unsubscribeTarget(storeId(), { storeId: storeId(), customerId: mine.id, campaignId });
    expect(target).toMatchObject({ customerId: mine.id, subscribed: true });
  });

  it("refuses a token naming a customer of another store", async () => {
    const theirs = await makeCustomer({ storeId: other.store.id });
    const { id: campaignId } = await createCampaign(storeId(), draft(), null);
    await expect(applyUnsubscribe(storeId(), { storeId: storeId(), customerId: theirs.id, campaignId })).rejects.toThrow(/no longer valid/i);
    expect((await db.customer.findUniqueOrThrow({ where: { id: theirs.id } })).emailMarketingState).toBe("SUBSCRIBED");
  });
});

// ───────────── the featured block ─────────────

describe("the featured product or collection", () => {
  it("builds the product card a job can read, with its price in minor units and its storefront link", async () => {
    const mine = await createTestStore("Blocks");
    try {
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Harbour Mug", handle: "harbour-mug" }), null);
      const { id } = await createCampaign(mine.store.id, draft({ title: "Featured", block: "PRODUCT", productId: product.id }), null);
      const campaign = await getCampaign(mine.store.id, id);
      const block = await campaignBlockView(await campaignStore(mine.store.id), campaign!);
      // raw, not formatted: the block is read once per batch and the money on it is applied per
      // recipient, so the string a reader sees is made later, in buildCampaignEmail
      expect(block).toMatchObject({ kind: "PRODUCT", product: { title: "Harbour Mug", price: 1800 } });
      expect(block && "product" in block && block.product.url).toContain("/products/harbour-mug");

      // an unpublished product leaves a body with no block rather than a broken one
      await db.product.update({ where: { id: product.id }, data: { status: "DRAFT" } });
      expect(await campaignBlockView(await campaignStore(mine.store.id), campaign!)).toBeNull();
    } finally {
      await mine.cleanup();
    }
  });

  it("builds a collection block from the published products in it", async () => {
    const mine = await createTestStore("Collection block");
    try {
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Camp Mug", handle: "camp-mug" }), null);
      const collection = await db.collection.create({ data: { storeId: mine.store.id, title: "Spring picks", handle: "spring", publishedAt: new Date() }, select: { id: true } });
      await db.collectionProduct.create({ data: { storeId: mine.store.id, collectionId: collection.id, productId: product.id } });

      const { id } = await createCampaign(mine.store.id, draft({ title: "Collected", block: "COLLECTION", collectionId: collection.id }), null);
      const campaign = await getCampaign(mine.store.id, id);
      const block = await campaignBlockView(await campaignStore(mine.store.id), campaign!);
      expect(block).toMatchObject({ kind: "COLLECTION", title: "Spring picks" });
      expect(block && "products" in block && block.products.map((p) => p.title)).toEqual(["Camp Mug"]);
      expect(block && "products" in block && block.products[0].price).toBe(1800);

      // and an unpublished collection is no block at all
      await db.collection.update({ where: { id: collection.id }, data: { publishedAt: null } });
      expect(await campaignBlockView(await campaignStore(mine.store.id), campaign!)).toBeNull();
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── the block's price, per recipient ─────────────

/**
 * One email, two prices.
 *
 * The block is still read once per batch — it is the same product for everybody — but the money on
 * it is now applied per recipient, from the country on their saved default address, through the
 * `pickMarket` + `marketPrice` pair the storefront the link lands on already uses. So the number in
 * the email and the number on the page agree for a subscriber who has told the store where they are.
 *
 * Two deliberate silences are asserted as much as the adjustment: a recipient with no saved address
 * has no country and keeps the base price, and so does a country no market claims. Only the price
 * adjustment travels — the email still prints the store's own currency either way.
 */
describe("pricing the featured block for each recipient", () => {
  /** An ACTIVE market that claims one country and prices it differently. */
  const makeMarket = (marketStoreId: string, countryCode: string, priceAdjustmentBps: number) =>
    db.market.create({
      data: {
        storeId: marketStoreId,
        name: `${countryCode} market`,
        handle: `m-${countryCode.toLowerCase()}-${seq++}`,
        status: "ACTIVE",
        priceAdjustmentBps,
        regions: { create: { storeId: marketStoreId, countryCode } },
      },
      select: { id: true },
    });

  /** The saved address the send path reads a recipient's country from. */
  async function giveDefaultAddress(addressStoreId: string, customerId: string, countryCode: string) {
    const address = await db.customerAddress.create({
      data: { storeId: addressStoreId, customerId, address1: "1 Market Row", city: "Somewhere", countryCode },
      select: { id: true },
    });
    await db.customer.update({ where: { id: customerId }, data: { defaultAddressId: address.id } });
  }

  const htmlFor = (mail: { to: string[]; html: string }[], email: string) => mail.find((m) => m.to.includes(email))?.html ?? "";

  it("charges a subscriber in a repricing market that market's price, and one with no address the base price", async () => {
    const mine = await createTestStore("Market pricing");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Harbour Mug", handle: "harbour-mug" }), null);
      await makeMarket(mine.store.id, "DE", 2000);

      const abroad = await makeCustomer({ storeId: mine.store.id });
      await giveDefaultAddress(mine.store.id, abroad.id, "DE");
      const unaddressed = await makeCustomer({ storeId: mine.store.id });

      const subject = `Market priced ${seq++}`;
      const { id } = await createCampaign(mine.store.id, draft({ title: "Priced", subject, block: "PRODUCT", productId: product.id }), null);
      const since = Date.now() - 1;
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));

      const mail = mailSince(since).filter((m) => m.subject === subject);
      expect(mail).toHaveLength(2);
      // $18.00 plus a fifth, in the store's own currency: the adjustment travels, the display currency does not
      expect(htmlFor(mail, abroad.email!)).toContain("$21.60");
      expect(htmlFor(mail, abroad.email!)).not.toContain("$18.00");
      // no saved address is no country, and no country is the base price
      expect(htmlFor(mail, unaddressed.email!)).toContain("$18.00");
      expect(htmlFor(mail, unaddressed.email!)).not.toContain("$21.60");
    } finally {
      await mine.cleanup();
    }
  });

  it("keeps the base price for a country no market claims, and reads the markets once for the whole batch", async () => {
    const mine = await createTestStore("Unclaimed country");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Harbour Mug", handle: "harbour-mug" }), null);
      await makeMarket(mine.store.id, "DE", 2000);

      const elsewhere = [];
      for (let i = 0; i < 3; i++) {
        const customer = await makeCustomer({ storeId: mine.store.id });
        await giveDefaultAddress(mine.store.id, customer.id, "FR");
        elsewhere.push(customer);
      }

      const subject = `Unclaimed country ${seq++}`;
      const { id } = await createCampaign(mine.store.id, draft({ title: "Unclaimed", subject, block: "PRODUCT", productId: product.id }), null);
      const since = Date.now() - 1;
      await sendCampaignNow(context, id, null);

      const marketReads = vi.spyOn(db.market, "findMany");
      const customerReads = vi.spyOn(db.customer, "findMany");
      try {
        await runCampaignBatch(jobFor(mine.store.id, id));
        // once for the batch, not once for each of the three recipients
        expect(marketReads).toHaveBeenCalledTimes(1);
        // and the same for the countries those recipients are priced in. Hanging `defaultAddress`
        // off the per-recipient customer read would look free and cost a second SELECT per email:
        // Prisma loads a relation as its own query, on the one loop that is deliberately one-by-one
        const addressReads = customerReads.mock.calls.filter(([args]) => Boolean((args as { select?: Record<string, unknown> } | undefined)?.select?.defaultAddress));
        expect(addressReads).toHaveLength(1);
      } finally {
        marketReads.mockRestore();
        customerReads.mockRestore();
      }

      const mail = mailSince(since).filter((m) => m.subject === subject);
      expect(mail).toHaveLength(3);
      for (const customer of elsewhere) {
        expect(htmlFor(mail, customer.email!)).toContain("$18.00");
        expect(htmlFor(mail, customer.email!)).not.toContain("$21.60");
      }
    } finally {
      await mine.cleanup();
    }
  });

  it("previews at the store's own prices, however many markets it has", async () => {
    const mine = await createTestStore("Previewed prices");
    try {
      const product = await saveProduct(mine.store.id, null, productInput({ title: "Harbour Mug", handle: "harbour-mug" }), null);
      await makeMarket(mine.store.id, "DE", 2000);

      const drafty = draft({ title: "Previewed", subject: "Previewed", block: "PRODUCT", productId: product.id });
      const { id } = await createCampaign(mine.store.id, drafty, null);
      // the sample recipient lives nowhere, so the merchant proofreads their own catalogue price
      const preview = await renderCampaignPreview(mine.store.id, { id, ...drafty } as CampaignContent);
      expect(preview.html).toContain("$18.00");
      expect(preview.html).not.toContain("$21.60");
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── previews and test sends ─────────────

describe("the preview and the test send", () => {
  const DANGEROUS = '<p>Real content here</p><script>alert(1)</script><iframe src="https://evil.example"></iframe>';

  it("shows and mails the body that would be stored, not the raw draft", async () => {
    const mine = await createTestStore("Preview parity");
    try {
      const drafty = draft({ title: "Previewed", subject: "Previewed", bodyHtml: DANGEROUS });
      const { id } = await createCampaign(mine.store.id, drafty, null);
      const stored = await getCampaign(mine.store.id, id);
      expect(stored?.bodyHtml).not.toContain("<script");

      // the editor previews an *unsaved* draft, so the sanitizing the write path does has to happen
      // here too or a merchant is looking at an email the campaign will never carry
      const preview = await renderCampaignPreview(mine.store.id, { id, ...drafty } as CampaignContent);
      expect(preview.html).toContain(stored!.bodyHtml);
      expect(preview.html).not.toContain("<script");
      expect(preview.html).not.toContain("<iframe");
      expect(preview.html).toContain("Real content here");

      // and the same for the test send, which is a real email leaving the system
      const since = Date.now() - 1;
      const to = nextEmail();
      await sendCampaignTest(mine.store.id, id, { id, ...drafty } as CampaignContent, to);
      const [mail] = mailSince(since).filter((m) => m.to.includes(to));
      expect(mail.html).toContain("Real content here");
      expect(mail.html).not.toContain("<script");
      expect(mail.html).not.toContain("<iframe");
    } finally {
      await mine.cleanup();
    }
  });

  it("allows three test sends a minute to one address and refuses the fourth", async () => {
    const mine = await createTestStore("Test budget");
    try {
      const content = draft({ title: "Tested", subject: "Tested" });
      const { id } = await createCampaign(mine.store.id, content, null);
      const to = nextEmail();
      for (let i = 0; i < 3; i++) await sendCampaignTest(mine.store.id, id, { id, ...content } as CampaignContent, to);
      await expect(sendCampaignTest(mine.store.id, id, { id, ...content } as CampaignContent, to)).rejects.toThrow(/test emails a minute/i);
      // the budget is per address, so a colleague is not locked out by it
      await expect(sendCampaignTest(mine.store.id, id, { id, ...content } as CampaignContent, nextEmail())).resolves.toBeTruthy();

      const rows = await db.campaignDelivery.findMany({ where: { campaignId: id }, select: { test: true, recipient: true } });
      expect(rows).toHaveLength(4);
      expect(rows.every((r) => r.test)).toBe(true);
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── the list ─────────────

describe("the campaign list", () => {
  it("counts each status and filters by tab, within one store", async () => {
    const mine = await createTestStore("Listed");
    try {
      await makeCustomer({ storeId: mine.store.id });
      await createCampaign(mine.store.id, draft({ title: "A draft" }), null);
      const { id } = await createCampaign(mine.store.id, draft({ title: "A sent one", subject: "Sent" }), null);
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));

      const all = await listCampaigns(mine.store.id);
      expect(all.counts.all).toBe(2);
      expect(all.counts.DRAFT).toBe(1);
      expect(all.counts.SENT).toBe(1);

      const drafts = await listCampaigns(mine.store.id, { status: "draft" });
      expect(drafts.rows.map((r) => r.title)).toEqual(["A draft"]);

      const searched = await listCampaigns(mine.store.id, { q: "sent one" });
      expect(searched.rows.map((r) => r.title)).toEqual(["A sent one"]);
    } finally {
      await mine.cleanup();
    }
  });
});

// ───────────── who may send one ─────────────

/**
 * The permission behind every screen above, against the database that holds it.
 *
 * `marketing` is a right of its own from Phase 7, and the one thing that must not happen is a
 * colleague who could mail the list on Monday being refused on Tuesday. Built-in roles are code and
 * are pinned beside it (src/server/modules/staff/roles.test.ts). Custom roles are rows — one JSON
 * *string* per store per role name — and the only thing that carries them across is the data
 * migration in 20260919090000_phase7_groundwork. So this case runs that migration's own statement,
 * read from the file rather than retyped, against rows written the way Better Auth writes them.
 *
 * The statement is run **exactly as it ships** — unscoped, walking the whole table, which is what it
 * does on a real deployment and is why its `FOR r IN SELECT …` has no store filter. That is also why
 * every case below runs inside a transaction this file rolls back: `localhost:5433` is shared with
 * the dev server and with whatever Playwright is doing, and tests/e2e/staff-permissions.spec.ts
 * creates a custom role of its own through the UI. Rewriting somebody else's row and leaving it
 * rewritten would be this suite reaching outside its own store, which nothing here is allowed to do.
 * Its own two rows belong to a throwaway store and go with it.
 */
describe("the marketing permission migration", () => {
  /** The DO block of the groundwork migration, exactly as it will run on a deployment. */
  const backfill = () => {
    const file = readFileSync(path.join(process.cwd(), "prisma/migrations/20260919090000_phase7_groundwork/migration.sql"), "utf8");
    const block = file.slice(file.indexOf("DO $$"));
    expect(block, "the DO block of the groundwork migration").toContain(`'{"marketing":["read","write"]}'::jsonb`);
    // it really is unscoped — that is the statement under test, and the reason for the rollback below
    expect(block, "the shipped statement walks every row").not.toContain(`"organizationId" =`);
    return block;
  };

  /** Thrown to roll the transaction back once the case has had its answers. */
  class Rollback extends Error {}

  /**
   * Run `fn` against the database and undo every write it made, including the migration's own.
   * Rows committed before the call are visible inside it, so the fixtures above are set up normally.
   */
  async function rolledBack(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
    try {
      await db.$transaction(async (tx) => {
        await fn(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  const storedPermission = async (tx: Prisma.TransactionClient, id: string) => (await tx.organizationRole.findUniqueOrThrow({ where: { id }, select: { permission: true } })).permission;

  it("grants marketing to every custom role that could already mail the list, and to no other", async () => {
    const mine = await createTestStore("Marketing roles");
    try {
      // what Better Auth stores today: the matrix as JSON, written by toAuthPermission
      const canMail = '{"products":["read"],"customers":["read","write"]}';
      const cannotMail = '{"orders":["read"],"customers":["read"]}';
      const editor = await db.organizationRole.create({
        data: { id: `${mine.store.id}-editor`, organizationId: mine.store.id, role: "customer editor", permission: canMail, createdAt: new Date() },
        select: { id: true },
      });
      const viewer = await db.organizationRole.create({
        data: { id: `${mine.store.id}-viewer`, organizationId: mine.store.id, role: "customer viewer", permission: cannotMail, createdAt: new Date() },
        select: { id: true },
      });

      await rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(backfill());

        // the one that could mail the list keeps being able to, under the name the app now uses
        const granted = parseStoredPermission(await storedPermission(tx, editor.id));
        expect(granted.marketing).toEqual(["read", "write"]);
        expect(can(granted, "marketing", "write")).toBe(true);
        // and everything else it held is untouched
        expect(granted.customers).toEqual(["read", "write"]);
        expect(granted.products).toEqual(["read"]);

        // the read-only one gains nothing at all — the row is byte-identical to what went in
        expect(await storedPermission(tx, viewer.id)).toBe(cannotMail);
        expect(can(parseStoredPermission(cannotMail), "marketing")).toBe(false);

        // safe to run again: a role somebody has since narrowed is not handed the right back
        await tx.organizationRole.update({ where: { id: editor.id }, data: { permission: '{"customers": ["read", "write"], "marketing": ["read"]}' } });
        await tx.$executeRawUnsafe(backfill());
        expect(parseStoredPermission(await storedPermission(tx, editor.id)).marketing).toEqual(["read"]);
      });

      // and the rollback really undid it, so nothing outside this store was left rewritten
      expect(await storedPermission(db, editor.id)).toBe(canMail);
    } finally {
      await mine.cleanup();
    }
  });

  /**
   * The migration is one statement for the whole table, so a single unreadable value must not take
   * the file — and with it the `Dispute.stripeCreatedAt` column in the same migration — down. The
   * suite already pins that `parseStoredPermission` reads `{not json` as no permissions at all; this
   * is the other half of that story, in Postgres rather than in TypeScript.
   */
  it("skips a permission that is not JSON instead of failing", async () => {
    const mine = await createTestStore("Broken role");
    try {
      const broken = await db.organizationRole.create({
        data: { id: `${mine.store.id}-broken`, organizationId: mine.store.id, role: "broken", permission: "{not json", createdAt: new Date() },
        select: { id: true },
      });
      const sound = await db.organizationRole.create({
        data: { id: `${mine.store.id}-sound`, organizationId: mine.store.id, role: "sound", permission: '{"customers":["read","write"]}', createdAt: new Date() },
        select: { id: true },
      });

      await rolledBack(async (tx) => {
        await expect(tx.$executeRawUnsafe(backfill())).resolves.toBeDefined();

        expect(await storedPermission(tx, broken.id)).toBe("{not json");
        expect(parseStoredPermission(await storedPermission(tx, broken.id))).toEqual({});
        // and the row beside it was still migrated
        expect(parseStoredPermission(await storedPermission(tx, sound.id)).marketing).toEqual(["read", "write"]);
      });
    } finally {
      await mine.cleanup();
    }
  });
});
