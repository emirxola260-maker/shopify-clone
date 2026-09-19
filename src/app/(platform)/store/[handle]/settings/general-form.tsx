"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveGeneralSettingsAction } from "./actions";

type General = {
  name: string; contactEmail: string; phone: string; description: string; ianaTimezone: string;
  unitSystem: "METRIC_SYSTEM" | "IMPERIAL_SYSTEM"; weightUnit: "GRAMS" | "KILOGRAMS" | "OUNCES" | "POUNDS";
  orderNumberFormatPrefix: string; orderNumberFormatSuffix: string; address1: string; city: string; zip: string; countryCode: string;
};

const TIMEZONES = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"];

export function GeneralForm({
  handle,
  currency,
  initial,
  metafields,
}: {
  handle: string;
  currency: string;
  initial: General;
  /** The shop's own custom data card, rendered on the server; it saves itself, not through the save bar below. */
  metafields?: React.ReactNode;
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const set = <K extends keyof General>(k: K, v: General[K]) => setForm((f) => ({ ...f, [k]: v }));
  const save = () =>
    start(async () => {
      const res = await saveGeneralSettingsAction(handle, form);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      setBaseline(JSON.stringify(form));
      toast.success("Settings saved");
      router.refresh();
    });
  return (
    <>
      <SaveBar dirty={JSON.stringify(form) !== baseline} saving={saving} onSave={save} onDiscard={() => setForm(JSON.parse(baseline))} />
      <AdminPage title="General">
        <div className="space-y-4">
          <Card title="Store details">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Store name" htmlFor="name" error={errors.name?.[0]}>
                <Input id="name" value={form.name} onChange={(e) => set("name", e.target.value)} />
              </Field>
              <Field label="Store contact email" htmlFor="contactEmail" error={errors.contactEmail?.[0]} help="Customers see this if you email them">
                <Input id="contactEmail" type="email" value={form.contactEmail} onChange={(e) => set("contactEmail", e.target.value)} />
              </Field>
              <Field label="Store phone" htmlFor="phone">
                <Input id="phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
              </Field>
              <Field label="Store currency" help="Changing the currency after you have orders isn't supported">
                <Input value={currency} disabled />
              </Field>
              <Field label="Store description" htmlFor="description" className="sm:col-span-2" help="Used by search engines when there's no page-specific description">
                <Textarea id="description" rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} />
              </Field>
            </div>
          </Card>
          {metafields}
          <Card title="Billing address">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Address" htmlFor="address1" className="sm:col-span-2">
                <Input id="address1" value={form.address1} onChange={(e) => set("address1", e.target.value)} />
              </Field>
              <Field label="City" htmlFor="city">
                <Input id="city" value={form.city} onChange={(e) => set("city", e.target.value)} />
              </Field>
              <Field label="Postal code" htmlFor="zip">
                <Input id="zip" value={form.zip} onChange={(e) => set("zip", e.target.value)} />
              </Field>
              <Field label="Country code" htmlFor="countryCode" error={errors.countryCode?.[0]}>
                <Input id="countryCode" maxLength={2} className="uppercase" value={form.countryCode} onChange={(e) => set("countryCode", e.target.value.toUpperCase())} />
              </Field>
            </div>
          </Card>
          <Card title="Store defaults">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Time zone" htmlFor="tz">
                <select id="tz" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={form.ianaTimezone} onChange={(e) => set("ianaTimezone", e.target.value)}>
                  {TIMEZONES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </Field>
              <Field label="Unit system" htmlFor="units">
                <select id="units" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={form.unitSystem} onChange={(e) => set("unitSystem", e.target.value as General["unitSystem"])}>
                  <option value="METRIC_SYSTEM">Metric system</option>
                  <option value="IMPERIAL_SYSTEM">Imperial system</option>
                </select>
              </Field>
              <Field label="Default weight unit" htmlFor="weightUnit">
                <select id="weightUnit" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={form.weightUnit} onChange={(e) => set("weightUnit", e.target.value as General["weightUnit"])}>
                  <option value="KILOGRAMS">Kilogram (kg)</option>
                  <option value="GRAMS">Gram (g)</option>
                  <option value="POUNDS">Pound (lb)</option>
                  <option value="OUNCES">Ounce (oz)</option>
                </select>
              </Field>
            </div>
          </Card>
          <Card title="Order ID">
            <p className="mb-3 text-xs text-[var(--p-text-subdued)]">Shown on the order page, customer pages, and customer order notifications.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Prefix" htmlFor="prefix">
                <Input id="prefix" value={form.orderNumberFormatPrefix} onChange={(e) => set("orderNumberFormatPrefix", e.target.value)} />
              </Field>
              <Field label="Suffix" htmlFor="suffix">
                <Input id="suffix" value={form.orderNumberFormatSuffix} onChange={(e) => set("orderNumberFormatSuffix", e.target.value)} />
              </Field>
            </div>
            <p className="mt-2 text-xs text-[var(--p-text-subdued)]">Your order ID will appear as {form.orderNumberFormatPrefix}1001{form.orderNumberFormatSuffix}, {form.orderNumberFormatPrefix}1002{form.orderNumberFormatSuffix}…</p>
          </Card>
        </div>
      </AdminPage>
    </>
  );
}
