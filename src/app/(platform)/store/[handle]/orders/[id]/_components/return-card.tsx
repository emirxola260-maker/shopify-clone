"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useState } from "react";
import { ImageIcon, Undo2 } from "lucide-react";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formatMoney } from "@/lib/money";
import { RETURN_DECLINE_REASONS, RETURN_DECLINE_REASON_LABELS, type ReturnDeclineReason } from "@/lib/commerce/returns";
import { ReturnStatusBadge } from "../../_lib/status-badges";
import { useOrderAction } from "../../_lib/use-order-action";
import { approveReturnAction, closeReturnAction, declineReturnAction } from "../returns/actions";
import type { ReturnView } from "./types";

/**
 * One return on the order page — the order page is the return's detail view, so the Returns list
 * links straight to `#return-{id}`. Money is never decided here: "Refund" opens the refund screen
 * prefilled from this return, which is also the screen that owns the orders "refund" permission.
 */
export function ReturnCard({
  handle,
  orderId,
  view,
  currency,
  canWrite,
  canRefund,
}: {
  handle: string;
  orderId: string;
  view: ReturnView;
  currency: string;
  canWrite: boolean;
  canRefund: boolean;
}) {
  const { pending, run } = useOrderAction();
  const [declineOpen, setDeclineOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  // a hidden (kept-mounted) route must not come back with its dialog still open
  useLayoutEffect(
    () => () => {
      setDeclineOpen(false);
      setCloseOpen(false);
    },
    [],
  );

  const base = `/store/${handle}/orders/${orderId}`;
  const live = view.status === "REQUESTED" || view.status === "OPEN";
  // money only goes back on a return staff have agreed to: a request is approved or declined first
  const showRefund = canRefund && view.refundableCount > 0 && (view.status === "OPEN" || view.status === "CLOSED");

  return (
    <section id={`return-${view.id}`} className="p-card scroll-mt-4" aria-label={`Return ${view.name}`}>
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Undo2 className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
          Return
          <ReturnStatusBadge status={view.status} />
          <span>({view.itemCount})</span>
        </h2>
        <span className="text-[13px] text-[var(--p-text-subdued)]">{view.name}</span>
        <span className="ml-auto text-[13px] text-[var(--p-text-subdued)]">{view.createdLabel}</span>
      </header>

      <div className="space-y-3 px-4 pb-4">
        {view.status === "DECLINED" && (
          <p className="text-[13px] text-[var(--p-text-subdued)]">
            Declined{view.declineReasonLabel ? `: ${view.declineReasonLabel}` : ""}
            {view.declineNote ? ` — ${view.declineNote}` : ""}
          </p>
        )}
        {view.note && <p className="text-[13px] text-[var(--p-text-subdued)]">{view.note}</p>}

        <ul aria-label={`Items on return ${view.name}`} className="divide-y divide-[var(--p-border)]">
          {view.lines.map((line) => (
            <li key={line.id} className="flex gap-3 py-3 text-[13px] first:pt-1 last:pb-1">
              <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                {line.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={line.imageUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{line.title}</p>
                {line.variantTitle && (
                  <span className="mt-0.5 inline-flex rounded-md bg-[var(--p-surface-selected)] px-1.5 py-px text-xs">{line.variantTitle}</span>
                )}
                {line.reasonLabel && (
                  <p className="mt-0.5 text-xs text-[var(--p-text-subdued)]">
                    {line.reasonLabel}
                    {line.reasonNote ? ` — ${line.reasonNote}` : ""}
                  </p>
                )}
              </div>
              <div className="shrink-0 text-right whitespace-nowrap text-[var(--p-text-subdued)]">
                <p>
                  {line.receivedQuantity} of {line.quantity} received
                </p>
                {line.restockedQuantity > 0 && <p className="text-xs">{line.restockedQuantity} restocked</p>}
                {line.damagedQuantity > 0 && <p className="text-xs">{line.damagedQuantity} damaged</p>}
                {line.refundedQuantity > 0 && <p className="text-xs">{line.refundedQuantity} refunded</p>}
              </div>
            </li>
          ))}
        </ul>

        {view.refundedAmount > 0 && <p className="text-[13px]">Refunded through this return: {formatMoney(view.refundedAmount, currency)}</p>}

        {(canWrite || showRefund) && (
          <div className="flex flex-wrap gap-2 border-t border-[var(--p-border)] pt-3">
            {canWrite && view.status === "REQUESTED" && (
              <>
                <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => approveReturnAction(handle, view.id), { success: `Return ${view.name} approved` })}>
                  Approve return
                </Button>
                <Button type="button" variant="outline" disabled={pending} onClick={() => setDeclineOpen(true)}>
                  Decline return
                </Button>
              </>
            )}
            {canWrite && view.status === "OPEN" && (
              <>
                <Button asChild variant="outline">
                  <Link href={`${base}/returns/receive?r=${encodeURIComponent(view.id)}`}>Receive items</Link>
                </Button>
                <Button type="button" variant="outline" disabled={pending} onClick={() => setCloseOpen(true)}>
                  Close return
                </Button>
              </>
            )}
            {showRefund && (
              <Button asChild variant="outline">
                <Link href={`${base}/refund?return=${encodeURIComponent(view.id)}`}>Refund</Link>
              </Button>
            )}
            {live && view.outstandingCount > 0 && (
              <span className="self-center text-[13px] text-[var(--p-text-subdued)]">
                {view.outstandingCount} item{view.outstandingCount === 1 ? "" : "s"} still to arrive
              </span>
            )}
          </div>
        )}
      </div>

      {declineOpen && <DeclineDialog handle={handle} view={view} onClose={() => setDeclineOpen(false)} />}

      <AlertDialog open={closeOpen} onOpenChange={(o) => !o && !pending && setCloseOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close return {view.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {view.outstandingCount > 0
                ? `${view.outstandingCount} item${view.outstandingCount === 1 ? "" : "s"} never arrived. Closing the return frees those units, so they can be returned again later.`
                : "Everything on this return has been dealt with."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep it open</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                run(() => closeReturnAction(handle, view.id), { success: `Return ${view.name} closed`, onSuccess: () => setCloseOpen(false) });
              }}
            >
              Close return
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Declining frees the units the request held, so a different return can be recorded later. */
function DeclineDialog({ handle, view, onClose }: { handle: string; view: ReturnView; onClose: () => void }) {
  const { pending, run } = useOrderAction();
  const [reason, setReason] = useState<ReturnDeclineReason>("OTHER");
  const [note, setNote] = useState("");
  const uid = useId();

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Decline return {view.name}?</DialogTitle>
          <DialogDescription>The customer keeps the items and the units can be returned on a later request.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-[13px]">
          <Field label="Reason" htmlFor={`${uid}-reason`}>
            <select
              id={`${uid}-reason`}
              className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
              value={reason}
              disabled={pending}
              onChange={(e) => setReason(e.target.value as ReturnDeclineReason)}
            >
              {RETURN_DECLINE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {RETURN_DECLINE_REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note" htmlFor={`${uid}-note`} help="Only you and other staff can see this note">
            <Textarea id={`${uid}-note`} rows={2} maxLength={500} value={note} disabled={pending} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Keep return
          </Button>
          <Button
            type="button"
            disabled={pending}
            className="bg-[var(--p-critical)] text-white hover:bg-[var(--p-critical)]/90"
            onClick={() => run(() => declineReturnAction(handle, view.id, { reason, note: note.trim() || null }), { success: `Return ${view.name} declined`, onSuccess: onClose })}
          >
            {pending ? "Declining…" : "Decline return"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
