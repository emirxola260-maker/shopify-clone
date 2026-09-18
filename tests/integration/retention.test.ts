import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * What the database is allowed to forget, against the real database.
 *
 * Four tables had no delete path of any kind before this file — `StorefrontEvent` (two writers, one
 * row per page view), `Job`, `NotificationDelivery` and `StripeWebhookEvent` — and abandoned carts
 * stayed `ACTIVE` forever because `JobType.CART_CLEANUP` had an enum value and no handler. The
 * sweep is therefore the only thing standing between a year of traffic and a full disk.
 *
 * Three things this file exists to pin, beyond "old rows go":
 *
 * 1. **`Event` is swept by nothing.** It is the merchant-visible timeline behind the activity log
 *    and the order, customer and gift-card histories. A later pass that adds it to the sweep by
 *    analogy with `StorefrontEvent` fails here, twice: once against a row, once against the source
 *    of the sweep itself.
 * 2. **Ages are compared in UTC.** Every DateTime column holds naive UTC while this dev database's
 *    session runs in Europe/Istanbul, three hours ahead, so a bare `now()` in the delete would read
 *    those columns through the session zone and take rows up to three hours before their time (or,
 *    west of UTC, leave them three hours past it). Every threshold below is probed with a row
 *    inside that band on each side, so a bare `now()` cannot pass — see `band` for the arithmetic.
 * 3. **A cart is not just rows.** It can be the record of an order, a live recovery link in mail
 *    already delivered, an in-flight payment the Stripe webhook resolves by cart, money held off a
 *    gift card, or stock held off a shelf. Each of those carts survives its own case here.
 *
 * The sweeps are deliberately platform-wide (like `runWebhookMaintenance`), so every assertion is
 * about rows this file created by id, never about a count of the whole table.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { maintenanceTasks } from "@/server/maintenance/tasks";
import {
  ABANDONED_CART_RETENTION_DAYS,
  CART_PAYMENT_GRACE_DAYS,
  CART_RECOVERY_LINK_DAYS,
  JOB_FAILED_RETENTION_DAYS,
  JOB_SUCCEEDED_RETENTION_DAYS,
  NOTIFICATION_DELIVERY_RETENTION_DAYS,
  STOREFRONT_EVENT_RETENTION_DAYS,
  STRIPE_WEBHOOK_EVENT_RETENTION_DAYS,
  runCartCleanup,
  runRetentionSweep,
} from "@/server/modules/maintenance/retention";
import { placeOrder, type PlaceOrderInput } from "@/server/modules/orders/place";
import { saveProduct } from "@/server/modules/products";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

const DAY = 86_400_000;

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
/** one clock for the whole file, handed to every sweep, so ages are exact */
const now = new Date();
/** the store's only variant, for cart lines and inventory reservations */
let variantId = "";
let inventoryItemId = "";
/** everything this file enqueues is platform-wide (storeId null), so it is cleaned up by time */
const startedAt = new Date(Date.now() - 1000);

/**
 * Half the distance between the session's zone and UTC, or an hour, whichever is larger.
 *
 * A row this far on the young side of a threshold must survive and one this far on the old side
 * must go. Under a bare `now()` in the delete — a `timestamptz` compared against a naive-UTC
 * `timestamp` column — the column is read as local time, which moves the effective threshold by the
 * whole zone offset: east of UTC the young probe is deleted, west of it the old probe is kept. A
 * session that really is on UTC cannot tell the two implementations apart, which is why the first
 * case below asserts this one is not.
 */
let band = 3_600_000;

const ago = (days: number, shiftMs = 0) => new Date(now.getTime() - days * DAY + shiftMs);
/** older than the threshold by the zone band: must be swept */
const justOver = (days: number) => ago(days, -band);
/** younger than the threshold by the zone band: must survive */
const justUnder = (days: number) => ago(days, +band);

// ───────────── fixtures ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 1500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "CONTINUE",
  tracked: false,
  requiresShipping: true,
  weightGrams: 100,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Retention sample",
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

const storefrontEvent = (occurredAt: Date) =>
  db.storefrontEvent.create({ data: { storeId: storeId(), type: "PAGE_VIEW", visitorId: `v-${randomUUID().slice(0, 8)}`, occurredAt }, select: { id: true } });

const job = (status: "SUCCEEDED" | "FAILED" | "PENDING", finishedAt: Date | null) =>
  db.job.create({ data: { storeId: storeId(), type: "EXPORT_CSV", payload: {}, status, finishedAt }, select: { id: true } });

const delivery = (createdAt: Date) =>
  db.notificationDelivery.create({
    data: { storeId: storeId(), kind: "ORDER_CONFIRMATION", recipient: "buyer@example.com", subject: "Your order", status: "SENT", createdAt },
    select: { id: true },
  });

const stripeEvent = (status: "PROCESSED" | "RECEIVED" | "FAILED" | "IGNORED", receivedAt: Date) =>
  db.stripeWebhookEvent.create({
    data: { id: `evt_ret_${randomUUID().slice(0, 12)}`, storeId: storeId(), type: "payment_intent.succeeded", livemode: false, payload: {}, status, receivedAt, processedAt: receivedAt },
    select: { id: true },
  });

const timelineEvent = (createdAt: Date) =>
  db.event.create({
    data: { storeId: storeId(), subjectType: "ORDER", subjectId: randomUUID(), action: "order_placed", message: "Order was placed", createdAt },
    select: { id: true },
  });

/** The unchecked half of the create input: every case below sets foreign keys, not nested writes. */
type CartOver = Partial<Prisma.CartUncheckedCreateInput>;

/** An abandoned cart with one line, as old as `days`, plus whatever the case needs on top. */
async function cart(days: number, over: CartOver = {}) {
  const row = await db.cart.create({
    data: { storeId: storeId(), currencyCode: "USD", status: "ACTIVE", lastActivityAt: ago(days), recoveryEmailState: "NOT_SENT", ...over },
    select: { id: true },
  });
  const line = await db.cartLine.create({ data: { storeId: storeId(), cartId: row.id, variantId, quantity: 1 }, select: { id: true } });
  return { id: row.id, lineId: line.id };
}

const liveCartIds = async (ids: string[]) => (await db.cart.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((c) => c.id);

// ───────────── setup ─────────────

beforeAll(async () => {
  ctx = await createTestStore("Retention");
  const [{ off }] = await db.$queryRaw<{ off: number }[]>`SELECT EXTRACT(epoch FROM (now() - (now() at time zone 'UTC')))::float8 AS off`;
  band = Math.max(3_600_000, Math.abs(Math.round(off * 1000)) / 2);
  const { id } = await saveProduct(storeId(), null, product());
  const v = await db.productVariant.findFirstOrThrow({ where: { productId: id }, select: { id: true, inventoryItemId: true } });
  variantId = v.id;
  inventoryItemId = v.inventoryItemId;
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: storeId() } });
  await ctx.cleanup();
  // the cart-cleanup jobs the sweep enqueues belong to no store, so nothing cascades them away
  await db.job.deleteMany({ where: { type: "CART_CLEANUP", createdAt: { gte: startedAt } } });
});

// ───────────── the row sweeps ─────────────

describe("runRetentionSweep", () => {
  it("runs against a session that is not on UTC, which is what makes the thresholds below a test", async () => {
    const [{ zone }] = await db.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`;
    expect(zone).not.toBe("UTC");
  });

  it("drops what is past each threshold and keeps what is one zone-band short of it", async () => {
    const oldEvent = await storefrontEvent(justOver(STOREFRONT_EVENT_RETENTION_DAYS));
    const newEvent = await storefrontEvent(justUnder(STOREFRONT_EVENT_RETENTION_DAYS));
    const oldJob = await job("SUCCEEDED", justOver(JOB_SUCCEEDED_RETENTION_DAYS));
    const newJob = await job("SUCCEEDED", justUnder(JOB_SUCCEEDED_RETENTION_DAYS));
    const oldDelivery = await delivery(justOver(NOTIFICATION_DELIVERY_RETENTION_DAYS));
    const newDelivery = await delivery(justUnder(NOTIFICATION_DELIVERY_RETENTION_DAYS));
    const oldStripe = await stripeEvent("PROCESSED", justOver(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));
    const newStripe = await stripeEvent("PROCESSED", justUnder(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));

    const result = await runRetentionSweep(now);

    expect(result.skipped).toEqual([]);
    expect(await db.storefrontEvent.findUnique({ where: { id: oldEvent.id } })).toBeNull();
    expect(await db.storefrontEvent.findUnique({ where: { id: newEvent.id } })).not.toBeNull();
    expect(await db.job.findUnique({ where: { id: oldJob.id } })).toBeNull();
    expect(await db.job.findUnique({ where: { id: newJob.id } })).not.toBeNull();
    expect(await db.notificationDelivery.findUnique({ where: { id: oldDelivery.id } })).toBeNull();
    expect(await db.notificationDelivery.findUnique({ where: { id: newDelivery.id } })).not.toBeNull();
    expect(await db.stripeWebhookEvent.findUnique({ where: { id: oldStripe.id } })).toBeNull();
    expect(await db.stripeWebhookEvent.findUnique({ where: { id: newStripe.id } })).not.toBeNull();
    // one count per table, so the cron's JSON says what the run actually did
    expect(result.storefrontEvents).toBeGreaterThanOrEqual(1);
    expect(result.jobs).toBeGreaterThanOrEqual(1);
    expect(result.notificationDeliveries).toBeGreaterThanOrEqual(1);
    expect(result.stripeWebhookEvents).toBeGreaterThanOrEqual(1);
  });

  it("never touches the merchant's timeline, however old the row is", async () => {
    const ancient = await timelineEvent(ago(3 * 365));
    const older = await timelineEvent(ago(10 * 365));

    await runRetentionSweep(now);

    const left = await db.event.findMany({ where: { id: { in: [ancient.id, older.id] } }, select: { id: true } });
    expect(left).toHaveLength(2);
  });

  it("does not so much as name the Event table, so no later pass adds it by analogy", () => {
    const source = readFileSync(path.join(process.cwd(), "src/server/modules/maintenance/retention.ts"), "utf8");
    expect(source).not.toMatch(/FROM\s+"Event"/i);
    expect(source).not.toMatch(/DELETE\s+FROM\s+"Event"/i);
    expect(source).not.toMatch(/db\.event\./);
  });

  it("keeps a failed job for far longer than a succeeded one, because the failure is the only record", async () => {
    const recentFailure = await job("FAILED", justUnder(JOB_FAILED_RETENTION_DAYS));
    const weekOldFailure = await job("FAILED", justOver(JOB_SUCCEEDED_RETENTION_DAYS));
    const ancientFailure = await job("FAILED", justOver(JOB_FAILED_RETENTION_DAYS));
    const pending = await job("PENDING", null);

    await runRetentionSweep(now);

    expect(await db.job.findUnique({ where: { id: recentFailure.id } })).not.toBeNull();
    expect(await db.job.findUnique({ where: { id: weekOldFailure.id } })).not.toBeNull();
    expect(await db.job.findUnique({ where: { id: ancientFailure.id } })).toBeNull();
    expect(await db.job.findUnique({ where: { id: pending.id } })).not.toBeNull();
  });

  it("sweeps only processed Stripe events: the rest of the ledger is what replay protection reads", async () => {
    const processed = await stripeEvent("PROCESSED", justOver(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));
    const received = await stripeEvent("RECEIVED", justOver(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));
    const failed = await stripeEvent("FAILED", justOver(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));
    const ignored = await stripeEvent("IGNORED", justOver(STRIPE_WEBHOOK_EVENT_RETENTION_DAYS));

    await runRetentionSweep(now);

    const left = (await db.stripeWebhookEvent.findMany({ where: { id: { in: [processed.id, received.id, failed.id, ignored.id] } }, select: { id: true } })).map((r) => r.id);
    expect(left).not.toContain(processed.id);
    expect(left).toEqual(expect.arrayContaining([received.id, failed.id, ignored.id]));
  });

  it("takes no more than the limit it is given, so one pass can never be unbounded", async () => {
    const rows = [await storefrontEvent(justOver(STOREFRONT_EVENT_RETENTION_DAYS)), await storefrontEvent(justOver(STOREFRONT_EVENT_RETENTION_DAYS))];

    const first = await runRetentionSweep(now, { limit: 1 });

    expect(first.storefrontEvents).toBe(1);
    expect(await db.storefrontEvent.count({ where: { id: { in: rows.map((r) => r.id) } } })).toBe(1);

    await runRetentionSweep(now, { limit: 1 });
    expect(await db.storefrontEvent.count({ where: { id: { in: rows.map((r) => r.id) } } })).toBe(0);
  });

  it("stops at the deadline it is given and names what it did not reach", async () => {
    const row = await storefrontEvent(justOver(STOREFRONT_EVENT_RETENTION_DAYS));

    const result = await runRetentionSweep(now, { deadlineAt: Date.now() - 1 });

    expect(result.skipped.length).toBeGreaterThan(0);
    expect(result.storefrontEvents).toBe(0);
    expect(await db.storefrontEvent.findUnique({ where: { id: row.id } })).not.toBeNull();
    // and the pass is still shaped like a pass: every count present, nothing thrown
    expect(result.jobs).toBe(0);
    expect(result.cartCleanupQueued).toBe(0);
  });
});

// ───────────── the cron pass ─────────────

describe("the maintenance list", () => {
  it("carries the retention pass exactly once, under the name the cron JSON publishes", () => {
    const names = maintenanceTasks.map((t) => t.name);
    expect(names.filter((n) => n === "retention")).toEqual(["retention"]);
  });

  it("returns a JSON-shaped result from that entry", async () => {
    const entry = maintenanceTasks.find((t) => t.name === "retention");
    const result = (await entry!.run()) as Record<string, unknown>;
    expect(Object.keys(result).sort()).toEqual(["cartCleanupQueued", "jobs", "notificationDeliveries", "skipped", "storefrontEvents", "stripeWebhookEvents"]);
  });
});

// ───────────── carts ─────────────

describe("the cart cleanup the sweep enqueues", () => {
  it("queues one CART_CLEANUP job and does not queue a second while that one is waiting", async () => {
    await db.job.deleteMany({ where: { type: "CART_CLEANUP" } });

    const first = await runRetentionSweep(now);
    const second = await runRetentionSweep(now);

    expect(first.cartCleanupQueued).toBe(1);
    expect(second.cartCleanupQueued).toBe(0);
    expect(await db.job.count({ where: { type: "CART_CLEANUP", status: "PENDING" } })).toBe(1);
  });

  it("deletes an abandoned cart and its lines, and leaves every cart that is still somebody's business", async () => {
    const abandoned = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    const fresh = await cart(ABANDONED_CART_RETENTION_DAYS - 5);
    const completed = await cart(ABANDONED_CART_RETENTION_DAYS + 5, { status: "COMPLETED", completedAt: ago(ABANDONED_CART_RETENTION_DAYS + 5) });
    // a recovery link that is still live is a link in mail the buyer already has
    const recoverable = await cart(ABANDONED_CART_RETENTION_DAYS + 5, { recoveryEmailState: "SENT", recoveryEmailSentAt: justUnder(CART_RECOVERY_LINK_DAYS) });
    const expiredLink = await cart(ABANDONED_CART_RETENTION_DAYS + 5, { recoveryEmailState: "SENT", recoveryEmailSentAt: justOver(CART_RECOVERY_LINK_DAYS) });

    const result = await runCartCleanup(now);

    expect(result.carts).toBeGreaterThanOrEqual(2);
    expect(await liveCartIds([abandoned.id, fresh.id, completed.id, recoverable.id, expiredLink.id])).toEqual(expect.arrayContaining([fresh.id, completed.id, recoverable.id]));
    expect(await liveCartIds([abandoned.id, expiredLink.id])).toEqual([]);
    expect(await db.cartLine.count({ where: { id: { in: [abandoned.lineId, expiredLink.lineId] } } })).toBe(0);
    expect(await db.cartLine.count({ where: { id: fresh.lineId } })).toBe(1);
  });

  it("keeps the cart an order was placed from, whatever status the cart is left in", async () => {
    const source = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await placeOrderFrom(source.id);
    // placeOrder completes the cart; put it back to ACTIVE so the order guard is the only thing left
    await db.cart.update({ where: { id: source.id }, data: { status: "ACTIVE", lastActivityAt: ago(ABANDONED_CART_RETENTION_DAYS + 5) } });

    await runCartCleanup(now);

    expect(await liveCartIds([source.id])).toEqual([source.id]);
  });

  it("keeps a cart whose payment can still settle, and takes one whose intent was cancelled", async () => {
    const inFlight = await cart(ABANDONED_CART_RETENTION_DAYS + 5, {
      stripePaymentIntentId: `pi_ret_${randomUUID().slice(0, 12)}`,
      stripePaymentIntentStatus: "requires_payment_method",
      paymentStartedAt: justUnder(CART_PAYMENT_GRACE_DAYS),
    });
    const abandonedPayment = await cart(ABANDONED_CART_RETENTION_DAYS + 5, {
      stripePaymentIntentId: `pi_ret_${randomUUID().slice(0, 12)}`,
      stripePaymentIntentStatus: "requires_payment_method",
      paymentStartedAt: justOver(CART_PAYMENT_GRACE_DAYS),
    });
    const cancelled = await cart(ABANDONED_CART_RETENTION_DAYS + 5, {
      stripePaymentIntentId: `pi_ret_${randomUUID().slice(0, 12)}`,
      stripePaymentIntentStatus: "canceled",
      paymentStartedAt: justUnder(CART_PAYMENT_GRACE_DAYS),
    });

    await runCartCleanup(now);

    expect(await liveCartIds([inFlight.id, abandonedPayment.id, cancelled.id])).toEqual([inFlight.id]);
  });

  it("keeps a cart holding money or stock until whoever holds it lets go", async () => {
    const card = await db.giftCard.create({
      data: { storeId: storeId(), codeHash: randomUUID(), lastCharacters: "1234", initialValue: 5000, balance: 3000, currencyCode: "USD" },
      select: { id: true },
    });
    const holding = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await db.giftCardHold.create({ data: { storeId: storeId(), cartId: holding.id, giftCardId: card.id, amount: 2000, expiresAt: ago(ABANDONED_CART_RETENTION_DAYS) } });
    const released = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await db.giftCardHold.create({
      data: { storeId: storeId(), cartId: released.id, giftCardId: card.id, amount: 2000, expiresAt: ago(ABANDONED_CART_RETENTION_DAYS), releasedAt: ago(ABANDONED_CART_RETENTION_DAYS) },
    });
    const reserving = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await db.inventoryReservation.create({
      data: { storeId: storeId(), inventoryItemId, locationId: ctx.location.id, quantity: 1, cartId: reserving.id, expiresAt: ago(ABANDONED_CART_RETENTION_DAYS) },
    });

    await runCartCleanup(now);

    expect(await liveCartIds([holding.id, released.id, reserving.id])).toEqual(expect.arrayContaining([holding.id, reserving.id]));
    expect(await liveCartIds([released.id])).toEqual([]);
  });

  it("takes the address snapshots the swept cart owned, and keeps one another cart still points at", async () => {
    const own = await db.mailingAddress.create({ data: { storeId: storeId(), address1: "1 Gone Lane", countryCode: "US" }, select: { id: true } });
    const shared = await db.mailingAddress.create({ data: { storeId: storeId(), address1: "2 Kept Lane", countryCode: "US" }, select: { id: true } });
    const doomed = await cart(ABANDONED_CART_RETENTION_DAYS + 5, { shippingAddressId: own.id, billingAddressId: shared.id });
    const living = await cart(ABANDONED_CART_RETENTION_DAYS - 5, { billingAddressId: shared.id });

    const result = await runCartCleanup(now);

    expect(result.addresses).toBeGreaterThanOrEqual(1);
    expect(await liveCartIds([doomed.id, living.id])).toEqual([living.id]);
    // nothing else pointed at the first one; the second is still a live cart's billing address
    expect(await db.mailingAddress.findUnique({ where: { id: own.id } })).toBeNull();
    expect(await db.mailingAddress.findUnique({ where: { id: shared.id } })).not.toBeNull();
  });

  it("takes no more carts than the limit, and stops at its deadline", async () => {
    const carts = [await cart(ABANDONED_CART_RETENTION_DAYS + 5), await cart(ABANDONED_CART_RETENTION_DAYS + 5)];

    const stopped = await runCartCleanup(now, { deadlineAt: Date.now() - 1 });
    expect(stopped.carts).toBe(0);

    const one = await runCartCleanup(now, { limit: 1 });
    expect(one.carts).toBe(1);
    expect(await db.cart.count({ where: { id: { in: carts.map((c) => c.id) } } })).toBe(1);
  });

  /**
   * `stoppedEarly` is the only thing that says "there is more where that came from", and an
   * operator watching it is watching for a cleanup that never catches up. It has to be true when the
   * *last* store in the list spends the last of the budget — the check at the top of the loop is
   * never reached again in that case — and false for a run that swept everything it could see.
   */
  it("says so when the row cap cut it short, including on the last store it visited", async () => {
    await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await cart(ABANDONED_CART_RETENTION_DAYS + 5);

    // one cart, one slot: this database has a single store with anything to sweep, so the cap is
    // spent on the last (and only) store the loop reaches
    const capped = await runCartCleanup(now, { limit: 1 });
    expect(capped).toMatchObject({ carts: 1, stoppedEarly: true });
    expect(capped.storesSwept).toBeGreaterThanOrEqual(1);

    // room to spare: everything visible went, and the run reports itself complete
    const complete = await runCartCleanup(now, { limit: 50 });
    expect(complete.carts).toBeGreaterThanOrEqual(1);
    expect(complete.stoppedEarly).toBe(false);

    // and a run that starts past its deadline reaches no store at all
    const none = await runCartCleanup(now, { deadlineAt: Date.now() - 1 });
    expect(none).toMatchObject({ carts: 0, storesSwept: 0, stoppedEarly: true });
  });

  /**
   * The whole path the cron actually walks: the sweep arms the job, the queue claims it, and the
   * handler registered for `CART_CLEANUP` — the enum value that had none until this item — does the
   * deleting. Everything else due is parked two days out first, because runJobs() claims across the
   * whole database and this development one has other stores' mail in it.
   */
  it("deletes the cart from the queue, through the handler CART_CLEANUP is registered to", async () => {
    const abandoned = await cart(ABANDONED_CART_RETENTION_DAYS + 5);
    await db.job.deleteMany({ where: { type: "CART_CLEANUP" } });

    expect((await runRetentionSweep(now)).cartCleanupQueued).toBe(1);
    const ours = await db.job.findFirstOrThrow({ where: { type: "CART_CLEANUP", status: "PENDING" }, select: { id: true } });

    const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { not: ours.id } }, select: { id: true, runAt: true } });
    await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
    registerAllJobHandlers();
    try {
      expect(await runJobs({ maxJobs: 5, budgetMs: 20_000 })).toEqual({ processed: 1, failed: 0 });
    } finally {
      for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
    }

    expect((await db.job.findUniqueOrThrow({ where: { id: ours.id } })).status).toBe("SUCCEEDED");
    expect(await liveCartIds([abandoned.id])).toEqual([]);
  });
});

// ───────────── helpers that need the store ─────────────

const address = {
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

/** The smallest real order, placed from `cartId` so the cart carries an order the way checkout leaves it. */
async function placeOrderFrom(cartId: string) {
  const v = await db.productVariant.findUniqueOrThrow({ where: { id: variantId }, include: { product: true, inventoryItem: true } });
  const input: PlaceOrderInput = {
    storeId: storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: `buyer-${randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines: [
      {
        key: v.id,
        variantId: v.id,
        productId: v.productId,
        title: v.product.title,
        variantTitle: null,
        sku: v.sku,
        vendor: v.product.vendor,
        imageUrl: null,
        quantity: 1,
        unitPrice: v.price,
        discountedTotal: v.price,
        taxable: true,
        requiresShipping: true,
        weightGrams: 100,
        inventoryItemId: v.inventoryItemId,
        tracked: v.inventoryItem.tracked,
        inventoryPolicy: v.inventoryPolicy,
      },
    ],
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    cartId,
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}
