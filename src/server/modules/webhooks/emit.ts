import "server-only";
import { randomBytes } from "node:crypto";
import type { Prisma, WebhookTopic } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { WEBHOOK_API_VERSION, topicWire, type WebhookEnvelope } from "./topics";
import { webhookContext } from "./subscriptions-cache";

/**
 * The one call every write path makes. It runs inside the caller's transaction, so a write that
 * rolls back queues nothing, and it short-circuits on the process cache, so a store with no
 * endpoints pays nothing at all — not even the payload builder, which is why `build` is a callback.
 */

type Client = Prisma.TransactionClient | typeof db;

/** ≈ 12 attempts: the queue's 30 s · 2^(n−1) backoff, capped at 6 h, spans about 14 hours of tries. */
const MAX_ATTEMPTS = 12;
/** Behind order confirmation emails (100) — a receiver's endpoint is never the urgent job. */
const PRIORITY = 150;

export type EmitOptions = {
  /**
   * Collapse repeats within one transaction. One merchant action must produce at most one
   * orders/updated even when it recomputes the order more than once, so the order paths pass
   * `once: "orders/updated:<orderId>"`.
   */
  once?: string;
};

/**
 * uuid v7: 48 bits of milliseconds then randomness, so event ids sort by when they happened and the
 * delivery log reads in order. (node:crypto only generates v4.)
 */
export function uuidv7() {
  const bytes = randomBytes(16);
  const ms = Date.now();
  bytes[0] = (ms / 2 ** 40) & 0xff;
  bytes[1] = (ms / 2 ** 32) & 0xff;
  bytes[2] = (ms / 2 ** 24) & 0xff;
  bytes[3] = (ms / 2 ** 16) & 0xff;
  bytes[4] = (ms / 2 ** 8) & 0xff;
  bytes[5] = ms & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// keyed by the transaction client itself, so the marks disappear with the transaction
const emittedInTransaction = new WeakMap<object, Set<string>>();

function firstTimeInTransaction(client: Client, key: string) {
  // The singleton outlives every request, so a mark left on it would suppress that key for the rest
  // of the process — an order that silently stops reporting updates. `once` is only meaningful
  // inside a transaction, so outside one we record nothing and let the emission through: a caller
  // that forgets the tx gets a duplicate event, which a receiver dedupes, rather than silence.
  if (client === db) return true;
  const seen = emittedInTransaction.get(client) ?? new Set<string>();
  if (seen.has(key)) return false;
  seen.add(key);
  emittedInTransaction.set(client, seen);
  return true;
}

/**
 * Queue one delivery per enabled subscription to `topic`, with the payload snapshotted now.
 * Returns how many were queued; pass that to kickWebhooks() after the transaction commits.
 *
 * The payload is stored, not rebuilt at delivery time: the receiver gets the state as of the write,
 * and the delivery log shows exactly what was sent.
 */
export async function emitWebhook(
  client: Client,
  storeId: string,
  topic: WebhookTopic,
  build: () => unknown | Promise<unknown>,
  opts: EmitOptions = {},
): Promise<number> {
  const context = await webhookContext(client, storeId);
  if (!context.topics.has(topic)) return 0;
  if (opts.once && !firstTimeInTransaction(client, opts.once)) return 0;

  const subscriptions = await client.webhookSubscription.findMany({
    where: { storeId, topic, enabled: true },
    select: { id: true, apiVersion: true },
  });
  if (subscriptions.length === 0) return 0;

  const eventId = uuidv7();
  const envelope: WebhookEnvelope = {
    apiVersion: WEBHOOK_API_VERSION,
    topic: topicWire(topic),
    eventId,
    occurredAt: new Date().toISOString(),
    test: false,
    shop: context.shop,
    data: await build(),
  };

  for (const subscription of subscriptions) {
    const delivery = await client.webhookDelivery.create({
      data: { storeId, subscriptionId: subscription.id, topic, eventId, payload: envelope as unknown as Prisma.InputJsonValue, status: "PENDING", nextAttemptAt: new Date() },
      select: { id: true },
    });
    const job = await enqueue(client, "WEBHOOK_DELIVERY", { deliveryId: delivery.id }, { storeId, uniqueKey: `webhook-delivery:${delivery.id}`, maxAttempts: MAX_ATTEMPTS, priority: PRIORITY });
    await client.webhookDelivery.update({ where: { id: delivery.id }, data: { jobId: job.id } });
  }
  return subscriptions.length;
}

export { MAX_ATTEMPTS as WEBHOOK_MAX_ATTEMPTS };
