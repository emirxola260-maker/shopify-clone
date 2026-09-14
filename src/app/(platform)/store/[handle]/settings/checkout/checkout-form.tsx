"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { Mail, X } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ActionResult } from "@/lib/action";
import { cn } from "@/lib/utils";
import { saveCheckoutSettingsAction } from "./actions";
import {
  ABANDONED_CHECKOUT_DELAY_OPTIONS,
  CUSTOMER_ACCOUNTS_OPTIONS,
  FIELD_REQUIREMENT_OPTIONS,
  MAX_STAFF_NOTIFICATION_EMAILS,
  NAME_REQUIREMENT_OPTIONS,
  staffEmailSchema,
  type AbandonedCheckoutDelay,
  type CheckoutSettingsForm as Form,
} from "./settings-schema";

type Errors = Record<string, string[]>;

/** Add a typed email to the recipient list, or say why it can't be added. */
function addRecipient(list: readonly string[], raw: string): { ok: true; list: string[] } | { ok: false; error: string } {
  const parsed = staffEmailSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Enter a valid email address" };
  if (list.includes(parsed.data)) return { ok: false, error: "This email is already a recipient" };
  if (list.length >= MAX_STAFF_NOTIFICATION_EMAILS) return { ok: false, error: `Add up to ${MAX_STAFF_NOTIFICATION_EMAILS} recipients` };
  return { ok: true, list: [...list, parsed.data] };
}

export function CheckoutForm({ handle, fallbackRecipient, initial }: { handle: string; fallbackRecipient: string; initial: Form }) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(initial);
  const [baseline, setBaseline] = useState(() => JSON.stringify(initial));
  const [errors, setErrors] = useState<Errors>({});
  // text in the "Recipient email" box is an unsaved change until it's added, saved or discarded
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const recipientInput = useRef<HTMLInputElement>(null);
  const [saving, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const dirty = JSON.stringify(form) !== baseline || draft.trim() !== "";

  const setRecipients = (list: string[]) => {
    set("staffNotificationEmails", list);
    // server errors point at positions in the submitted list, which no longer line up
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([key]) => !key.startsWith("staffNotificationEmails"))));
  };
  const addDraft = () => {
    const next = addRecipient(form.staffNotificationEmails, draft);
    if (!next.ok) return setDraftError(next.error);
    setRecipients(next.list);
    setDraft("");
    setDraftError(null);
  };

  const save = () => {
    let payload = form;
    if (draft.trim()) {
      // save a typed-but-not-added email too, instead of silently dropping it
      const next = addRecipient(form.staffNotificationEmails, draft);
      if (!next.ok) {
        setDraftError(next.error);
        recipientInput.current?.focus();
        return void toast.error("Fix the recipient email before saving");
      }
      payload = { ...form, staffNotificationEmails: next.list };
      setRecipients(next.list);
      setDraft("");
      setDraftError(null);
    }
    start(async () => {
      let res: ActionResult<void>;
      try {
        res = await saveCheckoutSettingsAction(handle, payload);
      } catch {
        // keep the page (and the unsaved edits) instead of falling through to the error screen
        return void toast.error("Checkout settings couldn't be saved. Check your connection and try again.");
      }
      if (!res.ok) {
        const fieldErrors = res.fieldErrors ?? {};
        setErrors(fieldErrors);
        return void toast.error(res.error, { description: Object.values(fieldErrors)[0]?.[0] });
      }
      setErrors({});
      setBaseline(JSON.stringify(payload));
      toast.success("Checkout settings saved");
      router.refresh();
    });
  };
  const discard = () => {
    setForm(JSON.parse(baseline));
    setErrors({});
    setDraft("");
    setDraftError(null);
  };

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={discard} />
      <AdminPage title="Checkout" subtitle="Choose what customers fill in at checkout and what happens after they place an order.">
        <div className="space-y-4">
          <Card title="Customer contact method">
            <Description>How customers identify themselves at checkout. Order updates and sign-in codes are sent here.</Description>
            <div className="flex items-center gap-3 rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2.5">
              <Mail className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
              <span className="text-[13px] font-medium">Email</span>
              <span className="ml-auto">
                <StatusBadge>Always required</StatusBadge>
              </span>
            </div>
            <p className="mt-2 text-xs text-[var(--p-text-subdued)]">Checking out with a phone number isn&apos;t available.</p>
          </Card>

          <Card title="Customer information">
            <Description>Choose which details customers fill in with their shipping address.</Description>
            <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
              <ChoiceList title="Full name" value={form.nameRequirement} options={NAME_REQUIREMENT_OPTIONS} onChange={(v) => set("nameRequirement", v)} />
              <ChoiceList title="Company name" value={form.company} options={FIELD_REQUIREMENT_OPTIONS} onChange={(v) => set("company", v)} />
              <ChoiceList title="Address line 2" description="Apartment, suite, unit, and similar." value={form.address2} options={FIELD_REQUIREMENT_OPTIONS} onChange={(v) => set("address2", v)} />
              <ChoiceList title="Shipping address phone number" description="Carriers may use it to reach the customer about a delivery." value={form.phone} options={FIELD_REQUIREMENT_OPTIONS} onChange={(v) => set("phone", v)} />
            </div>
          </Card>

          <Card title="Marketing options">
            <Description>Let customers subscribe to your email marketing while they check out.</Description>
            <div className="space-y-3">
              <CheckRow
                id="checkout-marketing-signup"
                label="Show a sign-up option at checkout"
                checked={form.marketingSignupEnabled}
                onChange={(on) => setForm((f) => ({ ...f, marketingSignupEnabled: on, marketingConsentPrechecked: on && f.marketingConsentPrechecked }))}
              />
              <div className="pl-6">
                <CheckRow
                  id="checkout-marketing-prechecked"
                  label="Preselect the sign-up option"
                  help="Some regions require customers to opt in on their own. Check the privacy rules where you sell before preselecting."
                  checked={form.marketingConsentPrechecked}
                  disabled={!form.marketingSignupEnabled}
                  onChange={(on) => set("marketingConsentPrechecked", on)}
                />
              </div>
            </div>
          </Card>

          <Card title="Order processing">
            <CheckRow
              id="checkout-hold-unpaid"
              label="Hold fulfillment for orders with manual payment until paid"
              help="Orders paid with a manual method, like cash on delivery or bank deposit, can't be fulfilled until you mark them as paid."
              checked={form.holdUnpaidFulfillment}
              onChange={(on) => set("holdUnpaidFulfillment", on)}
            />
          </Card>

          <Card title="Staff order notifications">
            <StaffRecipients
              value={form.staffNotificationEmails}
              onRemove={(email) => setRecipients(form.staffNotificationEmails.filter((e) => e !== email))}
              draft={draft}
              onDraftChange={(text) => {
                setDraft(text);
                if (draftError) setDraftError(null);
              }}
              onAdd={addDraft}
              draftError={draftError}
              inputRef={recipientInput}
              fallbackRecipient={fallbackRecipient}
              errors={errors}
            />
          </Card>

          <Card title="Abandoned checkouts">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="checkout-abandoned-enabled" className="text-[13px] font-normal text-[var(--p-text)]">
                  Send abandoned checkout emails
                </Label>
                <p id="checkout-abandoned-help" className="text-xs text-[var(--p-text-subdued)]">
                  Email customers who leave checkout before paying, with a link back to their cart.
                </p>
              </div>
              <Switch
                id="checkout-abandoned-enabled"
                aria-describedby="checkout-abandoned-help"
                checked={form.abandonedCheckoutEmailEnabled}
                onCheckedChange={(on) => set("abandonedCheckoutEmailEnabled", on)}
              />
            </div>
            <Field label="Send after" htmlFor="checkout-abandoned-delay" error={errors.abandonedCheckoutDelayMinutes?.[0]} help="The reminder is sent once, this long after the customer leaves checkout." className="mt-4 max-w-xs">
              <select
                id="checkout-abandoned-delay"
                disabled={!form.abandonedCheckoutEmailEnabled}
                className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm disabled:cursor-not-allowed disabled:bg-[var(--p-surface-secondary)] disabled:text-[var(--p-text-disabled)]"
                value={String(form.abandonedCheckoutDelayMinutes)}
                onChange={(e) => set("abandonedCheckoutDelayMinutes", Number(e.target.value) as AbandonedCheckoutDelay)}
              >
                {ABANDONED_CHECKOUT_DELAY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
          </Card>

          <Card title="Customer accounts">
            <Description>Decide whether customers sign in to an account when they check out.</Description>
            <ChoiceList title="Customer accounts" hideTitle value={form.customerAccounts} options={CUSTOMER_ACCOUNTS_OPTIONS} onChange={(v) => set("customerAccounts", v)} />
          </Card>
        </div>
      </AdminPage>
    </>
  );
}

function Description({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">{children}</p>;
}

/** Polaris-style radio group: a fieldset whose legend names the group, one native radio per option. */
function ChoiceList<T extends string>({
  title,
  hideTitle,
  description,
  value,
  options,
  onChange,
}: {
  title: string;
  hideTitle?: boolean;
  description?: string;
  value: T;
  options: readonly { value: T; label: string; help?: string }[];
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <fieldset className="min-w-0">
      <legend className={cn("text-[13px] font-medium", hideTitle && "sr-only")}>{title}</legend>
      {description && <p className="mt-0.5 text-xs text-[var(--p-text-subdued)]">{description}</p>}
      <div className={cn("space-y-2", !hideTitle && "mt-2")}>
        {options.map((o) => {
          const optionId = `${id}-${o.value}`;
          return (
            <div key={o.value} className="flex items-start gap-2">
              <input
                id={optionId}
                type="radio"
                name={id}
                value={o.value}
                checked={value === o.value}
                onChange={() => onChange(o.value)}
                aria-describedby={o.help ? `${optionId}-help` : undefined}
                className="mt-px size-4 shrink-0 cursor-pointer accent-[var(--p-primary)]"
              />
              <div className="min-w-0">
                <label htmlFor={optionId} className="cursor-pointer text-[13px] leading-5">
                  {o.label}
                </label>
                {o.help && (
                  <p id={`${optionId}-help`} className="text-xs text-[var(--p-text-subdued)]">
                    {o.help}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

function CheckRow({ id, label, help, checked, disabled, onChange }: { id: string; label: string; help?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={(c) => onChange(c === true)} aria-describedby={help ? `${id}-help` : undefined} />
      <div className="min-w-0">
        <label htmlFor={id} className={cn("text-[13px] leading-5", disabled ? "text-[var(--p-text-disabled)]" : "cursor-pointer")}>
          {label}
        </label>
        {help && (
          <p id={`${id}-help`} className="text-xs text-[var(--p-text-subdued)]">
            {help}
          </p>
        )}
      </div>
    </div>
  );
}

function StaffRecipients({
  value,
  onRemove,
  draft,
  onDraftChange,
  onAdd,
  draftError,
  inputRef,
  fallbackRecipient,
  errors,
}: {
  value: string[];
  onRemove: (email: string) => void;
  draft: string;
  onDraftChange: (text: string) => void;
  onAdd: () => void;
  draftError: string | null;
  inputRef: React.Ref<HTMLInputElement>;
  fallbackRecipient: string;
  errors: Errors;
}) {
  const full = value.length >= MAX_STAFF_NOTIFICATION_EMAILS;
  const error = draftError ?? errors.staffNotificationEmails?.[0] ?? null;

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-[var(--p-text-subdued)]">
        Everyone listed here gets an email when a new order is placed.
        {value.length === 0 && (
          <>
            {" "}
            With no recipients, new order emails go to <span className="font-medium text-[var(--p-text)]">{fallbackRecipient}</span>.
          </>
        )}
      </p>
      {value.length > 0 && (
        <ul aria-label="Staff notification recipients" className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
          {value.map((email, i) => {
            const rowError = errors[`staffNotificationEmails.${i}`]?.[0];
            return (
              <li key={email} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <Mail className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{email}</span>
                {rowError && <span className="text-xs text-[var(--p-critical)]">{rowError}</span>}
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${email}`} onClick={() => onRemove(email)}>
                  <X className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="checkout-recipient" className="text-[13px] font-normal text-[var(--p-text)]">
          Recipient email
        </Label>
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            id="checkout-recipient"
            type="email"
            autoComplete="off"
            placeholder="name@example.com"
            value={draft}
            disabled={full}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "checkout-recipient-error" : undefined}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onAdd();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={onAdd} disabled={full}>
            Add recipient
          </Button>
        </div>
        {error ? (
          <p id="checkout-recipient-error" className="text-xs text-[var(--p-critical)]">
            {error}
          </p>
        ) : (
          full && <p className="text-xs text-[var(--p-text-subdued)]">You&apos;ve reached the limit of {MAX_STAFF_NOTIFICATION_EMAILS} recipients.</p>
        )}
      </div>
    </div>
  );
}
