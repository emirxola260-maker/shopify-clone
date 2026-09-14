"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useState, useTransition } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { deleteTaxRateAction, saveTaxRateAction } from "./actions";
import { CodeInput, ConfirmDelete, countryHelp, formatPercent, parsePercent, PercentInput, percentInputValue, PERCENT_ERROR, regionLabel, type TaxRateRow } from "./tax-ui";

type Draft = { countryCode: string; provinceCode: string; title: string; percent: string };
type Errors = Record<string, string[] | undefined>;

const TAX_NAMES = ["VAT", "GST", "HST", "PST", "QST", "Sales tax", "State tax", "County tax", "City tax"];

/** Rows grouped by country (server order), country-wide rows first inside each group. */
function groupByCountry(rates: TaxRateRow[]) {
  const groups = new Map<string, { code: string; name: string; rows: TaxRateRow[] }>();
  for (const r of rates) {
    const g = groups.get(r.countryCode) ?? { code: r.countryCode, name: r.countryName, rows: [] };
    g.rows.push(r);
    groups.set(r.countryCode, g);
  }
  for (const g of groups.values()) g.rows.sort((a, b) => (a.provinceCode ?? "").localeCompare(b.provinceCode ?? ""));
  return [...groups.values()];
}

const where = (r: { countryCode: string; provinceCode: string | null }) => (r.provinceCode ? `${r.countryCode}-${r.provinceCode}` : r.countryCode);

export function TaxRatesCard({ handle, defaultCountry, rates }: { handle: string; defaultCountry: string; rates: TaxRateRow[] }) {
  const router = useRouter();
  const blank: Draft = { countryCode: defaultCountry, provinceCode: "", title: "", percent: "" };
  const [dialog, setDialog] = useState<{ open: boolean; id: string | null; draft: Draft }>({ open: false, id: null, draft: blank });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ open: boolean; rate: TaxRateRow | null }>({ open: false, rate: null });
  const [saving, startSave] = useTransition();
  const [deleting, startDelete] = useTransition();
  const draft = dialog.draft;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDialog((d) => ({ ...d, draft: { ...d.draft, [k]: v } }));
    // a field's message goes away once it's edited; it comes back on the next save if still wrong
    setErrors((e) => ({ ...e, [k]: undefined }));
  };

  // transient dialogs close when a navigation hides this page (Next keeps visited routes mounted),
  // so history back/forward never brings back a half-filled form or a pending delete confirmation
  useLayoutEffect(
    () => () => {
      setDialog((d) => ({ ...d, open: false }));
      setConfirm((c) => ({ ...c, open: false }));
    },
    [],
  );

  const openDialog = (rate: TaxRateRow | null) => {
    setErrors({});
    setFormError(null);
    setDialog({
      open: true,
      id: rate?.id ?? null,
      draft: rate ? { countryCode: rate.countryCode, provinceCode: rate.provinceCode ?? "", title: rate.title, percent: percentInputValue(rate.percent) } : blank,
    });
  };

  const save = () => {
    const percent = parsePercent(draft.percent);
    if (percent === null) {
      setFormError(null);
      return setErrors({ percent: [PERCENT_ERROR] });
    }
    startSave(async () => {
      const res = await saveTaxRateAction(handle, dialog.id, { countryCode: draft.countryCode, provinceCode: draft.provinceCode || null, title: draft.title, percent });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        setFormError(res.fieldErrors ? null : res.error);
        return void toast.error(res.error);
      }
      toast.success(dialog.id ? "Tax rate saved" : "Tax rate added");
      setDialog((d) => ({ ...d, open: false }));
      router.refresh();
    });
  };

  const remove = () => {
    const rate = confirm.rate;
    if (!rate) return;
    startDelete(async () => {
      const res = await deleteTaxRateAction(handle, rate.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Tax rate deleted");
      setConfirm((c) => ({ ...c, open: false }));
      router.refresh();
    });
  };

  const groups = groupByCountry(rates);

  return (
    <>
      <Card
        title="Tax rates"
        padded={false}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => openDialog(null)}>
            <Plus /> Add tax rate
          </Button>
        }
      >
        <p className="px-4 pb-3 text-[13px] text-[var(--p-text-subdued)]">
          The rates checkout charges for each destination. A region&apos;s rates replace its country&apos;s rates, so a region that charges more than one tax (for example GST and PST) lists each one.
        </p>
        {groups.length === 0 ? (
          <div className="border-t border-[var(--p-border)] px-4 py-10 text-center">
            <p className="text-sm font-medium">No tax rates yet</p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] text-[var(--p-text-subdued)]">Add a rate for each country or region where you collect tax. Destinations without a rate aren&apos;t charged tax.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Tax rates" className="w-full text-[13px] whitespace-nowrap">
              <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                <tr className="border-t border-[var(--p-border)]">
                  {/* the group header names the country, so the code column is dropped on small screens */}
                  <th scope="col" className="hidden px-4 py-2 font-medium sm:table-cell sm:w-32">Country code</th>
                  <th scope="col" className="py-2 pr-2 pl-4 font-medium sm:w-44 sm:pl-2">Region</th>
                  <th scope="col" className="px-2 py-2 font-medium">Tax name</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium sm:w-24">Rate</th>
                  <th scope="col" className="w-px px-4 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.code}>
                  <tr className="border-t border-[var(--p-border)]">
                    <th scope="rowgroup" colSpan={5} className="px-4 pt-3 pb-1 text-left text-[13px] font-semibold">
                      {g.name}
                      <span className="ml-1.5 font-mono text-xs font-normal text-[var(--p-text-subdued)]">{g.code}</span>
                      <span className="ml-1.5 font-normal text-[var(--p-text-subdued)]">
                        · {g.rows.length} {g.rows.length === 1 ? "rate" : "rates"}
                      </span>
                    </th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-[var(--p-surface-hover)]">
                      <td className="hidden px-4 py-2 font-mono text-xs sm:table-cell">{r.countryCode}</td>
                      <td className="py-2 pr-2 pl-4 sm:pl-2">{r.provinceCode ?? <span className="text-[var(--p-text-subdued)]">{regionLabel(null)}</span>}</td>
                      <td className="px-2 py-2 font-medium">{r.title}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{formatPercent(r.percent)}</td>
                      <td className="px-4 py-1">
                        <span className="flex justify-end gap-0.5">
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit ${r.title} (${where(r)})`} onClick={() => openDialog(r)}>
                            <Pencil />
                          </Button>
                          <Button type="button" variant="ghost" size="icon-sm" className="hover:text-[var(--p-critical)]" aria-label={`Delete ${r.title} (${where(r)})`} onClick={() => setConfirm({ open: true, rate: r })}>
                            <Trash2 />
                          </Button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </Card>

      <Dialog open={dialog.open} onOpenChange={(open) => !saving && setDialog((d) => ({ ...d, open }))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{dialog.id ? "Edit tax rate" : "Add tax rate"}</DialogTitle>
            <DialogDescription>Leave the region blank to charge this rate across the whole country.</DialogDescription>
          </DialogHeader>
          <form
            id="tax-rate-form"
            noValidate
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {formError && (
              <p role="alert" className="rounded-lg bg-[var(--p-critical-bg)] px-3 py-2 text-[13px] text-[#8e1f0b] sm:col-span-2">
                {formError}
              </p>
            )}
            <Field label="Country code" htmlFor="tax-rate-country" error={errors.countryCode?.[0]} help={countryHelp(draft.countryCode)}>
              <CodeInput id="tax-rate-country" maxLength={2} value={draft.countryCode} onChange={(v) => set("countryCode", v)} invalid={!!errors.countryCode} />
            </Field>
            <Field label="Region code" htmlFor="tax-rate-region" error={errors.provinceCode?.[0]} help="Optional. State or province, e.g. CA, ON">
              <CodeInput id="tax-rate-region" maxLength={10} placeholder="All regions" value={draft.provinceCode} onChange={(v) => set("provinceCode", v)} invalid={!!errors.provinceCode} />
            </Field>
            <Field label="Tax name" htmlFor="tax-rate-title" error={errors.title?.[0]} help="Customers see this at checkout and on receipts">
              <Input id="tax-rate-title" list="tax-rate-names" autoComplete="off" maxLength={50} placeholder="e.g. VAT" value={draft.title} aria-invalid={!!errors.title || undefined} onChange={(e) => set("title", e.target.value)} />
              <datalist id="tax-rate-names">
                {TAX_NAMES.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </Field>
            <Field label="Tax rate" htmlFor="tax-rate-percent" error={errors.percent?.[0]} help="Up to 4 decimals, e.g. 8.875">
              <PercentInput id="tax-rate-percent" value={draft.percent} onChange={(v) => set("percent", v)} invalid={!!errors.percent} />
            </Field>
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setDialog((d) => ({ ...d, open: false }))}>
              Cancel
            </Button>
            <Button type="submit" form="tax-rate-form" disabled={saving}>
              {saving ? "Saving…" : dialog.id ? "Save" : "Add tax rate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDelete
        open={confirm.open}
        onOpenChange={(open) => !deleting && setConfirm((c) => ({ ...c, open }))}
        pending={deleting}
        onConfirm={remove}
        title={confirm.rate ? `Delete ${confirm.rate.title} for ${where(confirm.rate)}?` : "Delete tax rate?"}
        description="New checkouts to this destination stop charging this rate. Orders already placed keep the tax they were charged."
      />
    </>
  );
}
