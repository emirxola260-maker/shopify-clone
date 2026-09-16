import "server-only";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import type { JobRow } from "@/server/jobs";
import { WEBHOOK_API_VERSION, topicWire } from "./topics";
import { openSecret, signBody } from "./secret";
import { assertDeliverableUrl } from "./url";
import { bustWebhookCache } from "./subscriptions-cache";

/**
 * The WEBHOOK_DELIVERY job: sign the stored payload and POST it.
 *
 * Retries are the queue's, not ours. A failed attempt records what happened on the delivery row and
 * rethrows, so runJobs() applies its own 30 s · 2^(attempts−1) backoff (capped at 6 h) and marks the
 * job FAILED at maxAttempts. Because the queue drains every ten minutes (vercel.json) and the write
 * paths kick it after they commit, twelve attempts really do span about fourteen hours — on a plan
 * where cron only runs daily, a retry waits for that daily drain instead.
 */

const TIMEOUT_MS = 10_000;
/** How much of the receiver's answer is kept for the log. */
const BODY_LIMIT = 2048;
/** Exhausted deliveries in a row before Shopcraft turns the endpoint off by itself. */
const DISABLE_AFTER = 10;

export const WEBHOOK_USER_AGENT = "Shopcraft/1.0 (+webhooks)";

/** The same curve runJobs() uses, so the row's nextAttemptAt tells the merchant the truth. */
function backoffMs(attempts: number) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 6 * 3_600_000);
}

export async function deliverWebhook(job: JobRow) {
  const { deliveryId } = job.payload as { deliveryId?: string };
  if (!deliveryId) throw new Error("WEBHOOK_DELIVERY job has no deliveryId");

  const delivery = await db.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { subscription: true } });
  // the delivery (or its store) is gone: nothing left to send, and nothing to retry
  if (!delivery) return;
  if (delivery.status === "SUCCEEDED") return;

  const subscription = delivery.subscription;
  const attempt = Math.max(1, job.attempts);

  if (!subscription.enabled) {
    await terminal(deliveryId, subscription.id, "This endpoint is turned off, so the event wasn't sent.");
    return;
  }

  const secret = openSecret(subscription.sharedSecret);
  if (!secret) {
    // the server secret was rotated without WEBHOOK_SECRET pinned: retrying can't help, and a silent
    // skip would leave the merchant believing their endpoint is healthy
    await terminal(deliveryId, subscription.id, "Shopcraft can't read this endpoint's signing secret any more. Rotate the secret to start sending again.");
    return;
  }

  await db.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "DELIVERING", attempts: attempt, attemptedAt: new Date() } });

  let uri: string;
  try {
    uri = await assertDeliverableUrl(subscription.uri);
  } catch (e) {
    const message = e instanceof UserError ? e.message : `${subscription.uri} could not be checked`;
    await recordFailure(job, delivery.id, subscription.id, attempt, { error: message, status: null, body: null, durationMs: 0 });
    throw new Error(message);
  }

  const body = JSON.stringify(delivery.payload);
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "user-agent": WEBHOOK_USER_AGENT,
    "X-Shopcraft-Hmac-SHA256": signBody(secret, body),
    "X-Shopcraft-Topic": topicWire(delivery.topic),
    "X-Shopcraft-Store": storeHandleOf(delivery.payload),
    "X-Shopcraft-Store-Id": delivery.storeId,
    "X-Shopcraft-Event-Id": delivery.eventId,
    "X-Shopcraft-Delivery-Id": delivery.id,
    "X-Shopcraft-Attempt": String(attempt),
    "X-Shopcraft-Api-Version": subscription.apiVersion || WEBHOOK_API_VERSION,
    "X-Shopcraft-Triggered-At": delivery.createdAt.toISOString(),
    ...(delivery.test ? { "X-Shopcraft-Test": "true" } : {}),
  };

  const started = Date.now();
  let status: number | null = null;
  let answer: string | null = null;
  let error: string | null = null;
  try {
    // redirect: "manual" — following one would let a 302 point us at an internal address the guard
    // already refused, so a redirect is simply a failed attempt
    const response = await fetch(uri, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = response.status;
    answer = (await response.text().catch(() => "")).slice(0, BODY_LIMIT) || null;
    if (status >= 300 || status < 200) error = status >= 300 && status < 400 ? `The endpoint answered ${status} (a redirect). Point the endpoint at its final address.` : `The endpoint answered ${status}.`;
  } catch (e) {
    error = e instanceof Error ? (e.name === "TimeoutError" ? `The endpoint didn't answer within ${TIMEOUT_MS / 1000} seconds.` : e.message) : String(e);
  }
  const durationMs = Date.now() - started;

  if (!error) {
    await db.$transaction([
      db.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: "SUCCEEDED", attempts: attempt, lastResponseStatus: status, lastResponseBody: answer, lastError: null, durationMs, deliveredAt: new Date(), nextAttemptAt: null },
      }),
      db.webhookSubscription.update({ where: { id: subscription.id }, data: { lastStatus: "SUCCEEDED", lastDeliveryAt: new Date(), consecutiveFailures: 0 } }),
    ]);
    return;
  }

  await recordFailure(job, delivery.id, subscription.id, attempt, { error, status, body: answer, durationMs });
  // rethrow so the queue owns the backoff and the attempt count
  throw new Error(error);
}

/** The store handle rides in the envelope already; read it rather than querying for it again. */
function storeHandleOf(payload: unknown) {
  const shop = (payload as { shop?: { handle?: unknown } } | null)?.shop;
  return typeof shop?.handle === "string" ? shop.handle : "";
}

/** A failure retrying cannot fix: the delivery is done, and the log says why. */
async function terminal(deliveryId: string, subscriptionId: string, reason: string) {
  await db.$transaction([
    db.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "FAILED", lastError: reason, nextAttemptAt: null } }),
    db.webhookSubscription.update({ where: { id: subscriptionId }, data: { lastStatus: "FAILED", lastDeliveryAt: new Date() } }),
  ]);
}

async function recordFailure(
  job: JobRow,
  deliveryId: string,
  subscriptionId: string,
  attempt: number,
  outcome: { error: string; status: number | null; body: string | null; durationMs: number },
) {
  const exhausted = job.attempts >= job.maxAttempts;
  await db.webhookDelivery.update({
    where: { id: deliveryId },
    data: {
      status: exhausted ? "FAILED" : "PENDING",
      attempts: attempt,
      lastResponseStatus: outcome.status,
      lastResponseBody: outcome.body,
      lastError: outcome.error.slice(0, 2000),
      durationMs: outcome.durationMs,
      nextAttemptAt: exhausted ? null : new Date(Date.now() + backoffMs(attempt)),
    },
  });
  if (!exhausted) {
    await db.webhookSubscription.update({ where: { id: subscriptionId }, data: { lastStatus: "PENDING", lastDeliveryAt: new Date() } });
    return;
  }
  const subscription = await db.webhookSubscription.update({
    where: { id: subscriptionId },
    data: { lastStatus: "FAILED", lastDeliveryAt: new Date(), consecutiveFailures: { increment: 1 } },
  });
  if (subscription.consecutiveFailures < DISABLE_AFTER || !subscription.enabled) return;
  const reason = `Turned off automatically after ${DISABLE_AFTER} deliveries in a row that never got through. Fix the endpoint, then turn it back on.`;
  await db.$transaction([
    db.webhookSubscription.update({ where: { id: subscriptionId }, data: { enabled: false, disabledReason: reason, consecutiveFailures: 0 } }),
    db.event.create({
      data: {
        storeId: subscription.storeId,
        subjectType: "STORE",
        subjectId: subscription.storeId,
        action: "webhook_disabled",
        message: `The webhook endpoint ${subscription.uri} was turned off after ${DISABLE_AFTER} failed deliveries`,
        criticalAlert: true,
      },
    }),
  ]);
  bustWebhookCache(subscription.storeId);
}

export { DISABLE_AFTER as WEBHOOK_DISABLE_AFTER };
