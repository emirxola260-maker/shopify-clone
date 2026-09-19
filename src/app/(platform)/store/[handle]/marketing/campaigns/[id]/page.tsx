import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { campaignDeliveryCounts, campaignResumeBlocker, DELIVERY_LOG_LIMIT, getCampaign, listCampaignDeliveries } from "@/server/modules/campaigns";
import { isLocked } from "@/server/storefront/lock";
import { suspended } from "@/components/suspended";
import { dateTimeLabel } from "@/lib/dates";
import { CAMPAIGN_AUDIENCE_LABELS, canDeleteCampaign, canEditCampaign } from "@/lib/marketing/campaign";
import { campaignPermissions } from "../_lib/access";
import { blockChoice, hasRepricingMarket, listSegmentChoices } from "../queries";
import { CampaignEditor } from "./campaign-editor";
import { CampaignReport } from "./campaign-report";

export const metadata = { title: "Campaign" };

/**
 * One campaign: the editor while it can still be changed (DRAFT or SCHEDULED), the report once it
 * has left (SENDING, SENT, CANCELLED). One route, because they are one thing at two moments — and
 * because a campaign that starts sending while the editor is open should become its own report on
 * the next refresh rather than 404.
 *
 * Read-gated on `marketing` like the list; `canWrite` decides which buttons exist and every action
 * re-checks it.
 */
export default suspended(async function CampaignPage({ params }: PageProps<"/store/[handle]/marketing/campaigns/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { marketing: ["read"] });
  const campaign = await getCampaign(store.id, id);
  if (!campaign) notFound();
  const { canWrite } = await campaignPermissions(handle);
  const zone = store.ianaTimezone;
  const audienceLabel = campaign.audience === "SEGMENT" ? (campaign.segment?.name ?? "A deleted segment") : CAMPAIGN_AUDIENCE_LABELS.ALL_SUBSCRIBED;

  if (canEditCampaign(campaign.status)) {
    const [segments, block, locked, repricingMarket] = await Promise.all([
      listSegmentChoices(store.id),
      blockChoice(store.id, campaign.block, campaign.productId, campaign.collectionId),
      isLocked(store.id),
      hasRepricingMarket(store.id),
    ]);
    return (
      <CampaignEditor
        handle={handle}
        campaignId={campaign.id}
        status={campaign.status === "SCHEDULED" ? "SCHEDULED" : "DRAFT"}
        scheduledLabel={campaign.scheduledAt ? dateTimeLabel(campaign.scheduledAt, zone) : null}
        scheduledAtIso={campaign.scheduledAt?.toISOString() ?? null}
        initial={{
          title: campaign.title,
          subject: campaign.subject,
          preheader: campaign.preheader ?? "",
          bodyHtml: campaign.bodyHtml,
          audience: campaign.audience,
          segmentId: campaign.segmentId,
          block: campaign.block,
          productId: campaign.productId,
          collectionId: campaign.collectionId,
        }}
        initialBlockItem={block}
        segments={segments}
        canWrite={canWrite}
        storeLocked={locked}
        repricingMarket={repricingMarket}
        timeZone={zone}
      />
    );
  }

  // counted, not derived from the page of rows below: PENDING rows sort last, so a campaign with
  // more recipients than the log shows would otherwise report "0 still queued" while it is sending
  const [deliveries, totals] = await Promise.all([listCampaignDeliveries(store.id, campaign.id), campaignDeliveryCounts(store.id, campaign.id)]);
  // Resume is only offered when it would actually be accepted, and the reason it would not is worth
  // saying: a cancelled schedule has nothing to carry on from, and a deleted segment has to be heard
  // about here rather than through a refusal after the click. `campaignResumeBlocker` asks the same
  // questions resumeCampaign asks, so the screen and the service never disagree.
  const resumeBlocker = campaign.status === "CANCELLED" ? await campaignResumeBlocker(store, campaign, totals.total) : "Only a campaign that was stopped can be resumed.";
  const when =
    campaign.status === "SENDING"
      ? `Started ${campaign.startedAt ? dateTimeLabel(campaign.startedAt, zone) : "just now"}`
      : campaign.status === "CANCELLED"
        ? `Cancelled ${campaign.cancelledAt ? dateTimeLabel(campaign.cancelledAt, zone) : ""}`.trim()
        : `Finished ${campaign.finishedAt ? dateTimeLabel(campaign.finishedAt, zone) : ""}`.trim();

  return (
    <CampaignReport
      handle={handle}
      campaignId={campaign.id}
      title={campaign.title}
      subject={campaign.subject}
      status={campaign.status}
      audienceLabel={audienceLabel}
      whenLabel={when}
      counts={{ sent: campaign.sentCount, failed: campaign.failedCount, skipped: campaign.skippedCount, queued: totals.queued, total: campaign.audienceSize }}
      resumeBlocker={resumeBlocker}
      canDelete={canDeleteCampaign(campaign.status, resumeBlocker === null)}
      loggedTotal={totals.total}
      logLimit={DELIVERY_LOG_LIMIT}
      deliveries={deliveries.map((d) => ({
        id: d.id,
        recipient: d.recipient,
        status: d.status,
        test: d.test,
        error: d.error,
        whenLabel: d.sentAt ? dateTimeLabel(d.sentAt, zone) : dateTimeLabel(d.createdAt, zone),
      }))}
      canWrite={canWrite}
    />
  );
});
