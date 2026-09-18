"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DELIVERY_STATUS_LABELS, type CampaignDeliveryStatus, type CampaignStatus } from "@/lib/marketing/campaign";
import { CampaignStatusBadge } from "../_lib/status-badge";
import { cancelCampaignAction } from "../actions";

export type DeliveryView = { id: string; recipient: string; status: CampaignDeliveryStatus; test: boolean; error: string | null; whenLabel: string };

const TONES: Record<CampaignDeliveryStatus, "neutral" | "info" | "success" | "warning" | "critical"> = {
  PENDING: "info",
  SENT: "success",
  FAILED: "critical",
  SKIPPED: "warning",
  CANCELLED: "neutral",
  BOUNCED: "critical",
  COMPLAINED: "critical",
};

/**
 * A campaign that has left the drawer: what was sent, to whom, and what happened to each one.
 *
 * The delivery log is the only record of who received a campaign. The audience is a live query
 * walked in batches, so "everyone subscribed at 09:00" is not a thing this system can say — these
 * rows are.
 */
export function CampaignReport({
  handle,
  campaignId,
  title,
  subject,
  status,
  audienceLabel,
  whenLabel,
  counts,
  deliveries,
  loggedTotal,
  logLimit,
  canWrite,
}: {
  handle: string;
  campaignId: string;
  title: string;
  subject: string;
  status: CampaignStatus;
  audienceLabel: string;
  whenLabel: string;
  counts: { sent: number; failed: number; skipped: number; queued: number; total: number | null };
  deliveries: DeliveryView[];
  /** every real delivery row this campaign has, which may be more than `deliveries` carries */
  loggedTotal: number;
  logLimit: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [busy, start] = useTransition();
  const real = deliveries.filter((d) => !d.test);
  const tests = deliveries.filter((d) => d.test);

  const cancel = () =>
    start(async () => {
      const res = await cancelCampaignAction(handle, campaignId);
      setConfirm(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.cancelled ? `Stopped ${res.data.cancelled} email${res.data.cancelled === 1 ? "" : "s"}` : "Campaign cancelled");
      router.refresh();
    });

  return (
    <>
      <AdminPage
        title={title}
        subtitle={subject}
        backHref={`/store/${handle}/marketing/campaigns`}
        actions={
          canWrite && (status === "SENDING" || status === "SCHEDULED") ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
              Cancel sending
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-4">
          <Card title="Summary">
            <dl className="grid gap-3 sm:grid-cols-5">
              <Stat label="Status">
                <CampaignStatusBadge status={status} />
              </Stat>
              <Stat label="Audience">{audienceLabel}</Stat>
              <Stat label="Sent">
                <span data-campaign-sent="">{counts.sent.toLocaleString("en-US")}</span>
                {counts.total != null && <span className="text-[var(--p-text-subdued)]"> of {counts.total.toLocaleString("en-US")}</span>}
              </Stat>
              <Stat label="Skipped">{counts.skipped.toLocaleString("en-US")}</Stat>
              <Stat label="Failed">{counts.failed.toLocaleString("en-US")}</Stat>
            </dl>
            <p className="mt-3 text-xs text-[var(--p-text-subdued)]">{whenLabel}</p>
            {status === "SENDING" && (
              <p className="mt-1 text-xs text-[var(--p-text-subdued)]">
                {counts.queued.toLocaleString("en-US")} still queued. Cancelling stops the next email — one already handed to the mail service can&apos;t be recalled.
              </p>
            )}
          </Card>

          <Card title="Delivery log" padded={false}>
            <DeliveryTable rows={real} empty="Nobody has been mailed yet." />
            {loggedTotal > real.length && (
              <p className="border-t border-[var(--p-border)] px-4 py-2.5 text-xs text-[var(--p-text-subdued)]">
                Showing the first {logLimit.toLocaleString("en-US")} of {loggedTotal.toLocaleString("en-US")} recipients.
              </p>
            )}
          </Card>

          {tests.length > 0 && (
            <Card title="Test sends" padded={false}>
              <DeliveryTable rows={tests} empty="No test emails." />
            </Card>
          )}
        </div>
      </AdminPage>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop this campaign?</AlertDialogTitle>
            <AlertDialogDescription>
              Everyone still queued is marked cancelled and gets nothing. An email already handed to the mail service is on its way and can&apos;t be recalled.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep sending</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                cancel();
              }}
            >
              Stop sending
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--p-text-subdued)]">{label}</dt>
      <dd className="text-[13px] font-medium">{children}</dd>
    </div>
  );
}

function DeliveryTable({ rows, empty }: { rows: DeliveryView[]; empty: string }) {
  if (!rows.length) return <p className="px-4 py-10 text-center text-[13px] text-[var(--p-text-subdued)]">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead className="text-left text-xs text-[var(--p-text-subdued)]">
          <tr className="border-b border-[var(--p-border)]">
            <th className="px-4 py-2 font-medium">Recipient</th>
            <th className="px-4 py-2 font-medium">Status</th>
            <th className="px-4 py-2 font-medium">When</th>
            <th className="px-4 py-2 font-medium">Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} data-delivery-row={d.recipient} className="border-b border-[var(--p-border)] last:border-b-0">
              <td className="px-4 py-2.5">{d.recipient}</td>
              <td className="px-4 py-2.5">
                <StatusBadge tone={TONES[d.status]}>{DELIVERY_STATUS_LABELS[d.status]}</StatusBadge>
              </td>
              <td className="px-4 py-2.5 text-[var(--p-text-subdued)]">{d.whenLabel}</td>
              <td className="px-4 py-2.5 text-[var(--p-text-subdued)]">{d.error ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
