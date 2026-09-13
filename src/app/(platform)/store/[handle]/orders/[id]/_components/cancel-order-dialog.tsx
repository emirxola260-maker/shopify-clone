"use client";

import { useId, useState } from "react";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatMoney } from "@/lib/money";
import { cancelOrderAction } from "../actions";
import { useOrderAction } from "./use-order-action";
import { CheckRow } from "./check-row";
import type { OrderHeaderView } from "./types";

const REASONS = [
  { value: "CUSTOMER", label: "Customer changed/cancelled order" },
  { value: "FRAUD", label: "Fraudulent order" },
  { value: "INVENTORY", label: "Items unavailable" },
  { value: "DECLINED", label: "Payment declined" },
  { value: "STAFF", label: "Staff error" },
  { value: "OTHER", label: "Other" },
] as const;

type Reason = (typeof REASONS)[number]["value"];

/** Cancel-order modal; mounted fresh for every open so it always starts from the defaults. */
export function CancelOrderDialog({ handle, header, onClose }: { handle: string; header: OrderHeaderView; onClose: () => void }) {
  const canRefundMoney = header.refundableAmount > 0;
  const [refund, setRefund] = useState(canRefundMoney);
  const [restock, setRestock] = useState(true);
  const [notify, setNotify] = useState(header.hasEmail);
  const [reason, setReason] = useState<Reason>("CUSTOMER");
  const [staffNote, setStaffNote] = useState("");
  const { pending, run } = useOrderAction();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;

  const submit = () =>
    run(() => cancelOrderAction(handle, header.id, { reason, refund: canRefundMoney && refund, restock, notifyCustomer: header.hasEmail && notify, staffNote: staffNote.trim() || null }), {
      success: "Order cancelled",
      onSuccess: onClose,
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Cancel order {header.name}?</DialogTitle>
          <DialogDescription>Cancelling stops the order from being fulfilled. This can’t be undone.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-[13px]">
          <div className="space-y-3 rounded-lg border border-[var(--p-border)] p-3">
            <CheckRow
              id={id("refund")}
              label="Refund payment"
              checked={canRefundMoney && refund}
              disabled={!canRefundMoney || pending}
              onChange={setRefund}
              help={canRefundMoney ? `Refund ${formatMoney(header.refundableAmount, header.currency)} to the original payment method` : "No payment has been received, so there's nothing to refund"}
            />
            <CheckRow id={id("restock")} label="Restock items" checked={restock} disabled={pending} onChange={setRestock} help="Put the unfulfilled items back into available inventory" />
          </div>

          <Field label="Reason for cancellation" htmlFor={id("reason")}>
            <select
              id={id("reason")}
              className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
              value={reason}
              disabled={pending}
              onChange={(e) => setReason(e.target.value as Reason)}
            >
              {REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Staff note" htmlFor={id("note")} help="Only you and other staff can see this note">
            <Textarea id={id("note")} rows={2} maxLength={500} value={staffNote} disabled={pending} onChange={(e) => setStaffNote(e.target.value)} />
          </Field>

          <CheckRow
            id={id("notify")}
            label="Send a notification to the customer"
            checked={header.hasEmail && notify}
            disabled={!header.hasEmail || pending}
            onChange={setNotify}
            help={header.hasEmail ? undefined : "This order has no email address"}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Keep order
          </Button>
          <Button type="button" disabled={pending} className="bg-[var(--p-critical)] text-white hover:bg-[var(--p-critical)]/90" onClick={submit}>
            {pending ? "Cancelling…" : "Cancel order"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
