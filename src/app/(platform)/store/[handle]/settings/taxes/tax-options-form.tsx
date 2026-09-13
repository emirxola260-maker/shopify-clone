"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { SaveBar } from "@/components/admin/save-bar";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatMoney, minorUnitDigits } from "@/lib/money";
import { saveTaxOptionsAction } from "./actions";

type Options = { taxesIncluded: boolean; taxShipping: boolean };

export function TaxOptionsForm({ handle, currency, initial }: { handle: string; currency: string; initial: Options }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [saving, start] = useTransition();
  const dirty = form.taxesIncluded !== baseline.taxesIncluded || form.taxShipping !== baseline.taxShipping;

  const save = () =>
    start(async () => {
      const res = await saveTaxOptionsAction(handle, form);
      if (!res.ok) return void toast.error(res.error);
      setBaseline(form);
      toast.success("Tax settings saved");
      router.refresh();
    });

  // worked example with a 20% rate on a 100.00 product, so the choice is concrete
  const price = 100 * 10 ** minorUnitDigits(currency);
  const example = form.taxesIncluded
    ? `With a 20% rate, a product priced at ${formatMoney(price, currency)} sells for ${formatMoney(price, currency)}, of which ${formatMoney(Math.round((price * 20) / 120), currency)} is tax.`
    : `With a 20% rate, a product priced at ${formatMoney(price, currency)} sells for ${formatMoney(price + price / 5, currency)}: tax is added at checkout.`;

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setForm(baseline)} />
      <Card title="Tax calculations">
        <p className="mb-1 text-[13px] text-[var(--p-text-subdued)]">Choose how tax shows up in your prices and whether shipping is taxed.</p>
        <div className="divide-y divide-[var(--p-border)]">
          <OptionRow
            id="taxesIncluded"
            label="Include sales tax in product price and shipping rate"
            checked={form.taxesIncluded}
            onChange={(v) => setForm((f) => ({ ...f, taxesIncluded: v }))}
            help={
              <>
                Prices you set already contain tax, as is usual where VAT or GST applies. Checkout shows the tax portion instead of adding it on top.
                <span className="mt-1 block text-[var(--p-text)]">{example}</span>
              </>
            }
          />
          <OptionRow
            id="taxShipping"
            label="Charge tax on shipping rates"
            checked={form.taxShipping}
            onChange={(v) => setForm((f) => ({ ...f, taxShipping: v }))}
            help="Shipping is taxed at the destination's rate, or at a shipping override when one matches. Leave off where shipping isn't taxable."
          />
        </div>
      </Card>
    </>
  );
}

function OptionRow({ id, label, help, checked, onChange }: { id: string; label: string; help: React.ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 first:pt-2 last:pb-0">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="text-[13px] leading-5 font-medium">
          {label}
        </Label>
        <p id={`${id}-help`} className="text-xs text-[var(--p-text-subdued)]">
          {help}
        </p>
      </div>
      <Switch id={id} className="mt-0.5" checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-help`} />
    </div>
  );
}
