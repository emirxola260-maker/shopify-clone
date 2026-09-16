"use client";

import { useId, useLayoutEffect, useState } from "react";
import { Field, MoneyInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formatMoney } from "@/lib/money";
import { useGiftCardAction } from "../_lib/use-gift-card-action";
import { adjustGiftCardBalanceAction, resendGiftCardAction, setGiftCardActiveAction } from "../actions";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const radioClass = "size-4 accent-[var(--p-primary)]";

type Dialogs = null | "resend" | "toggle";

/** Page actions of a gift card: resend it by email, and deactivate or reactivate it (both confirmed). */
export function GiftCardActions({
  handle,
  giftCardId,
  code,
  active,
  balance,
  currency,
  defaultRecipient,
}: {
  handle: string;
  giftCardId: string;
  /** "•••• ABCD" */
  code: string;
  /** enabled and not deactivated */
  active: boolean;
  balance: number;
  currency: string;
  /** where the email goes without a typed address: recipient, else customer, else the order's buyer */
  defaultRecipient: { email: string; who: string } | null;
}) {
  const [dialog, setDialog] = useState<Dialogs>(null);
  // transient dialogs close when this page is hidden by a navigation (Activity keeps it mounted)
  useLayoutEffect(() => () => setDialog(null), []);
  const { pending, run } = useGiftCardAction();

  const toggle = () =>
    run(() => setGiftCardActiveAction(handle, giftCardId, !active), {
      success: active ? `Gift card ${code} deactivated` : `Gift card ${code} reactivated`,
      onSuccess: () => setDialog(null),
    });

  return (
    <>
      <Button type="button" variant="outline" disabled={!active} title={active ? undefined : "Reactivate the gift card to send it"} onClick={() => setDialog("resend")}>
        Resend
      </Button>
      <Button type="button" variant={active ? "destructive" : "outline"} onClick={() => setDialog("toggle")}>
        {active ? "Deactivate" : "Reactivate"}
      </Button>

      {dialog === "resend" && <ResendDialog handle={handle} giftCardId={giftCardId} code={code} defaultRecipient={defaultRecipient} onClose={() => setDialog(null)} />}
      <AlertDialog open={dialog === "toggle"} onOpenChange={(o) => !o && !pending && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{active ? `Deactivate gift card ${code}?` : `Reactivate gift card ${code}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {active
                ? `It can't be used at checkout until you reactivate it. Its balance of ${formatMoney(balance, currency)} is kept.`
                : "It can be used at checkout again while it has a balance and hasn't expired."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={active ? "destructive" : "default"}
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                toggle();
              }}
            >
              {pending ? (active ? "Deactivating…" : "Reactivating…") : active ? "Deactivate" : "Reactivate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ResendDialog({ handle, giftCardId, code, defaultRecipient, onClose }: { handle: string; giftCardId: string; code: string; defaultRecipient: { email: string; who: string } | null; onClose: () => void }) {
  const [target, setTarget] = useState<"default" | "other">(defaultRecipient ? "default" : "other");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useGiftCardAction();
  const emailId = useId();

  const submit = () => {
    const to = target === "other" ? email.trim() : null;
    if (target === "other" && !EMAIL.test(email.trim())) return setError("Enter a valid email");
    setError(null);
    run(() => resendGiftCardAction(handle, giftCardId, { to }), {
      success: (res) => `Gift card sent to ${res.to}`,
      onError: (res) => {
        const message = res.fieldErrors?.to?.[0] ?? null;
        if (message) setError(message);
        return false;
      },
      onSuccess: onClose,
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Resend gift card {code}</DialogTitle>
          <DialogDescription>The email includes the full code and the current balance.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          aria-label="Resend gift card"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset className="space-y-2">
            <legend className="sr-only">Send to</legend>
            {defaultRecipient && (
              <label className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="resend-target" className={radioClass} checked={target === "default"} onChange={() => setTarget("default")} />
                <span>
                  {defaultRecipient.who} <span className="text-[var(--p-text-subdued)]">({defaultRecipient.email})</span>
                </span>
              </label>
            )}
            <label className="flex items-center gap-2 text-[13px]">
              <input type="radio" name="resend-target" className={radioClass} checked={target === "other"} onChange={() => setTarget("other")} />
              Another email
            </label>
          </fieldset>
          {target === "other" && (
            <Field label="Email" htmlFor={emailId} error={error}>
              <Input id={emailId} type="email" autoFocus autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={error ? true : undefined} />
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Sending…" : "Send gift card"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Adjust balance" on the balance card: add to or remove from the balance, with a required reason. */
export function AdjustBalanceButton({ handle, giftCardId, balance, currency }: { handle: string; giftCardId: string; balance: number; currency: string }) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => () => setOpen(false), []);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Adjust balance
      </Button>
      {open && <AdjustBalanceDialog handle={handle} giftCardId={giftCardId} balance={balance} currency={currency} onClose={() => setOpen(false)} />}
    </>
  );
}

function AdjustBalanceDialog({ handle, giftCardId, balance, currency, onClose }: { handle: string; giftCardId: string; balance: number; currency: string; onClose: () => void }) {
  const [direction, setDirection] = useState<"CREDIT" | "DEBIT">("CREDIT");
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const { pending, run } = useGiftCardAction();
  const amountId = useId();
  const reasonId = useId();
  const next = amount ? (direction === "CREDIT" ? balance + amount : balance - amount) : balance;
  const money = (n: number) => formatMoney(n, currency);

  const submit = () => {
    const e: Record<string, string[]> = {};
    if (!amount || amount <= 0) e.amount = ["Enter an amount greater than zero"];
    else if (direction === "DEBIT" && amount > balance) e.amount = [`The balance is ${money(balance)}. A gift card's balance can't go below zero.`];
    if (!reason.trim()) e.reason = ["Enter a reason for the adjustment"];
    setErrors(e);
    if (Object.keys(e).length) return;
    run(() => adjustGiftCardBalanceAction(handle, giftCardId, { direction, amount, reason }), {
      success: (res) => `Balance adjusted to ${formatMoney(res.balance, res.currencyCode)}`,
      onError: (res) => {
        if (res.fieldErrors) setErrors(res.fieldErrors);
        return false;
      },
      onSuccess: onClose,
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Adjust balance</DialogTitle>
          <DialogDescription>The adjustment and its reason are added to the transactions and the timeline.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          aria-label="Adjust balance"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset className="flex flex-wrap gap-4">
            <legend className="sr-only">Adjustment</legend>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="radio" name="adjust-direction" className={radioClass} checked={direction === "CREDIT"} onChange={() => setDirection("CREDIT")} />
              Add to balance
            </label>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="radio" name="adjust-direction" className={radioClass} checked={direction === "DEBIT"} onChange={() => setDirection("DEBIT")} />
              Remove from balance
            </label>
          </fieldset>
          <Field label="Amount" htmlFor={amountId} error={errors.amount?.[0] ?? null}>
            <MoneyInput id={amountId} value={amount} allowEmpty currency={currency} onChange={setAmount} />
          </Field>
          <Field label="Reason" htmlFor={reasonId} error={errors.reason?.[0] ?? null} help="Shown on the transaction and in the timeline.">
            <Input id={reasonId} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-invalid={errors.reason ? true : undefined} />
          </Field>
          <p className="text-[13px] text-[var(--p-text-subdued)]" aria-live="polite">
            Current balance {money(balance)} · New balance <span className={next < 0 ? "font-medium text-[var(--p-critical)]" : "font-medium text-[var(--p-text)]"}>{money(next)}</span>
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Adjust balance"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
