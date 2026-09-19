import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { listCampaigns } from "@/server/modules/campaigns";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { shortDateLabel } from "@/lib/dates";
import { recipientsLabel } from "@/lib/marketing/campaign";
import { campaignPermissions } from "./campaigns/_lib/access";
import { subscribedCustomerCount } from "./campaigns/queries";
import { CampaignStatusBadge } from "./campaigns/_lib/status-badge";

export const metadata = { title: "Marketing" };

/**
 * Marketing. Campaigns is what it holds today, and the second card says plainly what it does not —
 * a section that lists features it cannot do is worse than one that admits the gap.
 */
export default suspended(async function MarketingPage({ params }: PageProps<"/store/[handle]/marketing">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { marketing: ["read"] });
  const { canWrite } = await campaignPermissions(handle);
  const [recent, subscribed] = await Promise.all([listCampaigns(store.id, { page: 1 }), subscribedCustomerCount(store.id)]);
  const rows = recent.rows.slice(0, 5);
  const base = `/store/${handle}/marketing/campaigns`;

  return (
    <AdminPage
      title="Marketing"
      subtitle={`${subscribed.toLocaleString("en-US")} customer${subscribed === 1 ? " is" : "s are"} subscribed to email marketing.`}
      actions={
        canWrite ? (
          <Button asChild>
            <Link href={`${base}/new`}>Create campaign</Link>
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <Card
          title="Campaigns"
          actions={
            <Link href={base} className="text-[13px] text-[var(--p-link)] hover:underline">
              View all
            </Link>
          }
        >
          {rows.length === 0 ? (
            <p className="text-[13px] text-[var(--p-text-subdued)]">No campaigns yet. A campaign is one email written once and sent to the customers who subscribed to hear from you.</p>
          ) : (
            <ul className="divide-y divide-[var(--p-border)]">
              {rows.map((c) => (
                <li key={c.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <Link href={`${base}/${c.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--p-link)] hover:underline">
                    {c.title}
                  </Link>
                  <span className="text-xs text-[var(--p-text-subdued)] tabular-nums">{recipientsLabel(c)}</span>
                  <CampaignStatusBadge status={c.status} />
                  <span className="w-20 text-right text-xs text-[var(--p-text-subdued)]">{shortDateLabel(c.createdAt, store.ianaTimezone)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Not here yet">
          <p className="text-[13px] text-[var(--p-text-subdued)]">
            This version sends campaigns and nothing else: there is no open or click tracking, no automations or welcome series, and no A/B tests. There are no saved templates either — to write the same
            newsletter again, duplicate a campaign you have already sent and edit the copy. What a campaign did is its delivery log, and who may be mailed is{" "}
            <Link href={`/store/${handle}/customers`} className="text-[var(--p-link)] hover:underline">
              Customers
            </Link>
            .
          </p>
        </Card>
      </div>
    </AdminPage>
  );
});
