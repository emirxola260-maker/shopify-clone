"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, TagInput } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { emptyAddressForm, isBlankAddress, NOTE_MAX, type AddressFormValue } from "@/lib/customers/schemas";
import { AddressFields, addressErrors } from "../_lib/address-fields";
import { UNEXPECTED_ERROR } from "../_lib/use-customer-action";
import { createCustomerAction } from "../actions";

type FormState = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  acceptsMarketing: boolean;
  taxExempt: boolean;
  note: string;
  tags: string[];
  address: AddressFormValue;
};

const initialState = (country: string): FormState => ({
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  acceptsMarketing: false,
  taxExempt: false,
  note: "",
  tags: [],
  address: emptyAddressForm(country),
});

/** New customer (Shopify "Add customer"): overview, optional default address, tax details, notes and tags. */
export function CustomerForm({ handle, defaultCountry, tagSuggestions }: { handle: string; defaultCountry: string; tagSuggestions: string[] }) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() => initialState(defaultCountry));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const blank = JSON.stringify(initialState(defaultCountry));
  const dirty = JSON.stringify(form) !== blank;
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  const err = (key: string) => errors[key]?.[0] ?? null;

  const save = () =>
    start(async () => {
      setErrors({});
      const { address, ...rest } = form;
      let res;
      try {
        res = await createCustomerAction(handle, { ...rest, address: isBlankAddress(address) ? null : address });
      } catch {
        toast.error(UNEXPECTED_ERROR);
        return;
      }
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        toast.error(res.error);
        return;
      }
      toast.success("Customer created");
      // Next keeps visited routes mounted (hidden); reset so "Add customer" starts blank next time
      setForm(initialState(defaultCountry));
      router.replace(`/store/${handle}/customers/${res.data.id}`);
    });

  const discard = () => {
    setForm(initialState(defaultCountry));
    setErrors({});
  };

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={discard} />
      <AdminPage title="New customer" backHref={`/store/${handle}/customers`} narrow>
        <form
          className="space-y-4"
          aria-label="New customer"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Card title="Customer overview">
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="First name" htmlFor="customer-firstName" error={err("firstName")}>
                  <Input id="customer-firstName" autoComplete="off" value={form.firstName} onChange={(e) => set("firstName", e.target.value)} aria-invalid={err("firstName") ? true : undefined} />
                </Field>
                <Field label="Last name" htmlFor="customer-lastName" error={err("lastName")}>
                  <Input id="customer-lastName" autoComplete="off" value={form.lastName} onChange={(e) => set("lastName", e.target.value)} aria-invalid={err("lastName") ? true : undefined} />
                </Field>
              </div>
              <Field label="Email" htmlFor="customer-email" error={err("email")}>
                <Input id="customer-email" type="email" autoComplete="off" value={form.email} onChange={(e) => set("email", e.target.value)} aria-invalid={err("email") ? true : undefined} />
              </Field>
              <Field label="Phone number" htmlFor="customer-phone" error={err("phone")} help="Include the country code, like +1 555 010 2030">
                <Input id="customer-phone" type="tel" autoComplete="off" value={form.phone} onChange={(e) => set("phone", e.target.value)} aria-invalid={err("phone") ? true : undefined} />
              </Field>
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={form.acceptsMarketing} onCheckedChange={(c) => set("acceptsMarketing", c === true)} />
                <span>
                  Customer agreed to receive marketing emails.
                  <span className="block text-xs text-[var(--p-text-subdued)]">Only tick this when the customer asked you to, for example in person.</span>
                </span>
              </label>
            </div>
          </Card>

          <Card title="Default address">
            <p className="mb-3 text-xs text-[var(--p-text-subdued)]">The primary address of this customer. Leave it empty to add one later.</p>
            <AddressFields idPrefix="new-customer-address" value={form.address} onChange={(a) => set("address", a)} errors={addressErrors(errors, "address.")} />
          </Card>

          <Card title="Tax details">
            <label className="flex items-start justify-between gap-3 text-[13px]" htmlFor="customer-taxExempt">
              <span>
                <span className="block font-medium">Tax exempt</span>
                <span className="block text-[var(--p-text-subdued)]">Don&apos;t collect tax on this customer&apos;s orders</span>
              </span>
              <Switch id="customer-taxExempt" checked={form.taxExempt} onCheckedChange={(c) => set("taxExempt", c)} aria-label="Tax exempt" />
            </label>
          </Card>

          <div className="grid gap-4 sm:grid-cols-2">
            <Card title="Notes">
              <Field label="Note" htmlFor="customer-note" error={err("note")} help="Only staff can see notes">
                <Textarea id="customer-note" rows={3} maxLength={NOTE_MAX} value={form.note} onChange={(e) => set("note", e.target.value)} />
              </Field>
            </Card>
            <Card title="Tags">
              <Field error={err("tags") ?? Object.entries(errors).find(([k]) => k.startsWith("tags."))?.[1]?.[0] ?? null}>
                <TagInput value={form.tags} onChange={(t) => set("tags", t)} suggestions={tagSuggestions} ariaLabel="Customer tags" />
              </Field>
            </Card>
          </div>

          <div className="flex justify-end gap-2 border-t border-[var(--p-border)] pt-4">
            <Button type="button" variant="outline" disabled={saving} onClick={() => router.push(`/store/${handle}/customers`)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save customer"}
            </Button>
          </div>
        </form>
      </AdminPage>
    </>
  );
}
