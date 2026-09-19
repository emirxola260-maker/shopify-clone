import "server-only";
import type { Prisma, WebhookDeliveryStatus, WebhookTopic } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { enqueue } from "@/server/jobs";
import { webhookSubscriptionSchema, webhookUpdateSchema } from "@/lib/schemas/webhooks";
import { actorEventColumns, actorLabel, actorUserId, type ActorInput } from "@/server/modules/staff/actor";
import { EMITTED_TOPICS, sampleEnvelope, topicWire, WEBHOOK_API_VERSION } from "./topics";
import { generateWebhookSecret, sealSecret, secretLast4 } from "./secret";
import { assertDeliverableUrl } from "./url";
import { bustWebhookCache, webhookShop } from "./subscriptions-cache";
import { uuidv7, WEBHOOK_MAX_ATTEMPTS } from "./emit";
import { kickWebhooks } from "./kick";

/**
 * Outgoing webhooks (docs/PLAN.md Appendix M). A merchant registers an endpoint per topic here;
 * the writes that matter call emitWebhook() at their own chokepoint, and the WEBHOOK_DELIVERY job
 * signs and POSTs what was snapshotted.
 *
 * Every function takes storeId first and scopes every query by it.
 */

export { emitWebhook } from "./emit";
export { kickWebhooks } from "./kick";
export { bustWebhookCache, clearWebhookCache, webhookShop } from "./subscriptions-cache";

/**
 * A store can point 25 endpoints at the queue; the cap lives here, not in SQL (a count can't be indexed).
 *
 * It is two above `EMITTED_TOPICS.length` as of wave B (23), and that is not slack to spend without
 * looking: tests/integration/order-edit.test.ts subscribes to every emitted topic on one store, so
 * emitting three more turns it red with a message about endpoints that names neither the test nor
 * the catalogue. Raise this, or narrow that loop, in the same change that emits the 26th topic.
 */
const MAX_SUBSCRIPTIONS = 25;

/** The newest deliveries the admin lists. There is no pagination: this is a log, not an archive. */
const LOG_PAGE = 50;


function logWebhookEvent(client: Prisma.TransactionClient | typeof db, storeId: string, action: string, message: string, actor: ActorInput) {
  return client.event.create({
    data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, ...actorEventColumns(actor) },
  });
}

const SUBSCRIPTION_FIELDS = {
  id: true,
  topic: true,
  uri: true,
  apiVersion: true,
  secretLast4: true,
  secretRotatedAt: true,
  enabled: true,
  disabledReason: true,
  consecutiveFailures: true,
  lastDeliveryAt: true,
  lastStatus: true,
  createdAt: true,
} satisfies Prisma.WebhookSubscriptionSelect;

export type SubscriptionView = Prisma.WebhookSubscriptionGetPayload<{ select: typeof SUBSCRIPTION_FIELDS }>;

export async function listSubscriptions(storeId: string): Promise<SubscriptionView[]> {
  return db.webhookSubscription.findMany({ where: { storeId }, select: SUBSCRIPTION_FIELDS, orderBy: [{ topic: "asc" }, { createdAt: "asc" }] });
}

export async function getSubscription(storeId: string, id: string): Promise<SubscriptionView | null> {
  return db.webhookSubscription.findFirst({ where: { id, storeId }, select: SUBSCRIPTION_FIELDS });
}

/**
 * Register an endpoint. The plaintext secret is returned exactly once, here — it is recoverable
 * server-side (we sign with it), so "shown once" is a habit the screen encourages, not a promise
 * the crypto keeps.
 */
export async function createSubscription(storeId: string, raw: unknown, actor: ActorInput = null) {
  const input = webhookSubscriptionSchema.parse(raw);
  const topic = input.topic as WebhookTopic;
  if (!EMITTED_TOPICS.includes(topic)) throw new UserError("Shopcraft doesn't send that topic yet");
  const uri = await assertDeliverableUrl(input.uri);

  if ((await db.webhookSubscription.count({ where: { storeId } })) >= MAX_SUBSCRIPTIONS) {
    throw new UserError(`A store can have ${MAX_SUBSCRIPTIONS} endpoints. Delete one you no longer use.`);
  }
  const clash = await db.webhookSubscription.findFirst({ where: { storeId, topic, uri }, select: { id: true } });
  if (clash) throw new UserError("That URL is already subscribed to this topic");

  const secret = generateWebhookSecret();
  const subscription = await db.webhookSubscription.create({
    data: { storeId, topic, uri, apiVersion: WEBHOOK_API_VERSION, sharedSecret: sealSecret(secret), secretLast4: secretLast4(secret), enabled: input.enabled, createdByUserId: actorUserId(actor) },
    select: SUBSCRIPTION_FIELDS,
  });
  await logWebhookEvent(db, storeId, "webhook_created", `${actorLabel(actor) ?? "Someone"} sent ${topicWire(topic)} to ${uri}`, actor);
  bustWebhookCache(storeId);
  return { subscription, secret };
}

export async function updateSubscription(storeId: string, id: string, raw: unknown, actor: ActorInput = null) {
  const input = webhookUpdateSchema.parse(raw);
  const existing = await db.webhookSubscription.findFirst({ where: { id, storeId } });
  if (!existing) throw new UserError("Endpoint not found");
  const uri = await assertDeliverableUrl(input.uri);
  if (uri !== existing.uri) {
    const clash = await db.webhookSubscription.findFirst({ where: { storeId, topic: existing.topic, uri, id: { not: id } }, select: { id: true } });
    if (clash) throw new UserError("That URL is already subscribed to this topic");
  }
  // turning an auto-disabled endpoint back on clears the reason and the failure count
  const reEnabled = input.enabled && !existing.enabled;
  const subscription = await db.webhookSubscription.update({
    where: { id },
    data: { uri, enabled: input.enabled, ...(reEnabled ? { disabledReason: null, consecutiveFailures: 0 } : {}) },
    select: SUBSCRIPTION_FIELDS,
  });
  await logWebhookEvent(db, storeId, "webhook_updated", `${actorLabel(actor) ?? "Someone"} edited the ${topicWire(existing.topic)} endpoint`, actor);
  bustWebhookCache(storeId);
  return subscription;
}

export async function setSubscriptionEnabled(storeId: string, id: string, enabled: boolean, actor: ActorInput = null) {
  const existing = await db.webhookSubscription.findFirst({ where: { id, storeId }, select: { id: true, topic: true, uri: true } });
  if (!existing) throw new UserError("Endpoint not found");
  const subscription = await db.webhookSubscription.update({
    where: { id },
    data: { enabled, ...(enabled ? { disabledReason: null, consecutiveFailures: 0 } : { disabledReason: null }) },
    select: SUBSCRIPTION_FIELDS,
  });
  await logWebhookEvent(db, storeId, enabled ? "webhook_enabled" : "webhook_disabled", `${actorLabel(actor) ?? "Someone"} turned ${enabled ? "on" : "off"} the ${topicWire(existing.topic)} endpoint`, actor);
  bustWebhookCache(storeId);
  return subscription;
}

/** A new secret takes effect at once: there is no window in which both the old and new one verify. */
export async function rotateSecret(storeId: string, id: string, actor: ActorInput = null) {
  const existing = await db.webhookSubscription.findFirst({ where: { id, storeId }, select: { id: true, topic: true } });
  if (!existing) throw new UserError("Endpoint not found");
  const secret = generateWebhookSecret();
  const subscription = await db.webhookSubscription.update({
    where: { id },
    data: { sharedSecret: sealSecret(secret), secretLast4: secretLast4(secret), secretRotatedAt: new Date() },
    select: SUBSCRIPTION_FIELDS,
  });
  await logWebhookEvent(db, storeId, "webhook_secret_rotated", `${actorLabel(actor) ?? "Someone"} rotated the signing secret of the ${topicWire(existing.topic)} endpoint`, actor);
  bustWebhookCache(storeId);
  return { subscription, secret };
}

export async function deleteSubscription(storeId: string, id: string, actor: ActorInput = null) {
  const existing = await db.webhookSubscription.findFirst({ where: { id, storeId }, select: { id: true, topic: true, uri: true } });
  if (!existing) throw new UserError("Endpoint not found");
  await db.webhookSubscription.delete({ where: { id } });
  await logWebhookEvent(db, storeId, "webhook_deleted", `${actorLabel(actor) ?? "Someone"} stopped sending ${topicWire(existing.topic)} to ${existing.uri}`, actor);
  bustWebhookCache(storeId);
  return { uri: existing.uri };
}

// ───────────────────────── the delivery log ─────────────────────────

const DELIVERY_FIELDS = {
  id: true,
  subscriptionId: true,
  topic: true,
  eventId: true,
  status: true,
  attempts: true,
  lastResponseStatus: true,
  lastError: true,
  durationMs: true,
  nextAttemptAt: true,
  deliveredAt: true,
  test: true,
  createdAt: true,
} satisfies Prisma.WebhookDeliverySelect;

export type DeliveryView = Prisma.WebhookDeliveryGetPayload<{ select: typeof DELIVERY_FIELDS }>;

export async function listDeliveries(storeId: string, opts: { subscriptionId?: string; status?: WebhookDeliveryStatus; take?: number } = {}): Promise<DeliveryView[]> {
  return db.webhookDelivery.findMany({
    where: { storeId, ...(opts.subscriptionId ? { subscriptionId: opts.subscriptionId } : {}), ...(opts.status ? { status: opts.status } : {}) },
    select: DELIVERY_FIELDS,
    orderBy: { createdAt: "desc" },
    take: Math.min(opts.take ?? LOG_PAGE, 200),
  });
}

/**
 * The endpoint page's log: the same rows plus the exact JSON that was sent and the first 2 KB of the
 * answer, so a merchant can read what their server received without a second request per row.
 */
export async function listDeliveryDetails(storeId: string, subscriptionId: string, take = 25) {
  return db.webhookDelivery.findMany({
    where: { storeId, subscriptionId },
    select: { ...DELIVERY_FIELDS, payload: true, lastResponseBody: true },
    orderBy: { createdAt: "desc" },
    take: Math.min(take, 100),
  });
}

/** One delivery with the exact JSON that was sent and what came back. */
export async function getDelivery(storeId: string, id: string) {
  return db.webhookDelivery.findFirst({
    where: { id, storeId },
    select: { ...DELIVERY_FIELDS, payload: true, lastResponseBody: true },
  });
}

/**
 * Send one delivery again. Offered on anything that hasn't succeeded — including a PENDING row
 * still inside its backoff, which is the common case after a 500 and would otherwise leave the
 * merchant watching a timer.
 */
export async function retryDelivery(storeId: string, id: string) {
  const delivery = await db.webhookDelivery.findFirst({ where: { id, storeId }, include: { subscription: { select: { enabled: true } } } });
  if (!delivery) throw new UserError("Delivery not found");
  if (delivery.status === "SUCCEEDED") throw new UserError("This delivery already went through");
  if (!delivery.subscription.enabled) throw new UserError("Turn the endpoint back on before retrying");
  await db.$transaction(async (tx) => {
    await tx.webhookDelivery.update({ where: { id }, data: { status: "PENDING", lastError: null, nextAttemptAt: new Date() } });
    // the same uniqueKey re-arms the finished job rather than piling a second one on top
    const job = await enqueue(tx, "WEBHOOK_DELIVERY", { deliveryId: id }, { storeId, uniqueKey: `webhook-delivery:${id}`, maxAttempts: WEBHOOK_MAX_ATTEMPTS, priority: 90 });
    await tx.webhookDelivery.update({ where: { id }, data: { jobId: job.id } });
  });
  kickWebhooks(1);
  return { id };
}

/**
 * "Send test": the sample envelope for the endpoint's topic, through the same queue, signature and
 * headers as a real event. It looks the subscription up directly, so it works the moment an
 * endpoint is created even on a process whose topic cache is still cold.
 */
export async function sendTestWebhook(storeId: string, subscriptionId: string) {
  const subscription = await db.webhookSubscription.findFirst({ where: { id: subscriptionId, storeId }, select: { id: true, topic: true, enabled: true } });
  if (!subscription) throw new UserError("Endpoint not found");
  if (!subscription.enabled) throw new UserError("Turn the endpoint back on before sending a test");
  const shop = await webhookShop(storeId);
  const eventId = uuidv7();
  const envelope = sampleEnvelope(subscription.topic, shop, eventId);
  const deliveryId = await db.$transaction(async (tx) => {
    const delivery = await tx.webhookDelivery.create({
      data: { storeId, subscriptionId: subscription.id, topic: subscription.topic, eventId, payload: envelope as unknown as Prisma.InputJsonValue, status: "PENDING", test: true, nextAttemptAt: new Date() },
      select: { id: true },
    });
    const job = await enqueue(tx, "WEBHOOK_DELIVERY", { deliveryId: delivery.id }, { storeId, uniqueKey: `webhook-delivery:${delivery.id}`, maxAttempts: WEBHOOK_MAX_ATTEMPTS, priority: 50 });
    await tx.webhookDelivery.update({ where: { id: delivery.id }, data: { jobId: job.id } });
    return delivery.id;
  });
  kickWebhooks(1);
  return { deliveryId };
}

// ───────────────────────── retention ─────────────────────────

const SUCCEEDED_DAYS = 7;
const ALL_DAYS = 30;
/**
 * Rows cleared per sweep. /api/cron/jobs runs every ten minutes on this project, but on a plan
 * where cron only fires daily this one pass has to clear a whole day's deliveries — so the cap is
 * set for that worse case rather than the better one.
 */
const SWEEP_LIMIT = 20_000;

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

/** Called from /api/cron/jobs: keep the delivery log from becoming the biggest table in the database. */
export async function runWebhookMaintenance() {
  const succeeded = await db.$executeRaw`
    DELETE FROM "WebhookDelivery" WHERE "id" IN (
      SELECT "id" FROM "WebhookDelivery" WHERE "status" = 'SUCCEEDED' AND "createdAt" < ${daysAgo(SUCCEEDED_DAYS)} LIMIT ${SWEEP_LIMIT}
    )`;
  const old = await db.$executeRaw`
    DELETE FROM "WebhookDelivery" WHERE "id" IN (
      SELECT "id" FROM "WebhookDelivery" WHERE "createdAt" < ${daysAgo(ALL_DAYS)} LIMIT ${SWEEP_LIMIT}
    )`;
  // a subscription that has since succeeded shouldn't carry a failure count into the auto-disable rule
  const cleared = await db.webhookSubscription.updateMany({ where: { lastStatus: "SUCCEEDED", consecutiveFailures: { gt: 0 } }, data: { consecutiveFailures: 0 } });
  return { deliveriesSwept: succeeded + old, failureCountsCleared: cleared.count };
}

export { MAX_SUBSCRIPTIONS as WEBHOOK_MAX_SUBSCRIPTIONS, SUCCEEDED_DAYS as WEBHOOK_SUCCEEDED_RETENTION_DAYS, ALL_DAYS as WEBHOOK_RETENTION_DAYS };
