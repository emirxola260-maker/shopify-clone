"use client";

import { useId, useState } from "react";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MANUAL_FULFILLMENT_HOLD_REASONS, type ManualFulfillmentHoldReason } from "@/lib/commerce/order-status";
import { holdReasonLabel } from "../../_lib/format";
import { useOrderAction } from "../../_lib/use-order-action";
import { holdFulfillmentOrderAction, releaseFulfillmentHoldAction } from "../actions";
import type { FulfillmentHoldView } from "./types";

/*
 * The two controls of a hold, split out of the (server-rendered) fulfillment order card.
 *
 * A hold is per shipment: "Hold fulfillment" holds this one fulfillment order and leaves any other
 * shipment of the same order — the second half of a line that ships from two locations — free to go
 * out. Releasing names one hold row, because several can stack and the shipment only leaves "On
 * hold" when the last of them is released.
 */

/** "Hold fulfillment" and its dialog; the dialog is mounted fresh per open, so it starts from the defaults. */
export function HoldFulfillmentButton({ handle, fulfillmentOrderId, held }: { handle: string; fulfillmentOrderId: string; held: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {held ? "Add another hold" : "Hold fulfillment"}
      </Button>
      {open && <HoldDialog handle={handle} fulfillmentOrderId={fulfillmentOrderId} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Release one hold. The shipment goes back to where it was: open, scheduled, or still on hold behind another one. */
export function ReleaseHoldButton({ handle, hold }: { handle: string; hold: FulfillmentHoldView }) {
  const { pending, run } = useOrderAction();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="ml-auto"
      disabled={pending}
      aria-label={`Release the hold for ${hold.reason}`}
      onClick={() => run(() => releaseFulfillmentHoldAction(handle, hold.id), { success: "Hold released" })}
    >
      {pending ? "Releasing…" : "Release"}
    </Button>
  );
}

function HoldDialog({ handle, fulfillmentOrderId, onClose }: { handle: string; fulfillmentOrderId: string; onClose: () => void }) {
  const [reason, setReason] = useState<ManualFulfillmentHoldReason>("INCORRECT_ADDRESS");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const { pending, run } = useOrderAction();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;

  const submit = () =>
    run(() => holdFulfillmentOrderAction(handle, fulfillmentOrderId, { reason, notes }), {
      success: "Fulfillment put on hold",
      onError: (res) => setErrors(res.fieldErrors ?? {}),
      onSuccess: onClose,
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Hold fulfillment</DialogTitle>
          <DialogDescription>
            These items stay reserved for the order and can’t be fulfilled until the hold is released. Other shipments of this order are unaffected, and the customer isn’t notified.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="Reason for the hold" htmlFor={id("reason")} error={errors.reason?.[0]}>
            <select
              id={id("reason")}
              className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
              value={reason}
              disabled={pending}
              onChange={(e) => setReason(e.target.value as ManualFulfillmentHoldReason)}
            >
              {MANUAL_FULFILLMENT_HOLD_REASONS.map((r) => (
                <option key={r} value={r}>
                  {holdReasonLabel(r)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note" htmlFor={id("notes")} error={errors.notes?.[0]} help="Optional. Shown to you and other staff on this order.">
            <Textarea id={id("notes")} rows={2} maxLength={500} value={notes} disabled={pending} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Holding…" : "Hold fulfillment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
