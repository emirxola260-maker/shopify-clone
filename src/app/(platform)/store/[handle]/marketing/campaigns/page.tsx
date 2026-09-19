import Link from "next/link";
import { Megaphone } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listCampaigns } from "@/server/modules/campaigns";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { dateTimeLabel, shortDateLabel } from "@/lib/dates";
import { CAMPAIGN_AUDIENCE_LABELS, recipientsLabel } from "@/lib/marketing/campaign";
import { campaignPermissions } from "./_lib/access";
import { subscribedCustomerCount } from "./queries";
import { CampaignsTable } from "./campaigns-table";

export const metadata = { title: "Campaigns" };

/**
 * Marketing › Campaigns.
 *
 * Read-gated on `marketing`: looking at what was sent to whom is reading, and the subscriber list is
 * what Marketing is a right over. Every button here needs `marketing:write`, and every action
 * re-checks it.
 */
export default suspended(async function CampaignsPage({ params, searchParams }: PageProps<"/store/[handle]/marketing/campaigns">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { marketing: ["read"] });
  const { canWrite } = await campaignPermissions(handle);
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const q = str("q")?.trim() ?? "";
  const result = await listCampaigns(store.id, { status: str("status"), q, page: Number(str("page") ?? 1) || 1 });

  const create = canWrite ? (
    <Button asChild>
      <Link href={`/store/${handle}/marketing/campaigns/new`}>Create campaign</Link>
    </Button>
  ) : null;

  if (result.counts.all === 0 && !q) {
    // how many people there are to write to is the first thing a merchant wants to know here
    const subscribed = await subscribedCustomerCount(store.id);
    return (
      <AdminPage title="Campaigns" actions={create}>
        <Card padded={false}>
          <EmptyState
            heading="Write to your subscribers"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Megaphone className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={create}
          >
            {subscribed === 0 ? (
              <>
                No customer of this store is subscribed to email marketing yet. Customers subscribe at checkout, from their account page, or when you set it on their profile — a campaign only ever goes to
                those who did.
              </>
            ) : (
              <>
                {subscribed.toLocaleString("en-US")} customer{subscribed === 1 ? " is" : "s are"} subscribed to email marketing. A campaign goes to them and to nobody else.
              </>
            )}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const zone = store.ianaTimezone;
  return (
    <AdminPage title="Campaigns" subtitle="A campaign goes to your subscribed customers and to nobody else." actions={create}>
      <CampaignsTable
        handle={handle}
        rows={result.rows.map((c) => ({
          id: c.id,
          title: c.title,
          subject: c.subject,
          status: c.status,
          audienceLabel: c.audience === "SEGMENT" ? (c.segment?.name ?? "A deleted segment") : CAMPAIGN_AUDIENCE_LABELS.ALL_SUBSCRIBED,
          recipients: recipientsLabel(c),
          whenLabel:
            c.status === "SCHEDULED" && c.scheduledAt
              ? `Sends ${dateTimeLabel(c.scheduledAt, zone)}`
              : c.finishedAt
                ? dateTimeLabel(c.finishedAt, zone)
                : shortDateLabel(c.createdAt, zone),
        }))}
        counts={result.counts}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        tab={result.tab}
        q={q}
        canWrite={canWrite}
      />
    </AdminPage>
  );
});
