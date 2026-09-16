"use client";

import { useId, useState } from "react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CustomerPicker } from "../_lib/customer-picker";
import { useGiftCardAction } from "../_lib/use-gift-card-action";
import type { PickerCustomer } from "../_lib/types";
import { updateGiftCardAction } from "../actions";

type Form = { expires: "never" | "date"; expiresOn: string; customer: PickerCustomer | null; note: string };

const radioClass = "size-4 accent-[var(--p-primary)]";

/**
 * The editable half of a gift card: who it belongs to, when it expires and the staff-only note.
 * Everything else about a card (its balance, its code) changes through its own action.
 */
export function GiftCardDetailsForm({
  handle,
  giftCardId,
  initial,
  today,
  canWrite,
  canPickCustomers,
}: {
  handle: string;
  giftCardId: string;
  initial: Form;
  /** "YYYY-MM-DD" in the store's time zone: the earliest expiry that can be chosen */
  today: string;
  canWrite: boolean;
  canPickCustomers: boolean;
}) {
  const [form, setForm] = useState<Form>(initial);
  const [saved, setSaved] = useState<Form>(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const { pending, run } = useGiftCardAction();
  const dateId = useId();
  const noteId = useId();
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const save = () => {
    if (form.expires === "date" && !form.expiresOn) return setErrors({ expiresOn: ["Choose an expiry date"] });
    setErrors({});
    const payload = { note: form.note.trim() || null, expiresOn: form.expires === "date" ? form.expiresOn : null, customerId: form.customer?.id ?? null };
    run(() => updateGiftCardAction(handle, giftCardId, payload), {
      success: "Gift card updated",
      onSuccess: () => setSaved(form),
      onError: (res) => {
        if (res.fieldErrors) setErrors(res.fieldErrors);
        return false;
      },
    });
  };

  return (
    <Card
      title="Details"
      actions={
        canWrite && dirty ? (
          <span className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setForm(saved)}>
              Discard
            </Button>
            <Button type="button" size="sm" disabled={pending} onClick={save}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </span>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <Field label="Customer" error={errors.customerId?.[0] ?? null}>
          {canWrite && canPickCustomers ? (
            <CustomerPicker handle={handle} value={form.customer} onChange={(c) => set("customer", c)} disabled={pending} />
          ) : (
            <p className="text-[13px] text-[var(--p-text-subdued)]">{form.customer?.name ?? "No customer"}</p>
          )}
        </Field>

        <fieldset className="space-y-2" disabled={!canWrite || pending}>
          <legend className="mb-1 text-[13px] font-medium">Expiry</legend>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="radio" name="gift-card-expires" className={radioClass} checked={form.expires === "never"} onChange={() => setForm((f) => ({ ...f, expires: "never" }))} />
            No expiry
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="radio" name="gift-card-expires" className={radioClass} checked={form.expires === "date"} onChange={() => setForm((f) => ({ ...f, expires: "date" }))} />
            Expires on
          </label>
          {form.expires === "date" && (
            <Field label="Expiry date" htmlFor={dateId} error={errors.expiresOn?.[0] ?? null} className="max-w-[220px]">
              <Input id={dateId} type="date" min={today} value={form.expiresOn} onChange={(e) => set("expiresOn", e.target.value)} aria-invalid={errors.expiresOn ? true : undefined} />
            </Field>
          )}
        </fieldset>

        <Field label="Note" htmlFor={noteId} help="Only staff can see this." error={errors.note?.[0] ?? null}>
          <Textarea id={noteId} rows={3} maxLength={1000} value={form.note} disabled={!canWrite || pending} onChange={(e) => set("note", e.target.value)} />
        </Field>
      </div>
    </Card>
  );
}
