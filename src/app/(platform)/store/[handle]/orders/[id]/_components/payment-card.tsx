"use client";

import { useId, useLayoutEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Field, MoneyInput } from "@/components/admin/fields";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Badge, FinancialStatusBadge } from "../../_lib/status-badges";
import { useOrderAction } from "../../_lib/use-order-action";
import { capturePaymentAction, markAsPaidAction } from "../actions";
import { markAsPaidRequest } from "./mark-as-paid";
import { DISPUTE_DATE_PREFIX, type PaymentView, type SummaryRow } from "./types";

type Confirm = "paid" | "capture";

/** Payment card: status, the money summary, what was paid/refunded, and Mark as paid / Capture. */
export function PaymentCard({ handle, orderId, orderName, payment, canWrite }: { handle: string; orderId: string; orderName: string; payment: PaymentView; canWrite: boolean }) {
  const { pending, run } = useOrderAction();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [showTransactions, setShowTransactions] = useState(false);
  /** What the merchant says arrived, in minor units; the dialog opens with the whole balance in it. */
  const [received, setReceived] = useState<number | null>(null);
  // a hidden (kept-mounted) route must not leave its confirm dialog open over the next page
  useLayoutEffect(() => () => setConfirm(null), []);
  const txId = useId();
  const amountId = useId();
  const m = (n: number) => formatMoney(n, payment.currency);
  const items = `${payment.itemCount} item${payment.itemCount === 1 ? "" : "s"}`;
  // the service refuses the same three things under its own lock; this only keeps the button honest
  const amountError = received == null || received <= 0 ? "Enter the amount you received" : received > payment.outstanding ? `You can record up to ${m(payment.outstanding)}` : null;

  const act = () => {
    if (confirm === "paid") {
      if (amountError || received === null) return;
      // an untouched box sends null, so the service settles the balance as it stands rather than one
      // picked out of a stale render — see markAsPaidRequest
      const { amount, success } = markAsPaidRequest(received, payment.outstanding);
      run(() => markAsPaidAction(handle, orderId, amount), { success, onSuccess: () => setConfirm(null) });
    } else if (confirm === "capture") run(() => capturePaymentAction(handle, orderId), { success: "Payment captured", onSuccess: () => setConfirm(null) });
  };

  const openPaid = () => {
    setReceived(payment.outstanding);
    setConfirm("paid");
  };

  return (
    <section className="p-card" aria-label="Payment">
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="text-sm font-semibold">
          <FinancialStatusBadge status={payment.financialStatus} />
        </h2>
        {payment.openDispute && <Badge tone="critical">{payment.openDispute.statusLabel}</Badge>}
      </header>

      <div className="px-4 pb-4">
        {payment.openDispute && <DisputeNotice dispute={payment.openDispute} />}
        <div className="rounded-lg border border-[var(--p-border)] p-3">
          <table className="w-full text-[13px]" aria-label="Payment summary">
            <tbody>
              <Row label="Subtotal" detail={items} amount={m(payment.subtotal)} />
              {payment.discounts.map((d) => (
                <Row key={d.key} label={d.label} detail={d.detail} amount={m(d.amount)} />
              ))}
              {payment.shipping.map((s) => (
                <Row key={s.key} label={s.label} detail={s.detail} amount={m(s.amount)} />
              ))}
              {payment.taxes.length ? (
                payment.taxes.map((t: SummaryRow) => <Row key={t.key} label={t.label} detail={t.detail} amount={m(t.amount)} />)
              ) : (
                <Row label="Taxes" detail="" amount={m(0)} />
              )}
              <Row label="Total" detail="" amount={m(payment.total)} strong />
            </tbody>
          </table>

          <div className="my-2 border-t border-[var(--p-border)]" />

          <table className="w-full text-[13px]" aria-label="Payment totals">
            <tbody>
              <Row label="Paid by customer" detail="" amount={m(payment.paid)} />
              {payment.refunded > 0 && <Row label="Refunded" detail="" amount={m(-payment.refunded)} />}
              <Row label="Net payment" detail="" amount={m(payment.net)} />
              {!payment.cancelled && <Row label="Balance" detail={payment.outstanding > 0 ? "Customer owes" : ""} amount={m(payment.outstanding)} strong={payment.outstanding > 0} />}
              {payment.capturable > 0 && <Row label="Authorized" detail="Ready to capture" amount={m(payment.capturable)} />}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {payment.transactions.length > 0 ? (
            <button
              type="button"
              aria-expanded={showTransactions}
              aria-controls={txId}
              className="inline-flex items-center gap-1 text-[13px] text-[var(--p-link)] hover:underline"
              onClick={() => setShowTransactions((v) => !v)}
            >
              {showTransactions ? "Hide transactions" : `Show transactions (${payment.transactions.length})`}
              <ChevronDown className={cn("size-3.5 transition-transform", showTransactions && "rotate-180")} aria-hidden />
            </button>
          ) : (
            <span />
          )}
          {canWrite && (payment.canMarkAsPaid || payment.canCapture) && (
            <div className="flex gap-2">
              {payment.canCapture && (
                <Button type="button" disabled={pending} onClick={() => setConfirm("capture")}>
                  Capture payment
                </Button>
              )}
              {payment.canMarkAsPaid && (
                <Button type="button" disabled={pending} onClick={openPaid}>
                  Mark as paid
                </Button>
              )}
            </div>
          )}
        </div>

        {showTransactions && (
          <div id={txId} className="mt-3 overflow-x-auto rounded-lg border border-[var(--p-border)]">
            <table className="w-full text-[13px]" aria-label="Transactions">
              <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Gateway</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                </tr>
              </thead>
              <tbody>
                {payment.transactions.map((t) => (
                  <tr key={t.id} className="border-t border-[var(--p-border)] align-top">
                    <td className="px-3 py-2">{t.kind}</td>
                    <td className="px-3 py-2">{t.gateway}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">{m(t.kind === "Refund" ? -t.amount : t.amount)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={t.tone}>{t.status}</Badge>
                      {t.message && <div className="mt-1 text-xs text-[var(--p-critical)]">{t.message}</div>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{t.dateLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && !pending && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "capture" ? "Capture payment?" : "Mark as paid?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "capture"
                ? `Capture ${m(payment.captureAmount)} from the customer's authorized card for order ${orderName}.${payment.captureAmount < payment.capturable ? ` The remaining ${m(payment.capturable - payment.captureAmount)} of the authorization is released.` : ""}`
                : `This records money${payment.gatewayName ? ` received through ${payment.gatewayName}` : ""} for order ${orderName}. Only do this once it has arrived.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirm === "paid" && (
            <Field
              label="Amount received"
              htmlFor={amountId}
              error={amountError}
              help={`${m(payment.outstanding)} is owed. Record less to take a deposit or a part payment — the rest stays owed on the order.`}
            >
              <MoneyInput id={amountId} ariaLabel="Amount received" value={received} onChange={setReceived} currency={payment.currency} />
            </Field>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending || (confirm === "paid" && amountError !== null)}
              onClick={(e) => {
                e.preventDefault();
                act();
              }}
            >
              {confirm === "capture" ? (pending ? "Capturing…" : "Capture payment") : pending ? "Marking as paid…" : "Mark as paid"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/**
 * What the status badge above cannot say. A chargeback moves no transaction, so the order is still
 * "Paid" and every total below it is still true — this block is the sentence that stops those two
 * facts from adding up to a lie. It states who holds the money, why, and by when the merchant has
 * to answer in Stripe (there is no evidence-submission screen here, and inventing one would mean
 * writing to Stripe on the merchant's behalf).
 */
function DisputeNotice({ dispute }: { dispute: NonNullable<PaymentView["openDispute"]> }) {
  const lost = dispute.outcome === "LOST";
  const inquiry = dispute.kind === "INQUIRY";
  // the dispute's own currency: Stripe states it separately from the order's
  const amount = formatMoney(dispute.amount, dispute.currency);
  // An inquiry is a question, not a withdrawal: Stripe takes nothing out of the balance until a
  // formal dispute is filed, so this block must not claim money is being held during one.
  const headline = lost
    ? `${amount} was taken back by the buyer's bank`
    : inquiry
      ? `The buyer's bank is asking about a payment of ${amount}`
      : `${amount} is held by Stripe while this chargeback is decided`;
  return (
    <div className="mb-3 rounded-lg border border-[var(--p-critical)] bg-[var(--p-critical-bg)] p-3 text-[13px]" role="status">
      <p className="font-semibold">{headline}</p>
      <p className="mt-1">
        {/* "Opened" is the bank's own date; "Recorded" is ours, and only ever shown when Stripe's did not reach us */}
        {dispute.reasonLabel}. {DISPUTE_DATE_PREFIX[dispute.dateKind]} {dispute.dateLabel}.
      </p>
      {inquiry && <p className="mt-1">Nothing has been taken back yet: an inquiry can be closed without ever becoming a chargeback.</p>}
      <p className="mt-1 text-[var(--p-text-subdued)]">
        {lost
          ? "The payment total above is unchanged: the money left through Stripe, not through a refund on this order."
          : dispute.evidenceDueLabel
            ? `Respond in the Stripe dashboard by ${dispute.evidenceDueLabel}.`
            : "The bank is not accepting a response to this one."}
      </p>
    </div>
  );
}

function Row({ label, detail, amount, strong }: { label: string; detail: string; amount: string; strong?: boolean }) {
  return (
    <tr className={cn(strong && "font-semibold")}>
      <th scope="row" className={cn("py-1 pr-3 text-left align-top", strong ? "font-semibold" : "font-normal")}>
        {label}
      </th>
      <td className="py-1 pr-3 align-top text-[var(--p-text-subdued)]">{detail}</td>
      <td className="py-1 text-right align-top whitespace-nowrap">{amount}</td>
    </tr>
  );
}
