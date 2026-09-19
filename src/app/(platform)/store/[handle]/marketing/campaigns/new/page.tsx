import { requireStoreOrRedirect } from "@/server/session";
import { isLocked } from "@/server/storefront/lock";
import { suspended } from "@/components/suspended";
import { hasRepricingMarket, listSegmentChoices } from "../queries";
import { CampaignEditor } from "../[id]/campaign-editor";

export const metadata = { title: "New campaign" };

/**
 * An empty editor. Nothing is written until Save, which creates the campaign and replaces the URL
 * with its own — so a merchant who wanders off leaves no empty draft behind.
 *
 * Write-gated on `marketing`, unlike the list and the report: everything this screen can do is a
 * write. The audience select lists the store's segments, which is part of what Marketing grants.
 */
export default suspended(async function NewCampaignPage({ params }: PageProps<"/store/[handle]/marketing/campaigns/new">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { marketing: ["write"] });
  const [segments, locked, repricingMarket] = await Promise.all([listSegmentChoices(store.id), isLocked(store.id), hasRepricingMarket(store.id)]);

  return (
    <CampaignEditor
      handle={handle}
      campaignId={null}
      status="DRAFT"
      scheduledLabel={null}
      scheduledAtIso={null}
      initial={{ title: "", subject: "", preheader: "", bodyHtml: "", audience: "ALL_SUBSCRIBED", segmentId: null, block: "NONE", productId: null, collectionId: null }}
      initialBlockItem={null}
      segments={segments}
      canWrite
      storeLocked={locked}
      repricingMarket={repricingMarket}
      timeZone={store.ianaTimezone}
    />
  );
});
