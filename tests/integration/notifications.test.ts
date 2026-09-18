import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The six notifications the settings screen used to advertise as "Not sent yet", and the one
 * customer they must never reach.
 *
 * Four of them are delivery progress — in transit, out for delivery, delivered, picked up — which
 * `addFulfillmentEvent` has always recorded and never announced; the other two are the welcome email
 * a new storefront account gets and the staff alert for a card declined at checkout. What is proved
 * here is the whole chain each one needs: the job the write arms, the payload `prepare()` understands,
 * the template that renders, the delivery log row, and the file the dev transport writes.
 *
 * The last group is the hand-off from the redaction item: a customer whose personal data was erased
 * keeps `Order.email` (it is the store's record of the sale), so every order mailer would still write
 * to them. `prepare()` answers SUPPRESSED for them instead, and one case per family pins it.
 */

/** The storefront request the welcome test arrives on: a Host header is all `storeForRequestHost` reads. */
const request = vi.hoisted(() => ({ host: "" as string }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(request.host ? { host: request.host } : {}),
  cookies: async () => ({ get: () => undefined }),
}));

/** Better Auth needs a real session store; only who is signed in matters here. */
const signedIn = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; emailVerified: boolean } }));
vi.mock("@/server/auth", () => ({
  auth: { api: { getSession: async () => (signedIn.user ? { user: signedIn.user } : null), signOut: async () => ({ success: true }) } },
}));

/** getStoreByHandle/getStoreByDomain are "use cache" functions, which throw outside Next. */
const storesByHandle = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/server/modules/stores", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStoreByHandle: async (handle: string) => storesByHandle.get(handle) ?? null,
  getStoreByDomain: async () => null,
}));

import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { DEV_MAIL_DIR } from "@/server/email";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { addFulfillmentEvent, createFulfillment, createRefund } from "@/server/modules/orders/operations";
import { redactCustomer } from "@/server/modules/customers";
import { issueGiftCard } from "@/server/modules/gift-cards";
import { resendGiftCard } from "@/server/modules/gift-cards/admin";
import { getStorefrontCustomer } from "@/server/modules/customer-accounts/session";
import { handleStripeEvent } from "@/server/modules/checkout";
import { defaultSubject, REASON_CUSTOMER_REDACTED, REASON_DISABLED, renderNotificationPreview, saveNotificationTemplate, sendNotification } from "@/server/modules/notifications";
import { kindFromSlug, notificationInfo, notificationSlug, SENDABLE_KINDS } from "@/server/modules/notifications/catalog";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Every address this file mails, and no address any other writer of .data/mail uses. */
const OURS = new RegExp(`^notify-${run}-[a-z0-9-]+@example\\.com$`);
const address = (who: string) => `notify-${run}-${who}@example.com`;
/** Read before anything is sent, so the sweep need not read the whole directory. */
const startedAt = Date.now() - 1;

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** A store of its own for the account-welcome case: its host is what the request arrives on. */
let accounts: Awaited<ReturnType<typeof createTestStore>>;
let accountsHandle = "";
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Notifications");
  accounts = await createTestStore("Notification accounts");
  const org = await db.organization.findUniqueOrThrow({ where: { id: accounts.store.id }, select: { slug: true } });
  accountsHandle = org.slug;
  storesByHandle.set(accountsHandle, accounts.store);
  registerAllJobHandlers();
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, accounts.store.id] } } });
  await db.user.deleteMany({ where: { email: { startsWith: `notify-${run}-` } } });
  await ctx.cleanup();
  await accounts.cleanup();
  const stores = new Set([ctx.store.email, accounts.store.email]);
  sweepDevMail(startedAt, (to) => to.some((a) => OURS.test(a) || stores.has(a)));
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
/** A single-variant product with stock at the test store's location. */
async function makeVariant(title = `Item ${++n}`) {
  const { id } = await saveProduct(storeId(), null, productInput({ title, variants: [variant({ inventory: [{ locationId: ctx.location.id, available: 10 }] })] }));
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

const postal = {
  firstName: "Test",
  lastName: "Buyer",
  company: null,
  address1: "1 Main St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: "United States",
  countryCode: "US",
  zip: "62701",
  phone: null,
};

const line = (v: Variant, quantity: number): PlaceOrderLine => ({
  key: v.id,
  variantId: v.id,
  productId: v.productId,
  title: v.product.title,
  variantTitle: null,
  sku: v.sku,
  vendor: v.product.vendor,
  imageUrl: null,
  quantity,
  unitPrice: v.price,
  discountedTotal: v.price * quantity,
  taxable: true,
  requiresShipping: true,
  weightGrams: 200,
  inventoryItemId: v.inventoryItemId,
  tracked: v.inventoryItem.tracked,
  inventoryPolicy: v.inventoryPolicy,
});

function orderInput(email: string, lines: PlaceOrderLine[], paid: boolean): PlaceOrderInput {
  return {
    storeId: storeId(),
    lines,
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: postal,
    billingAddress: postal,
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: paid ? { kind: "paid", gatewayName: "Manual" } : { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: paid,
  };
}

/** A placed order with one unit on it, and the fulfillment that ships it. */
async function shippedOrder(who: string, opts: { paid?: boolean } = {}) {
  const v = await makeVariant();
  const email = address(who);
  const placed = await db.$transaction((tx) => placeOrder(tx, orderInput(email, [line(v, 1)], opts.paid ?? false)), { timeout: 60_000 });
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId: placed.orderId, status: { in: ["OPEN", "IN_PROGRESS"] } }, include: { lineItems: true } });
  const fulfillment = await createFulfillment(
    storeId(),
    placed.orderId,
    { fulfillmentOrderId: fo.id, lines: fo.lineItems.map((l) => ({ fulfillmentOrderLineItemId: l.id, quantity: l.remainingQuantity })), tracking: { company: "UPS", number: `1Z${run}` }, notifyCustomer: false },
    null,
  );
  return { orderId: placed.orderId, name: placed.name, fulfillmentId: fulfillment.id, email };
}

// ───────────── readers ─────────────

/** Emails the file transport wrote since `since`, newest first. */
const mailSince = (since: number) =>
  readdirSync(DEV_MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()
    .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string });

const mailTo = (since: number, to: string) => mailSince(since).filter((m) => m.to.includes(to));

const emailJobs = (kind: string) =>
  db.job.findMany({ where: { type: "SEND_EMAIL", payload: { path: ["kind"], equals: kind } }, orderBy: { createdAt: "asc" } });

const deliveries = (kind: string, store = storeId()) => db.notificationDelivery.findMany({ where: { storeId: store, kind: kind as never }, orderBy: { createdAt: "asc" } });

/**
 * Drain exactly one job. runJobs() claims across the whole database, so everything else is parked
 * two days out (past any session offset) first, RUNNING rows included — its stale-job recovery
 * would otherwise claim those too.
 */
async function drainOnly(jobId: string) {
  const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { not: jobId } }, select: { id: true, runAt: true } });
  await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
  try {
    return await runJobs({ maxJobs: 5, budgetMs: 15_000 });
  } finally {
    for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
  }
}

/**
 * The email key for the `nth` (oldest first) event recording `status` on this fulfillment.
 *
 * The key names the `FulfillmentEvent` row the send was armed by, not the status: a status the
 * fulfillment is already in claims no change and arms nothing, while marking a status again after a
 * genuine change is a second piece of news and arms a second email. A key that named the status
 * could only ever mean the first of those.
 */
async function deliveryKey(fulfillmentId: string, status: string, nth = 0) {
  const events = await db.fulfillmentEvent.findMany({ where: { fulfillmentId, status: status as never }, orderBy: [{ happenedAt: "asc" }, { id: "asc" }], select: { id: true } });
  return events[nth] ? `delivery-update:${events[nth].id}` : `delivery-update:no-such-event`;
}

/** The one SEND_EMAIL job of `kind` this test armed, drained. */
async function drainEmail(kind: string, uniqueKey: string) {
  const job = await db.job.findUniqueOrThrow({ where: { uniqueKey }, select: { id: true, payload: true } });
  expect((job.payload as { kind: string }).kind).toBe(kind);
  expect((await drainOnly(job.id)).processed).toBe(1);
  return job;
}

// ───────────── the four delivery-progress emails ─────────────

describe("delivery progress", () => {
  it("is announced when the merchant asks for it, and logged on the order", async () => {
    const order = await shippedOrder("delivered");
    const since = Date.now() - 1;
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "DELIVERED", true, null);
    await drainEmail("DELIVERED", await deliveryKey(order.fulfillmentId, "DELIVERED"));

    const delivery = await db.notificationDelivery.findFirstOrThrow({ where: { orderId: order.orderId, kind: "DELIVERED" } });
    expect([delivery.status, delivery.recipient, delivery.orderId]).toEqual(["SENT", order.email, order.orderId]);
    const mail = mailTo(since, order.email);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe(`Order ${order.name} was delivered`);

    const timeline = await db.event.findMany({ where: { subjectType: "ORDER", subjectId: order.orderId, action: "notification_sent" } });
    expect(timeline.map((e) => e.message)).toContain(`Delivered email was sent to ${order.email}`);
  });

  it("says nothing when the merchant does not ask for it", async () => {
    const order = await shippedOrder("quiet");
    const since = Date.now() - 1;
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "DELIVERED", false, null);
    expect(await db.job.findUnique({ where: { uniqueKey: await deliveryKey(order.fulfillmentId, "DELIVERED") } })).toBeNull();
    expect(await db.notificationDelivery.count({ where: { orderId: order.orderId } })).toBe(0);
    expect(mailTo(since, order.email)).toHaveLength(0);
    // the status itself is still recorded: the email is the only thing `notify` decides
    expect((await db.fulfillment.findUniqueOrThrow({ where: { id: order.fulfillmentId } })).displayStatus).toBe("DELIVERED");
  });

  it("is suppressed with a reason when the store turned that email off", async () => {
    await saveNotificationTemplate(storeId(), { kind: "DELIVERED", enabled: false, subject: "", intro: "" }, { kind: "user", id: "u", name: "Staff" });
    try {
      const order = await shippedOrder("off");
      const since = Date.now() - 1;
      await addFulfillmentEvent(storeId(), order.fulfillmentId, "DELIVERED", true, null);
      await drainEmail("DELIVERED", await deliveryKey(order.fulfillmentId, "DELIVERED"));
      const row = await db.notificationDelivery.findFirstOrThrow({ where: { orderId: order.orderId, kind: "DELIVERED" } });
      expect([row.status, row.error]).toEqual(["SUPPRESSED", REASON_DISABLED]);
      expect(mailTo(since, order.email)).toHaveLength(0);
    } finally {
      await db.notificationTemplate.deleteMany({ where: { storeId: storeId(), kind: "DELIVERED" } });
    }
  });

  it("sends its own email for each status the admin offers, and none for the two it does not", async () => {
    const order = await shippedOrder("progress");
    const since = Date.now() - 1;
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "IN_TRANSIT", true, null);
    await drainEmail("SHIPPING_UPDATE", await deliveryKey(order.fulfillmentId, "IN_TRANSIT"));
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "OUT_FOR_DELIVERY", true, null);
    await drainEmail("OUT_FOR_DELIVERY", await deliveryKey(order.fulfillmentId, "OUT_FOR_DELIVERY"));
    // an attempted delivery has no email of its own, so asking to notify about one sends nothing
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "ATTEMPTED_DELIVERY", true, null);
    expect(await db.job.findUnique({ where: { uniqueKey: await deliveryKey(order.fulfillmentId, "ATTEMPTED_DELIVERY") } })).toBeNull();

    const rows = await db.notificationDelivery.findMany({ where: { orderId: order.orderId }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.kind, r.status])).toEqual([
      ["SHIPPING_UPDATE", "SENT"],
      ["OUT_FOR_DELIVERY", "SENT"],
    ]);
    const mail = mailTo(since, order.email);
    expect(mail.map((m) => m.subject).sort()).toEqual([`An update on order ${order.name}`, `Order ${order.name} is out for delivery`].sort());
    // the tracking number the fulfillment carries is in the mail, as the shipping confirmation's is
    expect(mail[0].html).toContain(`1Z${run}`);
  });

  it("sends once when the same status is recorded twice in a row", async () => {
    const order = await shippedOrder("twice");
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "DELIVERED", true, null);
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "DELIVERED", true, null);
    // the second mark changed nothing about the parcel, so it armed nothing: one job, keyed on the
    // event that did change something
    const armed = (await emailJobs("DELIVERED")).filter((j) => (j.payload as { fulfillmentId?: string }).fulfillmentId === order.fulfillmentId);
    expect(armed).toHaveLength(1);
    expect(armed[0].uniqueKey).toBe(await deliveryKey(order.fulfillmentId, "DELIVERED"));
    await drainEmail("DELIVERED", await deliveryKey(order.fulfillmentId, "DELIVERED"));
    expect(await db.notificationDelivery.count({ where: { orderId: order.orderId, kind: "DELIVERED" } })).toBe(1);
  });

  /**
   * The other half of that promise, and the reason the key names an event row rather than a status:
   * a parcel that went out for delivery and came back to the depot is "in transit" a second time,
   * which is news the buyer is owed. A key like `…:<fulfillmentId>:IN_TRANSIT` could never be armed
   * again, so the checkbox was honoured by doing nothing at all — no job, no delivery row, no error.
   */
  it("sends again when a status the parcel had already left is recorded a second time", async () => {
    const order = await shippedOrder("redepot");
    const since = Date.now() - 1;
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "IN_TRANSIT", true, null);
    await drainEmail("SHIPPING_UPDATE", await deliveryKey(order.fulfillmentId, "IN_TRANSIT"));
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "OUT_FOR_DELIVERY", true, null);
    await drainEmail("OUT_FOR_DELIVERY", await deliveryKey(order.fulfillmentId, "OUT_FOR_DELIVERY"));

    await addFulfillmentEvent(storeId(), order.fulfillmentId, "IN_TRANSIT", true, null);
    const second = await deliveryKey(order.fulfillmentId, "IN_TRANSIT", 1);
    expect(second).not.toBe(await deliveryKey(order.fulfillmentId, "IN_TRANSIT"));
    await drainEmail("SHIPPING_UPDATE", second);

    expect(await db.notificationDelivery.count({ where: { orderId: order.orderId, kind: "SHIPPING_UPDATE" } })).toBe(2);
    expect(mailTo(since, order.email).filter((m) => m.subject === `An update on order ${order.name}`)).toHaveLength(2);
    expect((await db.fulfillment.findUniqueOrThrow({ where: { id: order.fulfillmentId } })).displayStatus).toBe("IN_TRANSIT");
  });

  it("tells a pickup customer their order was collected", async () => {
    const order = await shippedOrder("pickup");
    const since = Date.now() - 1;
    await addFulfillmentEvent(storeId(), order.fulfillmentId, "PICKED_UP", true, null);
    await drainEmail("PICKED_UP", await deliveryKey(order.fulfillmentId, "PICKED_UP"));
    const row = await db.notificationDelivery.findFirstOrThrow({ where: { orderId: order.orderId, kind: "PICKED_UP" } });
    expect([row.status, row.recipient]).toEqual(["SENT", order.email]);
    expect(mailTo(since, order.email)[0].subject).toBe(`Thanks for collecting order ${order.name}`);
  });
});

// ───────────── a redacted customer is never mailed about their old orders ─────────────

describe("a customer whose personal data was redacted", () => {
  /** A paid order of a customer who is then erased. The order keeps its own email, as it must. */
  async function redactedOrder(who: string) {
    const order = await shippedOrder(who, { paid: true });
    const row = await db.order.findUniqueOrThrow({ where: { id: order.orderId }, select: { customerId: true } });
    expect(row.customerId).not.toBeNull();
    await redactCustomer(storeId(), row.customerId!, null);
    return order;
  }

  it("is not sent the confirmation, shipping or delivery-progress email for one", async () => {
    const order = await redactedOrder("erased");
    // the address the order was placed with is still on the order — that is what makes this a guard
    expect((await db.order.findUniqueOrThrow({ where: { id: order.orderId }, select: { email: true } })).email).toBe(order.email);

    for (const payload of [
      { kind: "ORDER_CONFIRMATION" as const, orderId: order.orderId },
      { kind: "ORDER_CANCELLED" as const, orderId: order.orderId },
      { kind: "SHIPPING_CONFIRMATION" as const, orderId: order.orderId, fulfillmentId: order.fulfillmentId },
      { kind: "DELIVERED" as const, orderId: order.orderId, fulfillmentId: order.fulfillmentId },
    ]) {
      const result = await sendNotification(payload, null);
      expect([payload.kind, result?.status, result?.reason]).toEqual([payload.kind, "SUPPRESSED", REASON_CUSTOMER_REDACTED]);
    }
  });

  it("is not sent the refund email either", async () => {
    const order = await redactedOrder("refunded");
    const refundId = randomUUID();
    await createRefund(storeId(), order.orderId, { amount: 500, notifyCustomer: false, idempotencyKey: refundId }, null);
    const result = await sendNotification({ kind: "ORDER_REFUND", orderId: order.orderId, refundId }, null);
    expect([result?.status, result?.reason]).toEqual(["SUPPRESSED", REASON_CUSTOMER_REDACTED]);
  });

  it("does not stop the staff email about the same order", async () => {
    const order = await redactedOrder("staff-side");
    const result = await sendNotification({ kind: "STAFF_NEW_ORDER", orderId: order.orderId }, null);
    // it goes to the store, not to the person who was erased
    expect(result?.status).toBe("SENT");
  });

  /**
   * The gift card is the one mailer whose recipient is not the customer, and the only one that can
   * still resolve to `Order.email` — the address the erasure deliberately keeps. Its own address
   * chain (`to` → `recipientEmail` → customer → order) walked straight to it, so a card bought with
   * a redacted customer's order could be emailed to them, in a store whose redaction dialog promises
   * that no email from it can reach them. Both ways in are closed: the send suppresses, and the
   * merchant's "resend" refuses to fall through to that address rather than doing it quietly.
   */
  it("is not sent a gift card that falls back to the address on their order", async () => {
    const order = await shippedOrder("gift-erased", { paid: true });
    const row = await db.order.findUniqueOrThrow({ where: { id: order.orderId }, select: { customerId: true } });
    const { giftCard } = await issueGiftCard(db, storeId(), { initialValue: 2500, customerId: row.customerId }, { orderId: order.orderId });
    await redactCustomer(storeId(), row.customerId!, null);

    const result = await sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, null);
    expect([result?.status, result?.reason]).toEqual(["SUPPRESSED", REASON_CUSTOMER_REDACTED]);
    await expect(resendGiftCard(storeId(), giftCard.id, null, null)).rejects.toThrow(/Enter an email/);
    // and typing that same address by hand does not get around it
    await expect(sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id, to: order.email }, null)).resolves.toMatchObject({ status: "SUPPRESSED", reason: REASON_CUSTOMER_REDACTED });
  });

  it("does not stop a gift card they bought for somebody else", async () => {
    const order = await shippedOrder("gift-third-party", { paid: true });
    const row = await db.order.findUniqueOrThrow({ where: { id: order.orderId }, select: { customerId: true } });
    const recipient = address("gift-recipient");
    const { giftCard } = await issueGiftCard(db, storeId(), { initialValue: 2500, customerId: row.customerId, recipientEmail: recipient }, { orderId: order.orderId });
    await redactCustomer(storeId(), row.customerId!, null);

    const since = Date.now() - 1;
    // the erasure is the buyer's, and the person it was bought for never asked for anything
    expect((await sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, null))?.status).toBe("SENT");
    expect(mailTo(since, recipient)).toHaveLength(1);
    expect(mailTo(since, order.email)).toHaveLength(0);
  });
});

// ───────────── the staff alert for a declined card ─────────────

describe("a card declined at checkout", () => {
  async function failingCheckout(who: string) {
    const staff = address("staff");
    await db.store.update({ where: { id: storeId() }, data: { checkoutSettings: { staffNotificationEmails: [staff] } } });
    const v = await makeVariant();
    const paymentIntentId = `pi_${run}_${who}`;
    const cart = await db.cart.create({
      data: { storeId: storeId(), currencyCode: "USD", email: address(who), stripePaymentIntentId: paymentIntentId, subtotalAmount: v.price, totalAmount: v.price },
    });
    await db.cartLine.create({ data: { storeId: storeId(), cartId: cart.id, variantId: v.id, quantity: 1 } });
    return { cartId: cart.id, paymentIntentId, staff };
  }

  const failedEvent = (cartId: string, paymentIntentId: string, id: string) => ({
    id,
    type: "payment_intent.payment_failed",
    data: {
      object: {
        id: paymentIntentId,
        object: "payment_intent",
        status: "requires_payment_method",
        metadata: { cartId, storeId: storeId() },
        last_payment_error: { message: "Your card was declined." },
      },
    },
  });

  it("reaches the store's staff notification recipients", async () => {
    const { cartId, paymentIntentId, staff } = await failingCheckout("declined");
    const since = Date.now() - 1;
    const eventId = `evt_${run}_1`;
    expect(await handleStripeEvent(failedEvent(cartId, paymentIntentId, eventId) as never)).toMatchObject({ status: "PROCESSED" });
    await drainEmail("STAFF_PAYMENT_FAILED", `staff-payment-failed:${eventId}`);

    const row = await db.notificationDelivery.findFirstOrThrow({ where: { cartId, kind: "STAFF_PAYMENT_FAILED" } });
    expect([row.status, row.recipient, row.cartId]).toEqual(["SENT", staff, cartId]);
    const mail = mailTo(since, staff);
    expect(mail).toHaveLength(1);
    expect(mail[0].html).toContain(address("declined"));
  });

  it("is sent once however often Stripe redelivers the event", async () => {
    const { cartId, paymentIntentId } = await failingCheckout("redelivered");
    const eventId = `evt_${run}_2`;
    await handleStripeEvent(failedEvent(cartId, paymentIntentId, eventId) as never);
    await handleStripeEvent(failedEvent(cartId, paymentIntentId, eventId) as never);
    const jobs = (await emailJobs("STAFF_PAYMENT_FAILED")).filter((j) => j.uniqueKey === `staff-payment-failed:${eventId}`);
    expect(jobs).toHaveLength(1);
    await drainOnly(jobs[0].id);
    expect(await db.notificationDelivery.count({ where: { cartId, kind: "STAFF_PAYMENT_FAILED" } })).toBe(1);
  });

  /**
   * A second card, declined on the same checkout. A declined intent returns to
   * `requires_payment_method` and `startPayment` reuses it, so both declines carry the same
   * `pi.id` and only the Stripe event id tells them apart — which is why the key is the event's.
   * Keyed on the intent, the merchant heard about the first decline and never about any other.
   */
  it("is sent again for a second decline on the same intent", async () => {
    const { cartId, paymentIntentId, staff } = await failingCheckout("twice-declined");
    const since = Date.now() - 1;
    for (const nth of [3, 4]) {
      const eventId = `evt_${run}_${nth}`;
      expect(await handleStripeEvent(failedEvent(cartId, paymentIntentId, eventId) as never)).toMatchObject({ status: "PROCESSED" });
      await drainEmail("STAFF_PAYMENT_FAILED", `staff-payment-failed:${eventId}`);
    }
    expect(await db.notificationDelivery.count({ where: { cartId, kind: "STAFF_PAYMENT_FAILED" } })).toBe(2);
    expect(mailTo(since, staff)).toHaveLength(2);
  });
});

// ───────────── the welcome email a new account gets ─────────────

describe("a customer account created on the storefront", () => {
  it("is welcomed once, and not again on the next sign-in", async () => {
    const email = address("welcome");
    const user = await db.user.create({
      data: { id: `nw-${run}`, name: "Ada Lovelace", email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      select: { id: true },
    });
    request.host = `${accountsHandle}.localhost:3000`;
    signedIn.user = { id: user.id, email, name: "Ada Lovelace", emailVerified: true };
    const since = Date.now() - 1;

    const customer = await getStorefrontCustomer(accounts.store.id);
    expect(customer?.email).toBe(email);
    await drainEmail("CUSTOMER_WELCOME", `customer-welcome:${customer!.id}`);

    const rows = await deliveries("CUSTOMER_WELCOME", accounts.store.id);
    expect(rows.map((r) => [r.status, r.recipient, r.customerId])).toEqual([["SENT", email, customer!.id]]);
    expect(mailTo(since, email)).toHaveLength(1);

    // signing in again finds the same customer, so nothing is armed a second time
    await getStorefrontCustomer(accounts.store.id);
    expect((await emailJobs("CUSTOMER_WELCOME")).filter((j) => j.uniqueKey === `customer-welcome:${customer!.id}`)).toHaveLength(1);
    expect(await deliveries("CUSTOMER_WELCOME", accounts.store.id)).toHaveLength(1);

    request.host = "";
    signedIn.user = null;
  });
});

// ───────────── the settings editor can be opened for every one of them ─────────────

const NEW_KINDS = ["SHIPPING_UPDATE", "OUT_FOR_DELIVERY", "DELIVERED", "PICKED_UP", "CUSTOMER_WELCOME", "STAFF_PAYMENT_FAILED"] as const;

describe("the notification catalog", () => {
  it("lists the six kinds that were 'Not sent yet' as sendable", () => {
    for (const kind of NEW_KINDS) expect(SENDABLE_KINDS as readonly string[]).toContain(kind);
    // and the slug the settings URL uses resolves back, which is what opens the editor at all
    for (const kind of NEW_KINDS) expect(kindFromSlug(notificationSlug(kind))).toBe(kind);
  });

  it("gives each of them an editable subject and a preview that renders", async () => {
    for (const kind of NEW_KINDS) {
      const info = notificationInfo(kind);
      expect([kind, info.sent, info.description]).toEqual([kind, true, expect.not.stringContaining("Not sent yet")]);
      // the editor's preview is the real template with sample data: a kind whose sample or template
      // is missing throws here, which is exactly how the six used to be unopenable
      const preview = await renderNotificationPreview(storeId(), kind, { subject: "", intro: "A note from us." });
      expect(preview.subject).toBe(defaultSubject(kind, { shop_name: ctx.store.name, order_name: "#1001", total: "$61.00" }));
      expect(preview.html).toContain("A note from us.");
    }
  });
});
