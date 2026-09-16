"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, MoneyInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CustomerPicker } from "../_lib/customer-picker";
import { UNEXPECTED_ERROR } from "../_lib/use-gift-card-action";
import type { IssuedGiftCard, PickerCustomer } from "../_lib/types";
import { issueGiftCardAction } from "../actions";

type Preset = { amount: number; label: string };

type FormState = {
  /** a preset amount, or "custom" for the amount typed below */
  value: number | "custom";
  customValue: number | null;
  code: string;
  expires: "never" | "date";
  expiresOn: string;
  customer: PickerCustomer | null;
  recipientEmail: string;
  recipientName: string;
  recipientMessage: string;
  note: string;
  notify: boolean;
};

const initialState = (presets: Preset[]): FormState => ({
  value: presets[0]?.amount ?? "custom",
  customValue: null,
  code: "",
  expires: "never",
  expiresOn: "",
  customer: null,
  recipientEmail: "",
  recipientName: "",
  recipientMessage: "",
  note: "",
  notify: false,
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const radioClass = "size-4 accent-[var(--p-primary)]";

/**
 * Issue a gift card (Products › Gift cards › Issue gift card): value presets or a custom amount, an
 * optional custom code, expiry, customer, recipient and note, and the email option. After issuing,
 * the full code is shown once — the admin only ever shows its last four characters afterwards.
 */
export function IssueGiftCardForm({ handle, currency, presets, today, canPickCustomers }: { handle: string; currency: string; presets: Preset[]; today: string; canPickCustomers: boolean }) {
  const [form, setForm] = useState<FormState>(() => initialState(presets));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [issued, setIssued] = useState<IssuedGiftCard | null>(null);
  const [saving, start] = useTransition();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  const err = (key: string) => errors[key]?.[0] ?? null;

  // Next keeps this route mounted (hidden) after navigating away: drop the one-time code and the
  // form as soon as it is hidden, so neither is ever shown again
  const presetsRef = useRef(presets);
  useLayoutEffect(
    () => () => {
      setIssued(null);
      setForm(initialState(presetsRef.current));
      setErrors({});
    },
    [],
  );

  const amount = form.value === "custom" ? form.customValue : form.value;
  const sendTo = EMAIL.test(form.recipientEmail.trim()) ? form.recipientEmail.trim().toLowerCase() : (form.customer?.email ?? null);

  const submit = () => {
    const next: Record<string, string[]> = {};
    if (!amount || amount <= 0) next.initialValue = ["Enter an amount greater than zero"];
    if (form.expires === "date" && !form.expiresOn) next.expiresOn = ["Choose an expiration date"];
    if (form.notify && !sendTo) next.notify = ["Add a recipient email or a customer with an email to send the gift card"];
    setErrors(next);
    if (Object.keys(next).length) {
      toast.error(Object.values(next)[0][0]);
      return;
    }
    start(async () => {
      let res;
      try {
        res = await issueGiftCardAction(handle, {
          initialValue: amount,
          code: form.code.trim() || null,
          customerId: form.customer?.id ?? null,
          expiresOn: form.expires === "date" ? form.expiresOn : null,
          recipientEmail: form.recipientEmail.trim() || null,
          recipientPreferredName: form.recipientName.trim() || null,
          recipientMessage: form.recipientMessage.trim() || null,
          note: form.note.trim() || null,
          notify: form.notify,
        });
      } catch {
        toast.error(UNEXPECTED_ERROR);
        return;
      }
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        toast.error(res.error);
        return;
      }
      setIssued(res.data);
      setForm(initialState(presets));
      toast.success(res.data.sentTo ? `Gift card issued and sent to ${res.data.sentTo}` : "Gift card issued");
    });
  };

  if (issued) {
    return (
      <IssuedCode
        handle={handle}
        issued={issued}
        onIssueAnother={() => {
          setIssued(null);
          setErrors({});
        }}
      />
    );
  }

  return (
    <AdminPage title="Issue gift card" backHref={`/store/${handle}/products/gift-cards`}>
      <form
        noValidate
        aria-label="Issue gift card"
        className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="min-w-0 space-y-4">
          <Card title="Gift card details">
            <div className="space-y-4">
              <fieldset className="space-y-2">
                <legend className="mb-1.5 text-[13px]">Initial value</legend>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Initial value">
                  {presets.map((p) => (
                    <PillRadio key={p.amount} name="gift-card-value" label={p.label} checked={form.value === p.amount} onChange={() => set("value", p.amount)} />
                  ))}
                  <PillRadio name="gift-card-value" label="Custom" checked={form.value === "custom"} onChange={() => set("value", "custom")} />
                </div>
                {form.value === "custom" && (
                  <div className="max-w-48">
                    <MoneyInput value={form.customValue} allowEmpty currency={currency} ariaLabel="Custom value" onChange={(v) => set("customValue", v)} />
                  </div>
                )}
                {err("initialValue") && <p className="text-xs text-[var(--p-critical)]">{err("initialValue")}</p>}
              </fieldset>

              <Field label="Gift card code" htmlFor="gift-card-code" error={err("code")} help="Leave blank to generate a 16-character code. A custom code uses 8 to 32 letters and numbers.">
                <Input
                  id="gift-card-code"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={40}
                  placeholder="Generated automatically"
                  value={form.code}
                  aria-invalid={err("code") ? true : undefined}
                  className="uppercase placeholder:normal-case"
                  onChange={(e) => set("code", e.target.value)}
                />
              </Field>

              <fieldset className="space-y-2">
                <legend className="mb-1.5 text-[13px]">Expiration date</legend>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="gift-card-expiry" className={radioClass} checked={form.expires === "never"} onChange={() => set("expires", "never")} />
                  No expiration date
                </label>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="gift-card-expiry" className={radioClass} checked={form.expires === "date"} onChange={() => set("expires", "date")} />
                  Set an expiration date
                </label>
                {form.expires === "date" && (
                  <Field htmlFor="gift-card-expires-on" error={err("expiresOn")} help="The gift card works through the end of this day." className="pl-6">
                    <Input id="gift-card-expires-on" type="date" min={today} aria-label="Expires on" className="w-auto" value={form.expiresOn} aria-invalid={err("expiresOn") ? true : undefined} onChange={(e) => set("expiresOn", e.target.value)} />
                  </Field>
                )}
              </fieldset>
            </div>
          </Card>

          <Card title="Recipient">
            <p className="mb-3 text-xs text-[var(--p-text-subdued)]">Optional. When the gift card is a present, it is emailed to the recipient instead of the customer.</p>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Recipient email" htmlFor="gift-card-recipient-email" error={err("recipientEmail")}>
                  <Input id="gift-card-recipient-email" type="email" autoComplete="off" value={form.recipientEmail} aria-invalid={err("recipientEmail") ? true : undefined} onChange={(e) => set("recipientEmail", e.target.value)} />
                </Field>
                <Field label="Recipient name" htmlFor="gift-card-recipient-name" error={err("recipientPreferredName")}>
                  <Input id="gift-card-recipient-name" autoComplete="off" maxLength={255} value={form.recipientName} onChange={(e) => set("recipientName", e.target.value)} />
                </Field>
              </div>
              <Field label="Message" htmlFor="gift-card-recipient-message" error={err("recipientMessage")} help="Included in the email to the recipient.">
                <Textarea id="gift-card-recipient-message" rows={3} maxLength={1000} value={form.recipientMessage} onChange={(e) => set("recipientMessage", e.target.value)} />
              </Field>
            </div>
          </Card>

          <Card title="Email">
            <label className="flex items-start gap-2 text-[13px]">
              <Checkbox className="mt-0.5" checked={form.notify} onCheckedChange={(c) => set("notify", c === true)} aria-invalid={err("notify") ? true : undefined} />
              <span>
                Send the gift card to the customer or recipient by email
                <span className="block text-xs text-[var(--p-text-subdued)]">
                  {sendTo ? `It will be sent to ${sendTo}.` : "Add a recipient email or a customer with an email to send it."}
                </span>
              </span>
            </label>
            {err("notify") && <p className="mt-2 text-xs text-[var(--p-critical)]">{err("notify")}</p>}
          </Card>
        </div>

        <aside className="min-w-0 space-y-4 self-start" aria-label="Customer and note">
          <Card title="Customer">
            {canPickCustomers ? (
              <CustomerPicker handle={handle} value={form.customer} onChange={(c) => set("customer", c)} error={err("customerId")} />
            ) : (
              <p className="text-[13px] text-[var(--p-text-subdued)]">You need access to customers to attach one to a gift card.</p>
            )}
          </Card>
          <Card title="Internal note">
            <Field htmlFor="gift-card-note" error={err("note")} help="Only staff can see this note.">
              <Textarea id="gift-card-note" aria-label="Internal note" rows={3} maxLength={1000} value={form.note} onChange={(e) => set("note", e.target.value)} />
            </Field>
          </Card>
        </aside>

        <div className="flex justify-end gap-2 border-t border-[var(--p-border)] pt-4 lg:col-span-2">
          <Button asChild variant="outline">
            <Link href={`/store/${handle}/products/gift-cards`}>Cancel</Link>
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Issuing…" : "Issue gift card"}
          </Button>
        </div>
      </form>
    </AdminPage>
  );
}

function PillRadio({ name, label, checked, onChange }: { name: string; label: string; checked: boolean; onChange: () => void }) {
  return (
    <label
      className={cn(
        "cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--p-link)]",
        checked ? "border-[var(--p-primary)] bg-[var(--p-primary)] text-white" : "border-[var(--p-border-strong)] bg-[var(--p-surface)] hover:bg-[var(--p-surface-hover)]",
      )}
    >
      <input type="radio" name={name} className="sr-only" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

/** The issued card's full code, shown this once, with a copy button and where the email went. */
function IssuedCode({ handle, issued, onIssueAnother }: { handle: string; issued: IssuedGiftCard; onIssueAnother: () => void }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(issued.code.replace(/\s/g, ""));
      setCopied(true);
      toast.success("Code copied");
    } catch {
      toast.error("The code couldn't be copied. Select it and copy it instead.");
    }
  };
  return (
    <AdminPage title="Gift card issued" backHref={`/store/${handle}/products/gift-cards`} narrow>
      <Card>
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-[13px] font-medium text-[var(--p-success)]">
            <CheckCircle2 className="size-4" aria-hidden /> The gift card is ready to use.
          </p>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-4 py-3">
            <output aria-label="Gift card code" className="flex-1 font-mono text-xl font-semibold tracking-wider select-all">
              {issued.code}
            </output>
            <Button type="button" variant="outline" size="sm" onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy code"}
            </Button>
          </div>
          <div role="alert" className="flex items-start gap-2 rounded-lg bg-[var(--p-warning-bg)] px-3 py-2 text-[13px] text-[#4f4700]">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Copy the code now. It won&apos;t be shown again: from here on the admin only shows its last four characters.</span>
          </div>
          {issued.sentTo && <p className="text-[13px] text-[var(--p-text-subdued)]">The gift card was emailed to {issued.sentTo}.</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--p-border)] pt-4">
            <Button type="button" variant="outline" onClick={onIssueAnother}>
              Issue another gift card
            </Button>
            <Button type="button" onClick={() => router.push(`/store/${handle}/products/gift-cards/${issued.id}`)}>
              View gift card
            </Button>
          </div>
        </div>
      </Card>
    </AdminPage>
  );
}
