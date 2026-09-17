import "server-only";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { stripHtml } from "@/server/sanitize";
import type { CustomerStoreContext } from "@/server/modules/customers";
import { countAudience } from "./audience";

/**
 * Whether a campaign may leave at all, and the refusal a merchant can act on when it may not.
 *
 * Its own file rather than a function in ./index.ts because three paths need it and one of them is
 * the scheduler: `sendCampaignNow` and `scheduleCampaign` call it from the service, and
 * `scanDueCampaigns` (./send.ts) calls it again on the way *into* a scheduled send — a campaign
 * stays editable while it is SCHEDULED, so the check that passed when it was scheduled says nothing
 * about the body, audience or featured block it has when its time comes. Keeping it here is what
 * lets ./send.ts reach it without importing ./index.ts, which imports ./send.ts.
 */

/** A refusal about a particular field, the shape CustomerFieldError uses; the actions map it to fieldErrors. */
export class CampaignFieldError extends UserError {
  fieldErrors: Record<string, string[]>;
  constructor(field: string | Record<string, string[]>, message?: string) {
    const fieldErrors = typeof field === "string" ? { [field]: [message ?? "Check this field"] } : field;
    super(message ?? Object.values(fieldErrors)[0]?.[0] ?? "Please fix the highlighted fields.");
    this.fieldErrors = fieldErrors;
  }
}

export type SendReadiness = { audienceSize: number };

/** Everything assertSendable reads: the shape both a full campaign row and the scanner's select have. */
export type SendableCampaign = {
  subject: string;
  bodyHtml: string;
  block: "NONE" | "PRODUCT" | "COLLECTION";
  productId: string | null;
  collectionId: string | null;
  audience: "ALL_SUBSCRIBED" | "SEGMENT";
  segmentId: string | null;
};

/**
 * Everything that has to be true before a campaign may be scheduled or sent, checked in the order a
 * merchant can act on: its own text, then what it features, then whether anyone would receive it.
 */
export async function assertSendable(store: CustomerStoreContext, campaign: SendableCampaign): Promise<SendReadiness> {
  if (!campaign.subject.trim()) throw new CampaignFieldError("subject", "Write a subject line before sending");
  if (!stripHtml(campaign.bodyHtml)) throw new CampaignFieldError("bodyHtml", "Write something in the body before sending");

  if (campaign.block === "PRODUCT") {
    const product = campaign.productId ? await db.product.findFirst({ where: { id: campaign.productId, storeId: store.id, status: "ACTIVE", publishedAt: { not: null } }, select: { id: true } }) : null;
    if (!product) throw new CampaignFieldError("productId", "The featured product isn't published any more. Choose another one or remove the block.");
  }
  if (campaign.block === "COLLECTION") {
    const collection = campaign.collectionId
      ? await db.collection.findFirst({ where: { id: campaign.collectionId, storeId: store.id, publishedAt: { not: null } }, select: { id: true } })
      : null;
    if (!collection) throw new CampaignFieldError("collectionId", "The featured collection isn't published any more. Choose another one or remove the block.");
  }

  // throws with the segment's own problem when it was deleted or no longer compiles
  const audienceSize = await countAudience(store, campaign);
  if (!audienceSize) {
    throw new CampaignFieldError(
      "audience",
      campaign.audience === "SEGMENT"
        ? "Nobody in that segment is subscribed to email marketing right now."
        : "No customer of this store is subscribed to email marketing right now.",
    );
  }
  return { audienceSize };
}
