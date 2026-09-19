import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

/**
 * The Stripe webhook route (docs/PLAN.md Appendix C): real signature verification with a test
 * secret, one StripeWebhookEvent row per event id, idempotent dispatch, and 500 + FAILED on a
 * processing error so Stripe retries. Stripe API calls go to the in-memory fake.
 */

vi.mock("@/server/payments/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/payments/stripe")>();
  const { fakeStripe } = await import("../support/fake-stripe");
  return { ...actual, getStripe: () => fakeStripe };
});
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { saveProduct } from "@/server/modules/products";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { beginCardPayment, setContact, setShippingAddress } from "@/server/modules/checkout";
import { STRIPE_EVENT_MAX_ATTEMPTS, STRIPE_EVENT_REPROCESS_DAYS, runStripeEventMaintenance } from "@/server/modules/checkout/stripe-maintenance";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { POST } from "@/app/api/stripe/webhook/route";
import { buildOrderView, loadOrderExtras } from "@/app/(platform)/store/[handle]/orders/[id]/_components/order-view";
import { DISPUTE_DATE_PREFIX } from "@/app/(platform)/store/[handle]/orders/[id]/_components/types";
import { longDateLabel } from "@/app/(platform)/store/[handle]/orders/_lib/format";
import type { ProductInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import * as fake from "../support/fake-stripe";

const SECRET = "whsec_test_integration_secret";
const signer = new Stripe("sk_test_signer_only");
let ctx: Awaited<ReturnType<typeof createTestStore>>;
const eventIds: string[] = [];

beforeAll(async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  ctx = await createTestStore("Webhooks");
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "STRIPE", handle: "stripe", name: "Stripe" } });
});

afterAll(async () => {
  // the reprocess jobs this suite armed, before the rows they name go away
  await db.job.deleteMany({ where: { uniqueKey: { in: eventIds.map((id) => `stripe-event:${id}`) } } });
  await db.stripeWebhookEvent.deleteMany({ where: { id: { in: eventIds } } });
  // Dispute rows cascade with their order
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
  vi.unstubAllEnvs();
});

function event(type: string, object: object) {
  const id = `evt_test_${Date.now().toString(36)}_${eventIds.length}`;
  eventIds.push(id);
  return { id, object: "event", type, livemode: false, api_version: "2025-09-30", created: Math.floor(Date.now() / 1000), data: { object } };
}

function deliver(evt: object, opts: { badSignature?: boolean } = {}) {
  const payload = JSON.stringify(evt);
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: opts.badSignature ? "whsec_wrong" : SECRET });
  return POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload }));
}

const row = (id: string) => db.stripeWebhookEvent.findUnique({ where: { id } });

/** The admin order page's view model, built exactly as the page builds it. */
async function orderView(orderId: string) {
  const detail = await getOrderDetail(ctx.store.id, orderId);
  if (!detail) throw new Error(`no order ${orderId}`);
  const extras = await loadOrderExtras(ctx.store.id, detail.order);
  return buildOrderView(detail, {
    handle: "demo",
    timeZone: "UTC",
    imageFor: extras.imageFor,
    customerOrdinal: extras.customerOrdinal,
    draftOrder: extras.draftOrder,
    disputes: extras.disputes,
    locations: extras.locations,
  });
}

async function paidCart() {
  const product: ProductInput = {
    title: "Webhook Tee",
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
    variants: [
      { optionValues: [], price: 2500, compareAtPrice: null, unitCost: null, sku: null, barcode: null, taxable: true, inventoryPolicy: "DENY", tracked: true, requiresShipping: true, weightGrams: 200, weightUnit: "GRAMS", mediaFileId: null, inventory: [{ locationId: ctx.location.id, available: 5 }] },
    ],
    mediaFileIds: [],
    collectionIds: [],
  };
  const { id } = await saveProduct(ctx.store.id, null, product);
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  const variant = await db.productVariant.findFirstOrThrow({ where: { productId: id } });
  const cart = await db.cart.create({ data: { storeId: ctx.store.id, currencyCode: "USD" } });
  await db.cartLine.create({ data: { storeId: ctx.store.id, cartId: cart.id, variantId: variant.id, quantity: 1 } });
  await setContact(ctx.store.id, cart.id, { email: "hook@example.com", acceptsMarketing: false });
  await setShippingAddress(ctx.store.id, cart.id, { firstName: "Hook", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null });
  const { paymentIntentId } = await beginCardPayment(ctx.store.id, cart.id);
  return { cartId: cart.id, paymentIntentId };
}

/** A paid order, its Stripe intent, and the charge id the transaction carries. */
async function disputedOrder() {
  const { cartId, paymentIntentId } = await paidCart();
  expect((await deliver(event("payment_intent.succeeded", fake.succeed(paymentIntentId)))).status).toBe(200);
  const order = await db.order.findUniqueOrThrow({ where: { cartId } });
  const txn = await db.orderTransaction.findFirstOrThrow({ where: { orderId: order.id } });
  return { order, paymentIntentId, chargeId: txn.stripeChargeId!, amount: txn.amount };
}

describe("POST /api/stripe/webhook", () => {
  it("rejects a payload with a bad signature and records nothing", async () => {
    const evt = event("payment_intent.succeeded", { id: "pi_nope", metadata: {} });
    const res = await deliver(evt, { badSignature: true });
    expect(res.status).toBe(400);
    expect(await row(evt.id)).toBeNull();
  });

  it("records an unrelated event once as ignored and answers redeliveries as duplicates", async () => {
    const evt = event("customer.created", { id: "cus_1", object: "customer", metadata: {} });
    const first = await deliver(evt);
    expect(first.status).toBe(200);
    expect(await row(evt.id)).toMatchObject({ status: "IGNORED", type: "customer.created", attempts: 1 });
    const again = await deliver(evt);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect((await row(evt.id))!.attempts).toBe(1);
  });

  it("places the order for a succeeded payment exactly once", async () => {
    const { cartId, paymentIntentId } = await paidCart();
    const pi = fake.succeed(paymentIntentId);
    const evt = event("payment_intent.succeeded", pi);

    const res = await deliver(evt);
    expect(res.status).toBe(200);
    const order = await db.order.findUniqueOrThrow({ where: { cartId }, include: { transactions: true } });
    expect(order.financialStatus).toBe("PAID");
    expect(await row(evt.id)).toMatchObject({ status: "PROCESSED", orderId: order.id, storeId: ctx.store.id });

    // Stripe sends the same event again, and a second event for the same payment arrives too
    expect((await deliver(evt)).status).toBe(200);
    const other = event("payment_intent.succeeded", pi);
    expect((await deliver(other)).status).toBe(200);
    expect(await row(other.id)).toMatchObject({ status: "PROCESSED", orderId: order.id });
    expect(await db.order.count({ where: { cartId } })).toBe(1);
    expect(await db.orderTransaction.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("answers 500 and keeps the event for a retry when processing fails", async () => {
    // a cart that claims this payment but has no frozen price: the order can't be written
    const cart = await db.cart.create({ data: { storeId: ctx.store.id, currencyCode: "USD", stripePaymentIntentId: `pi_orphan_${Date.now()}` } });
    const pi = await fake.fakeStripe.paymentIntents.create({ amount: 1000, currency: "usd", capture_method: "automatic", metadata: { storeId: ctx.store.id, cartId: cart.id } });
    await db.cart.update({ where: { id: cart.id }, data: { stripePaymentIntentId: pi.id } });
    const evt = event("payment_intent.succeeded", fake.succeed(pi.id));

    const res = await deliver(evt);
    expect(res.status).toBe(500);
    expect(await row(evt.id)).toMatchObject({ status: "FAILED", attempts: 1 });
    expect((await row(evt.id))!.error).toMatch(/no pricing snapshot/);
    // a redelivery is processed again rather than skipped
    expect((await deliver(evt)).status).toBe(500);
    expect((await row(evt.id))!.attempts).toBe(2);
  });
});

/**
 * Chargebacks. A dispute moves no `OrderTransaction`, so `recomputeOrder` never runs and the order
 * stays `PAID` — which is exactly the lie this item exists to stop the admin telling. What proves
 * the fix is the `Dispute` row, the critical timeline entry, and `openDispute` on the view model
 * the order page renders, all while `financialStatus` is left alone.
 */
describe("charge.dispute.*", () => {
  const timelineFor = (orderId: string) =>
    db.event.findMany({ where: { storeId: ctx.store.id, subjectType: "ORDER", subjectId: orderId, action: { startsWith: "dispute" } }, orderBy: { createdAt: "asc" } });

  it("writes one dispute against the paid order and a critical timeline entry, and a redelivery changes neither", async () => {
    const { order, paymentIntentId, amount } = await disputedOrder();
    const dueBy = Math.floor(Date.now() / 1000) + 7 * 86_400;
    const dp = fake.dispute({ paymentIntentId, amount, reason: "product_not_received", dueBy });
    const evt = event("charge.dispute.created", dp);

    expect((await deliver(evt)).status).toBe(200);
    expect(await row(evt.id)).toMatchObject({ status: "PROCESSED", orderId: order.id });

    const disputes = await db.dispute.findMany({ where: { orderId: order.id } });
    expect(disputes).toHaveLength(1);
    expect(disputes[0]).toMatchObject({
      storeId: ctx.store.id,
      stripeDisputeId: dp.id,
      stripePaymentIntentId: paymentIntentId,
      stripeChargeId: `ch_${paymentIntentId}`,
      amount,
      currencyCode: "USD",
      reason: "product_not_received",
      status: "needs_response",
    });
    expect(disputes[0].evidenceDueBy?.getTime()).toBe(dueBy * 1000);

    const entries = await timelineFor(order.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "dispute_opened", criticalAlert: true });
    expect(entries[0].message).toContain("Product not received");

    // the money on the order is untouched: no transaction moved, so nothing may have recomputed
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.financialStatus).toBe("PAID");
    expect(after.totalRefunded).toBe(0);
    expect(await db.orderTransaction.count({ where: { orderId: order.id } })).toBe(1);

    // Stripe redelivers the same event id
    expect((await deliver(evt)).status).toBe(200);
    expect(await db.dispute.count({ where: { orderId: order.id } })).toBe(1);
    expect(await timelineFor(order.id)).toHaveLength(1);
  });

  it("updates the same dispute in place through its transitions, and records each one once", async () => {
    const { order, paymentIntentId, amount } = await disputedOrder();
    const dp = fake.dispute({ paymentIntentId, amount });
    expect((await deliver(event("charge.dispute.created", dp))).status).toBe(200);

    // funds withdrawn: the money leaves, the status has not moved, so nothing new is said
    expect((await deliver(event("charge.dispute.funds_withdrawn", { ...dp }))).status).toBe(200);
    expect(await timelineFor(order.id)).toHaveLength(1);

    expect((await deliver(event("charge.dispute.updated", { ...dp, status: "under_review" }))).status).toBe(200);
    expect((await deliver(event("charge.dispute.closed", { ...dp, status: "lost" }))).status).toBe(200);

    const disputes = await db.dispute.findMany({ where: { orderId: order.id } });
    expect(disputes).toHaveLength(1);
    expect(disputes[0]).toMatchObject({ stripeDisputeId: dp.id, status: "lost" });

    const entries = await timelineFor(order.id);
    expect(entries.map((e) => e.action)).toEqual(["dispute_opened", "dispute_updated", "dispute_closed"]);
    expect(entries.every((e) => e.criticalAlert)).toBe(true);
    expect(entries[2].message).toContain("lost");
  });

  it("finds the order by charge when the dispute names no payment intent", async () => {
    const { order, chargeId, amount } = await disputedOrder();
    const dp = fake.dispute({ paymentIntentId: null, chargeId, amount, dueBy: null });
    const evt = event("charge.dispute.created", dp);

    expect((await deliver(evt)).status).toBe(200);
    expect(await row(evt.id)).toMatchObject({ status: "PROCESSED", orderId: order.id });
    const written = await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: dp.id } });
    expect(written).toMatchObject({ orderId: order.id, stripeChargeId: chargeId, stripePaymentIntentId: null });
    // a bank that allows no response leaves no deadline, and that must not become "now"
    expect(written.evidenceDueBy).toBeNull();
  });

  it("ignores a dispute whose charge belongs to no order rather than writing an orderless row", async () => {
    const dp = fake.dispute({ paymentIntentId: `pi_not_ours_${Date.now()}`, amount: 500 });
    const evt = event("charge.dispute.created", dp);

    expect((await deliver(evt)).status).toBe(200);
    const recorded = await row(evt.id);
    expect(recorded).toMatchObject({ status: "IGNORED" });
    expect(recorded!.error).toMatch(/no order/i);
    expect(await db.dispute.findUnique({ where: { stripeDisputeId: dp.id } })).toBeNull();
  });

  it("shows the chargeback on the order page while the payment still reads Paid", async () => {
    const { order, paymentIntentId, amount } = await disputedOrder();
    const dueBy = Math.floor(Date.now() / 1000) + 5 * 86_400;
    const dp = fake.dispute({ paymentIntentId, amount, reason: "fraudulent", dueBy });
    expect((await deliver(event("charge.dispute.created", dp))).status).toBe(200);

    const view = await orderView(order.id);
    expect(view.payment.financialStatus).toBe("PAID");
    expect(view.payment.openDispute).toMatchObject({
      statusLabel: "Chargeback — response needed",
      reasonLabel: "Reported as fraudulent",
      amount,
      outcome: "OPEN",
    });
    expect(view.payment.openDispute!.evidenceDueLabel).toBeTruthy();
    // and the critical entry is on the timeline the page renders
    expect(view.timeline.some((e) => e.critical && e.message.includes("chargeback"))).toBe(true);

    // a dispute the store wins is settled money again: the badge goes, the timeline keeps the history
    expect((await deliver(event("charge.dispute.closed", { ...dp, status: "won" }))).status).toBe(200);
    const settled = await orderView(order.id);
    expect(settled.payment.financialStatus).toBe("PAID");
    expect(settled.payment.openDispute).toBeNull();
  });

  it("calls an inquiry an inquiry, and never says Stripe is holding the money for one", async () => {
    // `charge.dispute.created` fires for inquiries too — Stripe's own Dispute example is
    // `"status": "warning_needs_response"` — and during one Stripe withdraws nothing. Saying money
    // is held would be the same false claim about money this whole area exists to remove.
    const { order, paymentIntentId, amount } = await disputedOrder();
    const dp = fake.dispute({ paymentIntentId, amount, status: "warning_needs_response", reason: "product_not_received" });
    expect((await deliver(event("charge.dispute.created", dp))).status).toBe(200);

    const opened = (await timelineFor(order.id))[0];
    expect(opened.action).toBe("dispute_opened");
    expect(opened.message).toContain("is asking about a payment");
    expect(opened.message).toContain("Nothing has been taken back");
    expect(opened.message).not.toContain("holding the money");
    expect(opened.message).not.toContain("A chargeback of");

    const view = await orderView(order.id);
    expect(view.payment.openDispute).toMatchObject({ kind: "INQUIRY", outcome: "OPEN", statusLabel: "Inquiry — response needed" });
    // the deadline falls on the same day on both surfaces, because both read the store's time zone
    // (the card also prints the hour; the timeline entry stops at the day)
    const [dueDate] = view.payment.openDispute!.evidenceDueLabel!.split(" at ");
    expect(opened.message).toContain(dueDate);

    // an inquiry that closes without escalating leaves the money where it is
    expect((await deliver(event("charge.dispute.closed", { ...dp, status: "warning_closed" }))).status).toBe(200);
    expect((await orderView(order.id)).payment.openDispute).toBeNull();
    const closed = (await timelineFor(order.id)).at(-1)!;
    expect(closed.message).toContain("closed without becoming a chargeback");
  });

  it("shows the dispute the merchant can still answer when an order carries two", async () => {
    // Stripe documents several disputes on one payment (a second reason code, a second line item).
    // The card shows one, and taking the newest that needs attention would hide an open chargeback
    // with a deadline behind a lost one that is only history now.
    const { order, paymentIntentId, amount } = await disputedOrder();
    const open = fake.dispute({ paymentIntentId, amount: 500, reason: "product_not_received" });
    expect((await deliver(event("charge.dispute.created", open))).status).toBe(200);
    const later = fake.dispute({ paymentIntentId, amount, reason: "fraudulent" });
    expect((await deliver(event("charge.dispute.created", later))).status).toBe(200);
    expect((await deliver(event("charge.dispute.closed", { ...later, status: "lost" }))).status).toBe(200);

    const rows = await db.dispute.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "desc" }, select: { stripeDisputeId: true, status: true } });
    expect(rows.map((d) => d.stripeDisputeId)).toEqual([later.id, open.id]);

    const view = await orderView(order.id);
    expect(view.payment.openDispute).toMatchObject({ outcome: "OPEN", reasonLabel: "Product not received", amount: 500 });
  });

  it("refuses to walk a closed dispute back to open, and says why on the webhook row", async () => {
    const { order, paymentIntentId, amount } = await disputedOrder();
    const dp = fake.dispute({ paymentIntentId, amount });
    expect((await deliver(event("charge.dispute.created", dp))).status).toBe(200);
    expect((await deliver(event("charge.dispute.closed", { ...dp, status: "won" }))).status).toBe(200);

    // Stripe's deliveries are not ordered: a redelivered `created` must not reopen a settled row
    const late = event("charge.dispute.created", dp);
    expect((await deliver(late)).status).toBe(200);
    const recorded = await row(late.id);
    expect(recorded).toMatchObject({ status: "PROCESSED", orderId: order.id });
    expect(recorded!.error).toMatch(/already closed/);
    expect(await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: dp.id } })).toMatchObject({ status: "won" });
    expect((await timelineFor(order.id)).map((e) => e.action)).toEqual(["dispute_opened", "dispute_closed"]);
  });

  it("records when the bank opened the dispute, and a later event that omits it cannot blank it", async () => {
    // A redelivery, or a replay armed by runStripeEventMaintenance up to 30 days later, writes the
    // row long after the bank acted — so `Dispute.createdAt` is our date, not theirs.
    const { order, paymentIntentId, amount } = await disputedOrder();
    const openedAt = Math.floor(Date.now() / 1000) - 10 * 86_400;
    const before = Date.now();
    const dp = fake.dispute({ paymentIntentId, amount, created: openedAt });
    expect((await deliver(event("charge.dispute.created", dp))).status).toBe(200);

    const written = await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: dp.id } });
    expect(written.stripeCreatedAt?.getTime()).toBe(openedAt * 1000);
    // and our own record of when we heard about it is untouched: ten days after the bank's date
    expect(written.createdAt.getTime()).toBeGreaterThanOrEqual(before);

    // the same never-erase rule stripeChargeId and stripePaymentIntentId follow
    const undated = fake.dispute({ paymentIntentId, amount, id: dp.id, status: "under_review", created: null });
    expect(undated).not.toHaveProperty("created");
    expect((await deliver(event("charge.dispute.updated", undated))).status).toBe(200);
    const after = await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: dp.id } });
    expect(after.status).toBe("under_review");
    expect(after.stripeCreatedAt?.getTime()).toBe(openedAt * 1000);

    // and the card names the bank's date rather than ours (the page's own formatter, store zone UTC)
    const view = await orderView(order.id);
    expect(view.payment.openDispute).toMatchObject({ dateKind: "OPENED" });
    expect(view.payment.openDispute!.dateLabel).toBe(longDateLabel(new Date(openedAt * 1000), "UTC"));
    expect(view.payment.openDispute!.dateLabel).not.toBe(longDateLabel(after.createdAt, "UTC"));
    // in the word the card actually prints, which is the whole point of distinguishing the two
    expect(DISPUTE_DATE_PREFIX[view.payment.openDispute!.dateKind]).toBe("Opened");
  });

  it("keeps saying Recorded for a dispute whose Stripe date we never got", async () => {
    // Nothing is backfilled: a row written before this column existed, and any payload that somehow
    // carries no `created`, keep a null and the card keeps making the weaker, true claim.
    const { order, paymentIntentId, amount } = await disputedOrder();
    const payload = fake.dispute({ paymentIntentId, amount, created: null });
    expect((await deliver(event("charge.dispute.created", payload))).status).toBe(200);

    const written = await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: payload.id } });
    expect(written.stripeCreatedAt).toBeNull();
    const view = await orderView(order.id);
    expect(view.payment.openDispute).toMatchObject({ dateKind: "RECORDED" });
    expect(view.payment.openDispute!.dateLabel).toBe(longDateLabel(written.createdAt, "UTC"));
    expect(DISPUTE_DATE_PREFIX[view.payment.openDispute!.dateKind]).toBe("Recorded");
  });
});

/**
 * Replaying an event the route could not process.
 *
 * Nothing retried a `FAILED` StripeWebhookEvent row before this: recovery depended entirely on
 * Stripe's three-day redelivery window, and after it a paid PaymentIntent had no order and nothing
 * anywhere said so. No Stripe key is involved — the whole payload is on the row.
 *
 * `runJobs()` claims across the whole database, so every other due job is parked two days out for
 * the length of a drain and put back afterwards, the way tests/integration/retention.test.ts does.
 */
describe("reprocessing a failed event", () => {
  const jobFor = (eventId: string) => db.job.findUnique({ where: { uniqueKey: `stripe-event:${eventId}` } });

  /** Run exactly one job — this suite's — with every other due job parked for the length of the run. */
  async function drain(jobId: string) {
    const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { not: jobId } }, select: { id: true, runAt: true } });
    await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
    registerAllJobHandlers();
    try {
      return await runJobs({ maxJobs: 1, budgetMs: 20_000 });
    } finally {
      for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
    }
  }

  it("arms the row once, claims it out of FAILED, and the queue places the order Stripe already charged for", async () => {
    const { cartId, paymentIntentId } = await paidCart();
    const snapshot = (await db.cart.findUniqueOrThrow({ where: { id: cartId } })).pricingSnapshot;
    await db.cart.update({ where: { id: cartId }, data: { pricingSnapshot: Prisma.DbNull } });

    const evt = event("payment_intent.succeeded", fake.succeed(paymentIntentId));
    expect((await deliver(evt)).status).toBe(500);
    expect(await row(evt.id)).toMatchObject({ status: "FAILED", attempts: 1, orderId: null });
    expect((await row(evt.id))!.error).toMatch(/no pricing snapshot/);
    expect(await db.order.count({ where: { cartId } })).toBe(0);

    // whatever went wrong is fixed; the event is still on the row, so the replay needs no Stripe
    await db.cart.update({ where: { id: cartId }, data: { pricingSnapshot: snapshot ?? Prisma.DbNull } });

    await runStripeEventMaintenance();
    const armed = await jobFor(evt.id);
    expect(armed).toMatchObject({ type: "STRIPE_EVENT_REPROCESS", status: "PENDING", maxAttempts: 3 });
    expect(armed!.payload).toMatchObject({ eventId: evt.id });
    // the claim moved the row out of the state the scan searches
    expect((await row(evt.id))!.status).toBe("RECEIVED");

    // a second scan must not re-arm it: enqueue()'s unique upsert would reset the attempts and the
    // backoff runJobs owns (src/server/jobs/scan.ts), so the sentinel below has to survive
    await db.job.update({ where: { id: armed!.id }, data: { attempts: 2, lastError: "sentinel" } });
    await runStripeEventMaintenance();
    const untouched = await jobFor(evt.id);
    expect(untouched).toMatchObject({ id: armed!.id, attempts: 2, lastError: "sentinel", status: "PENDING" });

    await db.job.update({ where: { id: armed!.id }, data: { attempts: 0, lastError: null } });
    expect(await drain(armed!.id)).toEqual({ processed: 1, failed: 0 });

    const order = await db.order.findUniqueOrThrow({ where: { cartId } });
    expect(order.financialStatus).toBe("PAID");
    expect(await row(evt.id)).toMatchObject({ status: "PROCESSED", orderId: order.id, attempts: 2 });
    expect((await row(evt.id))!.processedAt).not.toBeNull();
    expect((await jobFor(evt.id))!.status).toBe("SUCCEEDED");
  });

  it("recovers a row the route recorded and then died before processing", async () => {
    const { cartId, paymentIntentId } = await paidCart();
    const id = `evt_stale_${Date.now().toString(36)}`;
    eventIds.push(id);
    const payload = event("payment_intent.succeeded", fake.succeed(paymentIntentId));
    // exactly what route.ts:28 writes before it dispatches — and then nothing, because the function
    // was killed between the create and the update
    await db.stripeWebhookEvent.create({
      data: {
        id,
        type: payload.type,
        livemode: false,
        payload: JSON.parse(JSON.stringify(payload)),
        storeId: ctx.store.id,
        status: "RECEIVED",
        receivedAt: new Date(Date.now() - 20 * 60_000),
      },
    });

    await runStripeEventMaintenance();
    const armed = await jobFor(id);
    expect(armed).toMatchObject({ type: "STRIPE_EVENT_REPROCESS", status: "PENDING" });

    expect(await drain(armed!.id)).toEqual({ processed: 1, failed: 0 });
    expect(await row(id)).toMatchObject({ status: "PROCESSED" });
    expect(await db.order.count({ where: { cartId } })).toBe(1);
  });

  it("leaves a row past the attempt cap or past the window alone, and names the dead one once", async () => {
    const dead = `evt_dead_${Date.now().toString(36)}`;
    const old = `evt_old_${Date.now().toString(36)}`;
    eventIds.push(dead, old);
    const payload = { id: "pi_never", object: "payment_intent", metadata: {} };
    await db.stripeWebhookEvent.createMany({
      data: [
        { id: dead, type: "payment_intent.succeeded", livemode: false, payload, storeId: ctx.store.id, status: "FAILED", attempts: STRIPE_EVENT_MAX_ATTEMPTS, error: "boom" },
        {
          id: old,
          type: "payment_intent.succeeded",
          livemode: false,
          payload,
          storeId: ctx.store.id,
          status: "FAILED",
          attempts: 1,
          receivedAt: new Date(Date.now() - (STRIPE_EVENT_REPROCESS_DAYS + 5) * 86_400_000),
        },
      ],
    });

    await runStripeEventMaintenance();
    expect(await jobFor(dead)).toBeNull();
    expect(await jobFor(old)).toBeNull();
    expect(await row(dead)).toMatchObject({ status: "FAILED", attempts: STRIPE_EVENT_MAX_ATTEMPTS });
    expect(await row(old)).toMatchObject({ status: "FAILED", attempts: 1 });

    // the row is dead; the merchant's activity log is the only place that can say so
    const alerts = () => db.event.findMany({ where: { storeId: ctx.store.id, subjectType: "STORE", action: "stripe_event_failed" } });
    const first = await alerts();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ criticalAlert: true });
    expect(first[0].message).toContain(dead);

    // and says so once, however often the cron runs
    await runStripeEventMaintenance();
    expect(await alerts()).toHaveLength(1);
  });

  it("says nothing about a row whose job still has a retry coming", async () => {
    // The row's own `attempts` counts dispatches, not queue attempts: a job that failed twice is
    // back at PENDING with a backoff and will try again inside the same drain the cron is about to
    // run. "Will not be retried" would be false, and the dedupe means it would never be corrected.
    const waiting = `evt_waiting_${Date.now().toString(36)}`;
    eventIds.push(waiting);
    await db.stripeWebhookEvent.create({
      data: { id: waiting, type: "payment_intent.succeeded", livemode: false, payload: { id: "pi_never", object: "payment_intent", metadata: {} }, storeId: ctx.store.id, status: "FAILED", attempts: STRIPE_EVENT_MAX_ATTEMPTS, error: "boom" },
    });
    await db.job.create({
      data: {
        type: "STRIPE_EVENT_REPROCESS",
        payload: { eventId: waiting },
        uniqueKey: `stripe-event:${waiting}`,
        storeId: ctx.store.id,
        status: "PENDING",
        attempts: 2,
        maxAttempts: 3,
        runAt: new Date(Date.now() + 60_000),
      },
    });

    const alertsFor = (id: string) => db.event.findMany({ where: { storeId: ctx.store.id, subjectType: "STORE", action: "stripe_event_failed", message: { contains: id } } });
    expect(await runStripeEventMaintenance()).toMatchObject({ deadLettered: 0 });
    expect(await alertsFor(waiting)).toHaveLength(0);

    // the job gives up; now there is nothing left to wait for and the merchant is told
    await db.job.update({ where: { uniqueKey: `stripe-event:${waiting}` }, data: { status: "FAILED", finishedAt: new Date() } });
    expect(await runStripeEventMaintenance()).toMatchObject({ deadLettered: 1 });
    expect(await alertsFor(waiting)).toHaveLength(1);
  });

  it("finds the store of a dead dispute event, which carries no metadata of ours", async () => {
    // route.ts fills StripeWebhookEvent.storeId from metadata.storeId. A Stripe-built Dispute object
    // has the merchant's own metadata map, which is empty — so without resolving the store from the
    // charge, the one event family this wave added could never reach a store's activity log.
    const { order, paymentIntentId, amount } = await disputedOrder();
    const id = `evt_dispute_dead_${Date.now().toString(36)}`;
    eventIds.push(id);
    const payload = event("charge.dispute.created", fake.dispute({ paymentIntentId, amount }));
    await db.stripeWebhookEvent.create({
      data: { id, type: payload.type, livemode: false, payload: JSON.parse(JSON.stringify(payload)), storeId: null, status: "FAILED", attempts: STRIPE_EVENT_MAX_ATTEMPTS, error: "boom" },
    });

    expect(await runStripeEventMaintenance()).toMatchObject({ deadLettered: 1 });
    const alert = await db.event.findFirstOrThrow({ where: { storeId: ctx.store.id, subjectType: "STORE", action: "stripe_event_failed", message: { contains: id } } });
    expect(alert.criticalAlert).toBe(true);
    // and the row now names the store, so nothing has to work it out again
    expect((await row(id))!.storeId).toBe(ctx.store.id);
    expect(order.storeId).toBe(ctx.store.id);
  });
});
