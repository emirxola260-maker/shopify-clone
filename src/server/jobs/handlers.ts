import "server-only";
import { registerJobHandler } from "./index";
import { sendNotification, type EmailJobPayload } from "@/server/modules/notifications";
import { recomputeSmartCollection } from "@/server/modules/collections";
import { issueGiftCardsForOrder } from "@/server/modules/gift-cards/issue";
import { deliverWebhook } from "@/server/modules/webhooks/deliver";
import { runCampaignBatch } from "@/server/modules/campaigns/send";
import { runCartCleanup } from "@/server/modules/maintenance/retention";
import { reprocessStripeEvent } from "@/server/modules/checkout/stripe-maintenance";

/** Wire every job type to its handler. Imported once by whatever runs the queue. */
let registered = false;
export function registerAllJobHandlers() {
  if (registered) return;
  registered = true;
  registerJobHandler("SEND_EMAIL", async (job) => {
    await sendNotification(job.payload as unknown as EmailJobPayload);
  });
  registerJobHandler("COLLECTION_RECOMPUTE", async (job) => {
    const { storeId, collectionId } = job.payload as { storeId: string; collectionId: string };
    await recomputeSmartCollection(storeId, collectionId);
  });
  registerJobHandler("GIFT_CARD_ISSUE", async (job) => {
    await issueGiftCardsForOrder((job.payload as { orderId: string }).orderId);
  });
  // the whole row, not just the payload: the handler reads attempts/maxAttempts to know whether this
  // was the last try before marking the delivery failed
  registerJobHandler("WEBHOOK_DELIVERY", async (job) => {
    await deliverWebhook(job);
  });
  // the whole row again: the batch has to know whether this was its last attempt, so a campaign
  // that can never finish ends terminally instead of staying SENDING behind a FAILED job
  registerJobHandler("CAMPAIGN_SEND", async (job) => {
    await runCampaignBatch(job);
  });
  // armed by the retention pass, never by a store: it sweeps abandoned carts platform-wide, and its
  // own budget is what keeps one cleanup from holding the queue (see modules/maintenance/retention.ts).
  // The counts are logged because nothing else records them: the cron's `cartCleanupQueued: 1` says a
  // cleanup was armed, not what it did, so without this line an operator cannot tell a run that
  // deleted nothing from one that deleted two thousand carts and stopped with more to go.
  registerJobHandler("CART_CLEANUP", async () => {
    const result = await runCartCleanup();
    console.log("[retention] cart cleanup", JSON.stringify(result));
  });
  // armed by the stripeEvents pass for a webhook the route could not process: the whole event is on
  // the row, so this needs no signature and no call to Stripe. It rethrows on failure so runJobs
  // owns the backoff (see modules/checkout/stripe-maintenance.ts).
  registerJobHandler("STRIPE_EVENT_REPROCESS", async (job) => {
    await reprocessStripeEvent((job.payload as { eventId: string }).eventId);
  });
}
