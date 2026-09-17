"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { legalTransferEvents, plural, TRANSFER_EVENT_LABELS, type TransferEvent, type TransferStatus } from "@/lib/commerce/transfers";
import { useTransferAction } from "../_lib/use-transfer-action";
import { cancelTransferAction, completeTransferAction, receiveTransferItemsAction, reopenTransferAction, shipTransferAction, submitTransferAction } from "../actions";

export type TransferDetailLine = {
  id: string;
  name: string;
  sku: string | null;
  quantity: number;
  shipped: number;
  received: number;
  rejected: number;
  outstanding: number;
};

type Props = {
  handle: string;
  transferId: string;
  name: string;
  status: TransferStatus;
  originName: string;
  destinationName: string;
  outstanding: number;
  lines: TransferDetailLine[];
  canWrite: boolean;
};

/**
 * The actions legal from the transfer's current status, and the dialogs behind them.
 *
 * Nothing here renders for a member without `products: ["write"]`: the transfer page itself is
 * gated on read so a warehouse worker can look a transfer up, and this is the half of it that
 * writes. Every action re-checks the permission on the server anyway.
 *
 * The two confirmations that move stock say what they will do in words rather than asking "are you
 * sure": completing a short transfer writes the missing units off, cancelling an in-flight one
 * sends them home, and a merchant should read which before clicking.
 */
export function TransferActions(props: Props) {
  const [open, setOpen] = useState<TransferEvent | null>(null);
  const { pending, run } = useTransferAction();
  const { handle, transferId, canWrite } = props;
  if (!canWrite) return null;

  const events = legalTransferEvents(props.status);
  const close = () => setOpen(null);

  return (
    <>
      {events.includes("SHIP") && (
        <Button disabled={pending} onClick={() => setOpen("SHIP")}>
          {TRANSFER_EVENT_LABELS.SHIP}
        </Button>
      )}
      {events.includes("RECEIVE") && (
        <Button disabled={pending} onClick={() => setOpen("RECEIVE")}>
          {TRANSFER_EVENT_LABELS.RECEIVE}
        </Button>
      )}
      {events.includes("SUBMIT") && (
        <Button variant="outline" disabled={pending} onClick={() => run(() => submitTransferAction(handle, transferId), { success: "Transfer marked as pending" })}>
          {TRANSFER_EVENT_LABELS.SUBMIT}
        </Button>
      )}
      {events.includes("REOPEN") && (
        <Button variant="outline" disabled={pending} onClick={() => run(() => reopenTransferAction(handle, transferId), { success: "Transfer reopened" })}>
          {TRANSFER_EVENT_LABELS.REOPEN}
        </Button>
      )}
      {props.status === "DRAFT" && (
        <Button asChild variant="outline">
          <Link href={`/store/${handle}/products/transfers/${transferId}/edit`}>Edit</Link>
        </Button>
      )}
      {events.includes("COMPLETE") && (
        <Button variant="outline" disabled={pending} onClick={() => setOpen("COMPLETE")}>
          {TRANSFER_EVENT_LABELS.COMPLETE}
        </Button>
      )}
      {events.includes("CANCEL") && (
        <Button variant="outline" className="text-[var(--p-critical)]" disabled={pending} onClick={() => setOpen("CANCEL")}>
          {TRANSFER_EVENT_LABELS.CANCEL}
        </Button>
      )}

      {open === "SHIP" && <ShipDialog {...props} pending={pending} run={run} onClose={close} />}
      {open === "RECEIVE" && <ReceiveDialog {...props} pending={pending} run={run} onClose={close} />}
      {open === "COMPLETE" && <CompleteDialog {...props} pending={pending} run={run} onClose={close} />}
      {open === "CANCEL" && <CancelDialog {...props} pending={pending} run={run} onClose={close} />}
    </>
  );
}

type DialogProps = Props & { pending: boolean; run: ReturnType<typeof useTransferAction>["run"]; onClose: () => void };

function ShipDialog({ handle, transferId, name, originName, destinationName, lines, pending, run, onClose }: DialogProps) {
  const units = lines.reduce((s, l) => s + l.quantity, 0);
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark {name} as shipped?</DialogTitle>
          <DialogDescription>
            {plural(units, "item")} will leave {originName} and count as incoming at {destinationName}. Stock in transit is at neither location, so it can&rsquo;t be sold until it
            is received.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Keep as is
          </Button>
          <Button
            type="button"
            disabled={pending}
            onClick={() => run(() => shipTransferAction(handle, transferId), { success: (d) => `${plural(d.units, "item")} left ${originName}`, onSuccess: onClose })}
          >
            {pending ? "Shipping…" : "Mark as shipped"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CompleteDialog({ handle, transferId, name, destinationName, outstanding, pending, run, onClose }: DialogProps) {
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Complete {name}?</DialogTitle>
          <DialogDescription>
            {outstanding > 0
              ? `${plural(outstanding, "item")} never arrived. Completing writes them off as shrinkage at ${destinationName}.`
              : "Every item has been accounted for. Completing closes this transfer."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Keep open
          </Button>
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              run(() => completeTransferAction(handle, transferId, { note: null }), {
                success: (d) => (d.lost > 0 ? `Completed — ${plural(d.lost, "item")} written off as shrinkage` : "Transfer completed"),
                onSuccess: onClose,
              })
            }
          >
            {pending ? "Completing…" : "Complete transfer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({ handle, transferId, name, originName, outstanding, pending, run, onClose }: DialogProps) {
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Cancel {name}?</DialogTitle>
          <DialogDescription>
            {outstanding > 0
              ? `${plural(outstanding, "item")} are still in transit. Cancelling puts them back at ${originName}.`
              : "Nothing has shipped, so no stock moves. The transfer is closed as cancelled."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Keep transfer
          </Button>
          <Button
            type="button"
            className="bg-[var(--p-critical)] text-white hover:bg-[var(--p-critical)]/90"
            disabled={pending}
            onClick={() =>
              run(() => cancelTransferAction(handle, transferId, { note: null }), {
                success: (d) => (d.returned > 0 ? `Cancelled — ${plural(d.returned, "item")} back at ${originName}` : "Transfer cancelled"),
                onSuccess: onClose,
              })
            }
          >
            {pending ? "Cancelling…" : "Cancel transfer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The receive panel: accepted and rejected per line, each capped at that line's outstanding units.
 * Rejected units go into `damaged` at the destination rather than nowhere, so the store's on-hand
 * is conserved across the move and the write-off stays visible.
 */
function ReceiveDialog({ handle, transferId, name, destinationName, lines, pending, run, onClose }: DialogProps) {
  const open = lines.filter((l) => l.outstanding > 0);
  const [values, setValues] = useState<Record<string, { received: number; rejected: number }>>(() => Object.fromEntries(open.map((l) => [l.id, { received: 0, rejected: 0 }])));
  const set = (id: string, key: "received" | "rejected", raw: number, cap: number) =>
    setValues((v) => {
      const cur = v[id];
      const other = key === "received" ? cur.rejected : cur.received;
      const value = Math.max(0, Math.min(Math.trunc(raw) || 0, cap - other));
      return { ...v, [id]: { ...cur, [key]: value } };
    });
  const receiveAll = () => setValues(Object.fromEntries(open.map((l) => [l.id, { received: l.outstanding, rejected: 0 }])));
  const total = open.reduce((s, l) => s + values[l.id].received + values[l.id].rejected, 0);

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Receive items on {name}</DialogTitle>
          <DialogDescription>
            Enter what arrived at {destinationName}. Rejected units are recorded as damaged stock there, not thrown away. When every unit is accounted for the transfer completes
            itself.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[24rem] overflow-y-auto rounded-md border border-[var(--p-border)]">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="px-3 py-2 font-medium">Product</th>
                <th className="px-2 py-2 text-right font-medium">Outstanding</th>
                <th className="px-2 py-2 text-right font-medium">Accepted</th>
                <th className="px-3 py-2 text-right font-medium">Rejected</th>
              </tr>
            </thead>
            <tbody>
              {open.map((l) => (
                <tr key={l.id} className="border-t border-[var(--p-border)]">
                  <td className="px-3 py-2">
                    <span className="block font-medium">{l.name}</span>
                    {l.sku && <span className="block text-xs text-[var(--p-text-subdued)]">SKU: {l.sku}</span>}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-[var(--p-text-subdued)]">{l.outstanding}</td>
                  <td className="px-2 py-2 text-right">
                    <Input
                      aria-label={`Accepted for ${l.name}`}
                      type="number"
                      min={0}
                      max={l.outstanding}
                      className="ml-auto h-8 w-20 text-right"
                      value={values[l.id].received}
                      onChange={(e) => set(l.id, "received", Number(e.target.value), l.outstanding)}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Input
                      aria-label={`Rejected for ${l.name}`}
                      type="number"
                      min={0}
                      max={l.outstanding}
                      className="ml-auto h-8 w-20 text-right"
                      value={values[l.id].rejected}
                      onChange={(e) => set(l.id, "rejected", Number(e.target.value), l.outstanding)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="mr-auto" disabled={pending} onClick={receiveAll}>
            Receive all
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || total === 0}
            onClick={() =>
              run(
                () =>
                  receiveTransferItemsAction(handle, transferId, {
                    lines: open.map((l) => ({ transferLineItemId: l.id, receivedQuantity: values[l.id].received, rejectedQuantity: values[l.id].rejected })),
                  }),
                {
                  success: (d) => `Received ${plural(d.received + d.rejected, "item")}${d.rejected > 0 ? ` (${d.rejected} rejected)` : ""}`,
                  onSuccess: onClose,
                },
              )
            }
          >
            {pending ? "Receiving…" : "Receive items"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
