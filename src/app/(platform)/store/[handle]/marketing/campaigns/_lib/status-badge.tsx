import { StatusBadge } from "@/components/admin/fields";
import { CAMPAIGN_STATUS_LABELS, type CampaignStatus } from "@/lib/marketing/campaign";

const TONES: Record<CampaignStatus, "neutral" | "info" | "success" | "warning" | "critical"> = {
  DRAFT: "neutral",
  SCHEDULED: "info",
  SENDING: "warning",
  SENT: "success",
  CANCELLED: "critical",
};

/** One campaign's status, worded and coloured the same on the list, the editor and the report. */
export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  return <StatusBadge tone={TONES[status]}>{CAMPAIGN_STATUS_LABELS[status]}</StatusBadge>;
}
