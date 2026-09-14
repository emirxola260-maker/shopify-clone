import "server-only";
import { registerJobHandler } from "./index";
import { sendNotification, type EmailJobPayload } from "@/server/modules/notifications";
import { recomputeSmartCollection } from "@/server/modules/collections";
import { issueGiftCardsForOrder } from "@/server/modules/gift-cards/issue";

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
}
