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
import { DuplicateCampaignButton } from "../duplicate-campaign-button";
import { cancelCampaignAction, deleteCampaignAction, resumeCampaignAction } from "../actions";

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
  resumeBlocker,
  canDelete,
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
  /** Why Resume is not offered, in the merchant's words; null when it is. Computed by the service. */
  resumeBlocker: string | null;
  /** A stopped campaign nothing can be done with any more is the one that may be deleted from here. */
  canDelete: boolean;
  /** every real delivery row this campaign has, which may be more than `deliveries` carries */
  loggedTotal: number;
  logLimit: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [confirmResume, setConfirmResume] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, start] = useTransition();
  const real = deliveries.filter((d) => !d.test);
  const tests = deliveries.filter((d) => d.test);
  const canResume = resumeBlocker === null;

  const cancel = () =>
    start(async () => {
      const res = await cancelCampaignAction(handle, campaignId);
      setConfirm(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.cancelled ? `Stopped ${res.data.cancelled} email${res.data.cancelled === 1 ? "" : "s"}` : "Campaign cancelled");
      router.refresh();
    });

  /** Not a second send: everyone below who already says Sent is left exactly as they are. */
  const resume = () =>
    start(async () => {
      const res = await resumeCampaignAction(handle, campaignId);
      setConfirmResume(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.requeued ? `Sending again: ${res.data.requeued} email${res.data.requeued === 1 ? "" : "s"} back in the queue` : "Sending again");
      router.refresh();
    });

  /** The way out of a stopped campaign that can never be finished; it takes the delivery log with it. */
  const remove = () =>
    start(async () => {
      const res = await deleteCampaignAction(handle, campaignId);
      setConfirmDelete(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${res.data.title} was deleted`);
      router.replace(`/store/${handle}/marketing/campaigns`);
      router.refresh();
    });

  return (
    <>
      <AdminPage
        title={title}
        subtitle={subject}
        backHref={`/store/${handle}/marketing/campaigns`}
        actions={
          canWrite ? (
            <>
              {/*
                Offered whatever the campaign's state, unlike the three below: Duplicate says nothing
                about this send — it copies the words and the audience into a new draft — and a
                finished campaign is the one a merchant most wants to write again.
              */}
              <DuplicateCampaignButton handle={handle} campaignId={campaignId} campaignTitle={title} disabled={busy} />
              {status === "SENDING" || status === "SCHEDULED" ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
                  Cancel sending
                </Button>
              ) : canResume ? (
                <Button type="button" disabled={busy} onClick={() => setConfirmResume(true)}>
                  Resume sending
                </Button>
              ) : canDelete ? (
                // nothing left to resume, and a cancelled campaign is not editable either: deleting is
                // the only thing left to do with the row
                <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmDelete(true)}>
                  Delete campaign
                </Button>
              ) : null}
            </>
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
            {status === "CANCELLED" && (
              <p className="mt-1 text-xs text-[var(--p-text-subdued)]">
                {canResume ? "Resuming carries on from here: everyone below who was already sent this is left alone, and only the cancelled ones go out." : resumeBlocker}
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

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {title}?</AlertDialogTitle>
            <AlertDialogDescription>
              This campaign can&rsquo;t be resumed or edited any more. Deleting it removes the campaign and its delivery log — the record of{" "}
              {loggedTotal === 1 ? "the one recipient" : `all ${loggedTotal.toLocaleString("en-US")} recipients`} below — and can&rsquo;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              Delete campaign
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmResume} onOpenChange={setConfirmResume}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send the rest of this campaign?</AlertDialogTitle>
            <AlertDialogDescription>
              It picks up where it stopped: everyone who already received it is left alone, and the ones that were cancelled go back in the queue. Nobody is mailed twice.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Leave it stopped</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                resume();
              }}
            >
              Resume sending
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
              {/* a redaction empties the address and keeps the row: this campaign did reach somebody */}
              <td className="px-4 py-2.5">{d.recipient || <span className="text-[var(--p-text-subdued)]">Redacted</span>}</td>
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
