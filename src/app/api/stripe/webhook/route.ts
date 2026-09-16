import { db } from "@/server/db";
import { constructWebhookEvent, stripeConfigured } from "@/server/payments/stripe";
import { handleStripeEvent } from "@/server/modules/checkout";
import { kickJobs } from "@/server/jobs/kick";

/**
 * Stripe webhook endpoint (docs/PLAN.md Appendix C). Verifies the signature, records every event
 * once in StripeWebhookEvent (dedupe by event id), dispatches it, and answers 500 on failure so
 * Stripe retries. Dispatch is idempotent, so a retry after a crash is safe.
 */
export async function POST(request: Request) {
  if (!stripeConfigured()) return new Response("Stripe is not configured", { status: 503 });
  const signature = request.headers.get("stripe-signature");
  const body = await request.text();
  let event;
  try {
    event = constructWebhookEvent(body, signature);
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }

  const existing = await db.stripeWebhookEvent.findUnique({ where: { id: event.id }, select: { status: true } });
  if (existing?.status === "PROCESSED" || existing?.status === "IGNORED") return Response.json({ received: true, duplicate: true });
  if (!existing) {
    const metadata = (event.data.object as { metadata?: Record<string, string> }).metadata;
    const storeId = metadata?.storeId && (await db.store.findUnique({ where: { id: metadata.storeId }, select: { id: true } })) ? metadata.storeId : null;
    try {
      await db.stripeWebhookEvent.create({
        data: { id: event.id, type: event.type, livemode: event.livemode, apiVersion: event.api_version ?? null, payload: JSON.parse(body), storeId, stripeAccountId: event.account ?? null },
      });
    } catch {
      // a concurrent delivery of the same event inserted it first; processing below is idempotent
    }
  }

  try {
    const outcome = await handleStripeEvent(event);
    await db.stripeWebhookEvent.update({
      where: { id: event.id },
      data: { status: outcome.status, processedAt: new Date(), orderId: outcome.orderId ?? null, attempts: { increment: 1 }, error: outcome.note ?? null },
    });
    // what this event queued (confirmation emails, gift cards, webhooks) goes out now, not at the next cron
    kickJobs();
    return Response.json({ received: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[stripe webhook]", event.type, event.id, message);
    await db.stripeWebhookEvent.update({ where: { id: event.id }, data: { status: "FAILED", error: message.slice(0, 2000), attempts: { increment: 1 } } }).catch(() => undefined);
    return new Response("Webhook handler failed", { status: 500 });
  }
}
