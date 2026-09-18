import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Bounces, complaints and the suppression list they fill (docs/PLAN.md Appendix T).
 *
 * The chain this proves, end to end and against the real database:
 *
 *  1. **The route is a public POST, so the signature is the whole door.** Every request is verified
 *     against RESEND_WEBHOOK_SECRET over the *raw* body before anything parses it — a flipped byte,
 *     a stale timestamp, a signature made with another secret and a missing secret are each 401 with
 *     nothing written and nothing said.
 *  2. **A hard bounce marks the delivery and silences the address; a soft one only marks.** Resend
 *     classifies a bounce `Permanent`, `Transient` or `Undetermined`; only `Permanent` and a
 *     complaint may cost a store a customer for ever.
 *  3. **A suppression belongs to one store.** The store is resolved from the delivery row the
 *     message id names, never from the payload, so one merchant's bounce can never silence another
 *     merchant's mail to the same person.
 *  4. **Both send paths read it.** The campaign batch turns a suppressed recipient into SKIPPED with
 *     the reason, and transactional dispatch answers SUPPRESSED — in both cases with no file in
 *     `.data/mail`, which is what "no email was sent" means for the dev transport.
 *  5. **Staff can undo it**, because a typo'd bounce would otherwise silence a real customer for
 *     ever.
 */

import { db } from "@/server/db";
import { DEV_MAIL_DIR } from "@/server/email";
import type { JobRow } from "@/server/jobs";
import { POST } from "@/app/api/email/webhook/route";
import { sendCustomerLoginCode, sendNotification } from "@/server/modules/notifications";
import { emailSuppression, listEmailSuppressions, removeCustomerEmailSuppression, removeEmailSuppression, suppressionReasonText } from "@/server/modules/notifications/suppression";
import { issueGiftCard } from "@/server/modules/gift-cards";
import { createCampaign, getCampaign, runCampaignBatch, sendCampaignNow } from "@/server/modules/campaigns";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

const SECRET = `whsec_${Buffer.from("phase6-email-bounce-suppression").toString("base64")}`;
const OTHER_SECRET = `whsec_${Buffer.from("not-the-store-secret-at-all").toString("base64")}`;

const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
let seq = 0;
/** Every address this file mails, and no address any other writer of `.data/mail` uses. */
const nextEmail = () => `b${run}-${seq++}@example.com`;
const OUR_ADDRESS = new RegExp(`^b${run}-\\d+@example\\.com$`, "i");
const startedAt = Date.now() - 1;

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;

beforeAll(async () => {
  vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("EMAIL_FROM", `Shopcraft <no-reply@example.com>`);
  ctx = await createTestStore("Bounces");
  other = await createTestStore("Other Bounces");
});

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  sweepDevMail(startedAt, (to) => to.some((address) => OUR_ADDRESS.test(address)));
  vi.unstubAllEnvs();
});

// ───────────── the provider's side of the wire ─────────────

/** The HMAC Resend (Svix) signs a delivery with: base64 over `${id}.${timestamp}.${rawBody}`. */
function sign(id: string, timestamp: number, body: string, secret: string) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/** The same signature with one byte of the digest flipped: same length, so only the bytes differ. */
function flipOne(signature: string) {
  const raw = Buffer.from(signature, "base64");
  raw[0] ^= 0xff;
  return raw.toString("base64");
}

type DeliverOptions = { badSignature?: boolean; secret?: string | null; timestampSkewSeconds?: number; withDecoyFirst?: boolean; headerPrefix?: "svix" | "webhook" };

function deliver(payload: object, opts: DeliverOptions = {}) {
  const body = JSON.stringify(payload);
  const id = `msg_${run}_${seq++}`;
  const timestamp = Math.floor(Date.now() / 1000) + (opts.timestampSkewSeconds ?? 0);
  const secret = opts.secret === undefined ? SECRET : opts.secret;
  let signature = secret ? sign(id, timestamp, body, secret) : "";
  if (opts.badSignature) signature = flipOne(signature);
  // Svix rotates secrets by sending several v1 signatures in one space-separated header; only one
  // of them has to match, and a v0 nobody understands must not stop the one that does.
  const header = opts.withDecoyFirst ? `v0,${flipOne(signature)} v1,${flipOne(signature)} v1,${signature}` : `v1,${signature}`;
  const prefix = opts.headerPrefix ?? "svix";
  return POST(
    new Request("http://localhost/api/email/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", [`${prefix}-id`]: id, [`${prefix}-timestamp`]: String(timestamp), [`${prefix}-signature`]: header },
      body,
    }),
  );
}

const baseData = (emailId: string, to: string[]) => ({
  created_at: new Date().toISOString(),
  email_id: emailId,
  message_id: `<${emailId}@mail.example.com>`,
  from: "Shopcraft <no-reply@example.com>",
  to,
  subject: "Your order is on its way",
});

/** Resend's `email.bounced`: `data.bounce.type` is Permanent, Transient or Undetermined. */
const bounced = (emailId: string, to: string[], type = "Permanent", subType = "General") => ({
  type: "email.bounced",
  created_at: new Date().toISOString(),
  data: { ...baseData(emailId, to), bounce: { message: `The recipient's address ${subType}`, subType, type } },
});

const complained = (emailId: string, to: string[]) => ({ type: "email.complained", created_at: new Date().toISOString(), data: baseData(emailId, to) });

// ───────────── rows the webhook joins against ─────────────

let messageSeq = 0;
const nextMessageId = () => `email_${run}_${messageSeq++}`;

async function sentNotification(over: { storeId?: string; recipient?: string; providerMessageId?: string; customerId?: string | null } = {}) {
  const providerMessageId = over.providerMessageId ?? nextMessageId();
  const row = await db.notificationDelivery.create({
    data: {
      storeId: over.storeId ?? ctx.store.id,
      kind: "ORDER_CONFIRMATION",
      recipient: over.recipient ?? nextEmail(),
      subject: "Order confirmed",
      status: "SENT",
      sentAt: new Date(),
      providerMessageId,
      customerId: over.customerId ?? null,
    },
    select: { id: true, recipient: true, providerMessageId: true, storeId: true },
  });
  return row;
}

async function makeCustomer(over: { storeId?: string; email?: string; state?: "SUBSCRIBED" | "UNSUBSCRIBED" } = {}) {
  return db.customer.create({
    data: {
      storeId: over.storeId ?? ctx.store.id,
      email: over.email ?? nextEmail(),
      firstName: "Ada",
      emailMarketingState: over.state ?? "SUBSCRIBED",
      emailMarketingOptInLevel: "SINGLE_OPT_IN",
    },
    select: { id: true, email: true },
  });
}

const suppressionsFor = (storeId: string) => db.emailSuppression.findMany({ where: { storeId }, select: { email: true, reason: true, providerMessageId: true } });

const mailSince = (since: number) =>
  readdirSync(DEV_MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; from: string; subject: string });

// ───────────── the door ─────────────

describe("POST /api/email/webhook — the signature is the whole door", () => {
  it("records a hard bounce and suppresses the address when the signature checks out", async () => {
    const delivery = await sentNotification();
    const res = await deliver(bounced(delivery.providerMessageId!, [delivery.recipient]));

    expect(res.status).toBe(200);
    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("BOUNCED");
    const rows = await suppressionsFor(ctx.store.id);
    expect(rows).toEqual([{ email: delivery.recipient, reason: "BOUNCED", providerMessageId: delivery.providerMessageId }]);
  });

  it("refuses a flipped signature byte, and writes nothing at all", async () => {
    const delivery = await sentNotification();
    const res = await deliver(bounced(delivery.providerMessageId!, [delivery.recipient]), { badSignature: true });

    expect(res.status).toBe(401);
    expect(await res.text()).not.toMatch(/signature|secret|timestamp/i);
    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("SENT");
    expect(await db.emailSuppression.count({ where: { storeId: ctx.store.id, email: delivery.recipient } })).toBe(0);
  });

  it("refuses a signature made with another secret", async () => {
    const delivery = await sentNotification();
    expect((await deliver(bounced(delivery.providerMessageId!, [delivery.recipient]), { secret: OTHER_SECRET })).status).toBe(401);
    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("SENT");
  });

  it("refuses a replayed delivery whose timestamp is older than five minutes, and one from the future", async () => {
    const delivery = await sentNotification();
    const body = bounced(delivery.providerMessageId!, [delivery.recipient]);
    expect((await deliver(body, { timestampSkewSeconds: -6 * 60 })).status).toBe(401);
    expect((await deliver(body, { timestampSkewSeconds: 6 * 60 })).status).toBe(401);
    // and the same body inside the window is accepted, so it is the clock being refused and not the body
    expect((await deliver(body, { timestampSkewSeconds: -60 })).status).toBe(200);
  });

  it("refuses everything when RESEND_WEBHOOK_SECRET is unset rather than accepting everything", async () => {
    const delivery = await sentNotification();
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    try {
      const res = await deliver(bounced(delivery.providerMessageId!, [delivery.recipient]), { secret: null });
      expect(res.status).toBe(401);
      expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("SENT");
    } finally {
      vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
    }
  });

  it("accepts a header carrying several v1 signatures when one of them is ours", async () => {
    const delivery = await sentNotification();
    expect((await deliver(bounced(delivery.providerMessageId!, [delivery.recipient]), { withDecoyFirst: true })).status).toBe(200);
    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("BOUNCED");
  });

  it("ignores a bounce for a message id this platform never sent", async () => {
    const before = await db.emailSuppression.count({ where: { storeId: ctx.store.id } });
    const res = await deliver(bounced(`email_${run}_never_sent`, [nextEmail()]));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, ignored: true });
    expect(await db.emailSuppression.count({ where: { storeId: ctx.store.id } })).toBe(before);
  });

  it("treats a redelivered event as a no-op", async () => {
    const delivery = await sentNotification();
    const body = bounced(delivery.providerMessageId!, [delivery.recipient]);
    expect((await deliver(body)).status).toBe(200);
    const first = await db.emailSuppression.findFirstOrThrow({ where: { storeId: ctx.store.id, email: delivery.recipient } });
    const events = () => db.event.count({ where: { storeId: ctx.store.id, action: "email_bounced" } });
    const eventsAfterFirst = await events();

    expect((await deliver(body)).status).toBe(200);
    const rows = await db.emailSuppression.findMany({ where: { storeId: ctx.store.id, email: delivery.recipient } });
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt.getTime()).toBe(first.createdAt.getTime());
    expect(await events()).toBe(eventsAfterFirst);
  });
});

// ───────────── which events cost a customer ─────────────

describe("only a hard bounce or a complaint silences an address", () => {
  it("marks the delivery for a transient bounce and suppresses nobody", async () => {
    const delivery = await sentNotification();
    expect((await deliver(bounced(delivery.providerMessageId!, [delivery.recipient], "Transient", "MailboxFull"))).status).toBe(200);

    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("BOUNCED");
    expect(await db.emailSuppression.count({ where: { storeId: ctx.store.id, email: delivery.recipient } })).toBe(0);
  });

  it("marks the delivery for an undetermined bounce and suppresses nobody", async () => {
    const delivery = await sentNotification();
    expect((await deliver(bounced(delivery.providerMessageId!, [delivery.recipient], "Undetermined", "Undetermined"))).status).toBe(200);

    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("BOUNCED");
    expect(await db.emailSuppression.count({ where: { storeId: ctx.store.id, email: delivery.recipient } })).toBe(0);
  });

  it("records a complaint as COMPLAINED on both the delivery and the suppression", async () => {
    const delivery = await sentNotification();
    expect((await deliver(complained(delivery.providerMessageId!, [delivery.recipient]))).status).toBe(200);

    expect((await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("COMPLAINED");
    expect(await emailSuppression(ctx.store.id, delivery.recipient)).toMatchObject({ reason: "COMPLAINED" });
  });

  it("folds the address the payload spells in mixed case", async () => {
    const address = nextEmail();
    const delivery = await sentNotification({ recipient: address });
    expect((await deliver(bounced(delivery.providerMessageId!, [address.toUpperCase()]))).status).toBe(200);

    const rows = await db.emailSuppression.findMany({ where: { storeId: ctx.store.id, email: address } });
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe(address);
    // and the lookup finds it whatever case the caller holds
    expect(await emailSuppression(ctx.store.id, address.toUpperCase())).not.toBeNull();
  });

  it("never treats one address as another because of an underscore or a percent sign", async () => {
    const wild = `b${run}_${seq++}@example.com`;
    const decoy = wild.replace("_", "x");
    const delivery = await sentNotification({ recipient: wild });
    expect((await deliver(bounced(delivery.providerMessageId!, [wild]))).status).toBe(200);

    expect(await emailSuppression(ctx.store.id, wild)).not.toBeNull();
    // an ILIKE lookup would match this one too, and silence a customer nobody reported
    expect(await emailSuppression(ctx.store.id, decoy)).toBeNull();
  });

  /**
   * The timeline says what the *event* said. Deriving the wording from "did this delivery create the
   * suppression row" wrote "bounced temporarily (Permanent)" on a customer's timeline every time a
   * second message reached the same dead mailbox — guaranteed for the login code, which the list
   * never withholds, and for anything already in flight when the first bounce landed.
   */
  it("calls a hard bounce permanent even when the address was already on the list", async () => {
    const address = nextEmail();
    const first = await sentNotification({ recipient: address });
    expect((await deliver(bounced(first.providerMessageId!, [address]))).status).toBe(200);
    const second = await sentNotification({ recipient: address });
    expect((await deliver(bounced(second.providerMessageId!, [address]))).status).toBe(200);

    const rows = await db.event.findMany({ where: { storeId: ctx.store.id, action: "email_bounced", message: { contains: address } }, orderBy: { createdAt: "asc" } });
    expect(rows.map((e) => e.message)).toEqual([`Email to ${address} bounced permanently, so this store stopped emailing it`, `Email to ${address} bounced permanently`]);
    expect(rows.map((e) => e.criticalAlert)).toEqual([true, true]);
  });

  it("records a bounce against a campaign delivery the same way", async () => {
    const customer = await makeCustomer();
    const { id: campaignId } = await createCampaign(ctx.store.id, campaignDraft("Bounced campaign"), null);
    const messageId = nextMessageId();
    const row = await db.campaignDelivery.create({
      data: { storeId: ctx.store.id, campaignId, customerId: customer.id, recipient: customer.email!, status: "SENT", sentAt: new Date(), providerMessageId: messageId },
      select: { id: true },
    });

    expect((await deliver(bounced(messageId, [customer.email!]))).status).toBe(200);
    expect((await db.campaignDelivery.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("BOUNCED");
    expect(await emailSuppression(ctx.store.id, customer.email!)).toMatchObject({ reason: "BOUNCED" });
  });
});

// ───────────── one store's bounce is not another's ─────────────

describe("a suppression belongs to the store that sent the message", () => {
  it("resolves the store from the delivery row, so the other store may still write to the address", async () => {
    const address = nextEmail();
    const mine = await sentNotification({ recipient: address });
    // the same person, known to both stores, and the bounce belongs to one of them
    await sentNotification({ storeId: other.store.id, recipient: address });

    expect((await deliver(bounced(mine.providerMessageId!, [address]))).status).toBe(200);
    expect(await emailSuppression(ctx.store.id, address)).not.toBeNull();
    expect(await emailSuppression(other.store.id, address)).toBeNull();
  });
});

// ───────────── the two send sites ─────────────

const campaignDraft = (title: string) => ({
  title,
  subject: title,
  preheader: null,
  bodyHtml: "<p>Something new is here.</p>",
  audience: "ALL_SUBSCRIBED",
  segmentId: null,
  block: "NONE",
  productId: null,
  collectionId: null,
});

const jobFor = (storeId: string, campaignId: string): JobRow => ({ id: "test-job", type: "CAMPAIGN_SEND", payload: { storeId, campaignId }, storeId, attempts: 1, maxAttempts: 8 });

describe("both send paths read the suppression list before they send", () => {
  it("skips the suppressed recipient of a campaign with the reason, and mails the rest of the batch", async () => {
    const mine = await createTestStore("Campaign suppression");
    try {
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      const dead = await makeCustomer({ storeId: mine.store.id });
      const alive = await makeCustomer({ storeId: mine.store.id });
      const delivery = await sentNotification({ storeId: mine.store.id, recipient: dead.email! });
      expect((await deliver(bounced(delivery.providerMessageId!, [dead.email!]))).status).toBe(200);

      const { id } = await createCampaign(mine.store.id, campaignDraft("Suppressed batch"), null);
      const since = Date.now() - 1;
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));

      const rows = await db.campaignDelivery.findMany({ where: { campaignId: id }, select: { recipient: true, status: true, error: true } });
      const skipped = rows.find((r) => r.recipient === dead.email);
      expect(skipped?.status).toBe("SKIPPED");
      expect(skipped?.error).toBe(suppressionReasonText("BOUNCED"));
      expect(rows.find((r) => r.recipient === alive.email)?.status).toBe("SENT");
      expect((await getCampaign(mine.store.id, id))?.skippedCount).toBe(1);

      const mail = mailSince(since);
      expect(mail.some((m) => m.to.includes(dead.email!))).toBe(false);
      expect(mail.some((m) => m.to.includes(alive.email!))).toBe(true);
    } finally {
      await mine.cleanup();
    }
  });

  it("answers SUPPRESSED for a transactional email to a suppressed address, and sends no file", async () => {
    const customer = await makeCustomer();
    const delivery = await sentNotification({ recipient: customer.email! });
    expect((await deliver(complained(delivery.providerMessageId!, [customer.email!]))).status).toBe(200);

    const since = Date.now() - 1;
    const result = await sendNotification({ kind: "CUSTOMER_WELCOME", customerId: customer.id }, null);
    expect(result?.status).toBe("SUPPRESSED");
    expect(result?.reason).toBe(suppressionReasonText("COMPLAINED"));
    expect(mailSince(since).some((m) => m.to.includes(customer.email!))).toBe(false);
  });

  it("still sends the login code, which is the one email a suppression may not withhold", async () => {
    const customer = await makeCustomer();
    const delivery = await sentNotification({ recipient: customer.email! });
    expect((await deliver(bounced(delivery.providerMessageId!, [customer.email!]))).status).toBe(200);

    const since = Date.now() - 1;
    await sendCustomerLoginCode({ store: { id: ctx.store.id, name: ctx.store.name, url: "http://demo.localhost:3000" }, email: customer.email!, code: "123456", purpose: "sign-in", minutes: 10 });
    expect(mailSince(since).some((m) => m.to.includes(customer.email!))).toBe(true);
  });

  /**
   * A partial drop must not be silent. The delivery row keeps every address the email was *for* and
   * names the dropped one in the same column the log already renders under the status — otherwise
   * the row reads SENT, the dead address simply vanishes from it, and nothing anywhere says that
   * mail to the store's own alert address stopped arriving.
   */
  it("drops only the suppressed address from a staff email that names several, and records the drop", async () => {
    const dead = nextEmail();
    const alive = nextEmail();
    const delivery = await sentNotification({ recipient: dead });
    expect((await deliver(bounced(delivery.providerMessageId!, [dead]))).status).toBe(200);
    await db.store.update({ where: { id: ctx.store.id }, data: { checkoutSettings: { staffNotificationEmails: [dead, alive] } } });

    const review = await reviewForStaffMail();
    const since = Date.now() - 1;
    const result = await sendNotification({ kind: "STAFF_NEW_REVIEW", reviewId: review.id }, null);
    expect(result?.status).toBe("SENT");

    const mail = mailSince(since);
    expect(mail.some((m) => m.to.includes(alive))).toBe(true);
    expect(mail.some((m) => m.to.includes(dead))).toBe(false);

    const row = await db.notificationDelivery.findUniqueOrThrow({ where: { id: result!.deliveryId } });
    expect(row.recipient).toBe(`${dead}, ${alive}`);
    expect(row.error).toBe(`${dead} was not emailed: ${suppressionReasonText("BOUNCED")}`);
  });

  /**
   * A complaint and a hard bounce are not the same fact. COMPLAINED is a working mailbox that
   * pressed "spam" — almost always on a campaign — while BOUNCED is a mailbox that does not exist.
   * Treating them alike stopped the three `control: "always"` kinds, so a customer who reported a
   * newsletter and later bought a gift card was charged for a code that was never sent.
   */
  it("keeps sending the mail a complaint cannot replace, until the mailbox itself is gone", async () => {
    const customer = await makeCustomer();
    const first = await sentNotification({ recipient: customer.email! });
    expect((await deliver(complained(first.providerMessageId!, [customer.email!]))).status).toBe(200);

    const { giftCard } = await issueGiftCard(db, ctx.store.id, { initialValue: 2500, customerId: customer.id }, {});
    const since = Date.now() - 1;
    expect((await sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, null))?.status).toBe("SENT");
    expect(mailSince(since).some((m) => m.to.includes(customer.email!))).toBe(true);
    // …while everything the customer can be told another way is still stopped
    expect((await sendNotification({ kind: "CUSTOMER_WELCOME", customerId: customer.id }, null))?.status).toBe("SUPPRESSED");

    // and a hard bounce outranks the complaint, because now there is nobody there to read it
    const second = await sentNotification({ recipient: customer.email! });
    expect((await deliver(bounced(second.providerMessageId!, [customer.email!]))).status).toBe(200);
    expect(await emailSuppression(ctx.store.id, customer.email!)).toMatchObject({ reason: "BOUNCED" });
    const later = await issueGiftCard(db, ctx.store.id, { initialValue: 1000, customerId: customer.id }, {});
    expect((await sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: later.giftCard.id }, null))?.status).toBe("SUPPRESSED");
  });
});

// ───────────── the way out ─────────────

describe("staff can undo a suppression", () => {
  it("removes it, records who did it on the customer's timeline, and lets mail flow again", async () => {
    const customer = await makeCustomer();
    const delivery = await sentNotification({ recipient: customer.email!, customerId: customer.id });
    expect((await deliver(bounced(delivery.providerMessageId!, [customer.email!]))).status).toBe(200);
    expect(await emailSuppression(ctx.store.id, customer.email!)).not.toBeNull();

    const removed = await removeCustomerEmailSuppression(ctx.store.id, customer.id, { kind: "user", id: "staff-1", name: "Dana Reed" });
    expect(removed.removed).toBe(true);
    expect(await emailSuppression(ctx.store.id, customer.email!)).toBeNull();

    const event = await db.event.findFirstOrThrow({ where: { storeId: ctx.store.id, subjectType: "CUSTOMER", subjectId: customer.id, action: "email_suppression_removed" } });
    expect(event.message).toMatch(/Dana Reed/);
    expect(event.attributeToUser).toBe(true);

    const since = Date.now() - 1;
    const result = await sendNotification({ kind: "CUSTOMER_WELCOME", customerId: customer.id }, null);
    expect(result?.status).toBe("SENT");
    expect(mailSince(since).some((m) => m.to.includes(customer.email!))).toBe(true);
  });

  it("says so rather than throwing when there is nothing to remove", async () => {
    const customer = await makeCustomer();
    expect(await removeCustomerEmailSuppression(ctx.store.id, customer.id, { kind: "user", id: "staff-1", name: "Dana Reed" })).toMatchObject({ removed: false });
    expect(await db.event.count({ where: { storeId: ctx.store.id, subjectId: customer.id, action: "email_suppression_removed" } })).toBe(0);
  });

  /**
   * The case the customer page cannot reach. A suppression is keyed on an address, and the address
   * most likely to bounce in a working store — the one its own staff alerts go to — belongs to no
   * customer, so it appears on no customer's page. Without the list in Settings › Notifications it
   * is invisible in the admin and can only be undone with SQL.
   */
  it("lists an address no customer owns, and lets staff allow it again by address", async () => {
    const mine = await createTestStore("Staff suppression");
    try {
      const staff = nextEmail();
      const delivery = await sentNotification({ storeId: mine.store.id, recipient: staff });
      expect((await deliver(bounced(delivery.providerMessageId!, [staff]))).status).toBe(200);
      expect(await db.customer.count({ where: { storeId: mine.store.id, email: staff } })).toBe(0);

      const listed = await listEmailSuppressions(mine.store.id);
      expect(listed.map((r) => [r.email, r.reason, r.customerId])).toEqual([[staff, "BOUNCED", null]]);

      // folded on the way in, like every other read and write of this table
      const removed = await removeEmailSuppression(mine.store.id, staff.toUpperCase(), { kind: "user", id: "staff-1", name: "Dana Reed" });
      expect(removed).toEqual({ removed: true, email: staff });
      expect(await listEmailSuppressions(mine.store.id)).toEqual([]);

      // with no customer to hang it on, the entry lands on the store's own activity log
      const event = await db.event.findFirstOrThrow({ where: { storeId: mine.store.id, action: "email_suppression_removed" } });
      expect([event.subjectType, event.subjectId]).toEqual(["STORE", mine.store.id]);
      expect(event.message).toBe(`Dana Reed allowed email to ${staff} again`);
    } finally {
      await mine.cleanup();
    }
  });

  it("names the customer behind a listed address when the store knows them", async () => {
    const customer = await makeCustomer();
    const delivery = await sentNotification({ recipient: customer.email! });
    expect((await deliver(complained(delivery.providerMessageId!, [customer.email!]))).status).toBe(200);

    const listed = await listEmailSuppressions(ctx.store.id);
    expect(listed.find((r) => r.email === customer.email)).toMatchObject({ reason: "COMPLAINED", customerId: customer.id });
  });
});

// ───────────── the two reputations ─────────────

describe("bulk mail stops spending the transactional reputation", () => {
  it("sends a campaign from EMAIL_FROM_MARKETING while notifications keep EMAIL_FROM", async () => {
    const mine = await createTestStore("Two senders");
    try {
      vi.stubEnv("EMAIL_FROM_MARKETING", "Shopcraft News <news@example.com>");
      const context = { id: mine.store.id, currencyCode: mine.store.currencyCode, ianaTimezone: mine.store.ianaTimezone };
      const customer = await makeCustomer({ storeId: mine.store.id });
      const { id } = await createCampaign(mine.store.id, campaignDraft("Two senders"), null);
      const since = Date.now() - 1;
      await sendCampaignNow(context, id, null);
      await runCampaignBatch(jobFor(mine.store.id, id));
      await sendNotification({ kind: "CUSTOMER_WELCOME", customerId: customer.id }, null);

      const mail = mailSince(since).filter((m) => m.to.includes(customer.email!));
      expect(mail.find((m) => m.subject === "Two senders")?.from).toMatch(/news@example\.com/);
      expect(mail.find((m) => m.subject !== "Two senders")?.from).toMatch(/no-reply@example\.com/);
    } finally {
      vi.stubEnv("EMAIL_FROM_MARKETING", "");
      await mine.cleanup();
    }
  });
});

/** A review to hang a staff notification on; the mailer only reads its product and rating. */
async function reviewForStaffMail() {
  const product = await db.product.create({ data: { storeId: ctx.store.id, title: "Harbour Mug", handle: `mug-${seq++}-${run}`, status: "ACTIVE" }, select: { id: true } });
  return db.review.create({
    data: { storeId: ctx.store.id, productId: product.id, rating: 5, title: "Lovely", body: "Arrived quickly.", authorName: "Ada", email: nextEmail(), status: "PENDING" },
    select: { id: true },
  });
}
