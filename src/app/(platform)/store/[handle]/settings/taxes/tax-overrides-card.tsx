"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useState, useTransition } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { deleteTaxOverrideAction, saveTaxOverrideAction } from "./actions";
import { CodeInput, ConfirmDelete, countryHelp, formatPercent, parsePercent, PercentInput, percentInputValue, PERCENT_ERROR, regionLabel, type TaxOverrideRow } from "./tax-ui";

type Draft = { isShipping: boolean; collectionId: string; countryCode: string; provinceCode: string; percent: string };
type Errors = Record<string, string[] | undefined>;

const where = (o: { countryCode: string; provinceCode: string | null }) => (o.provinceCode ? `${o.countryCode}-${o.provinceCode}` : o.countryCode);
const subject = (o: TaxOverrideRow) => (o.isShipping ? "shipping" : (o.collectionTitle ?? "collection"));

export function TaxOverridesCard({ handle, defaultCountry, overrides, collections }: { handle: string; defaultCountry: string; overrides: TaxOverrideRow[]; collections: { id: string; title: string }[] }) {
  const router = useRouter();
  const blank: Draft = { isShipping: false, collectionId: "", countryCode: defaultCountry, provinceCode: "", percent: "" };
  const [dialog, setDialog] = useState<{ open: boolean; id: string | null; draft: Draft }>({ open: false, id: null, draft: blank });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ open: boolean; override: TaxOverrideRow | null }>({ open: false, override: null });
  const [saving, startSave] = useTransition();
  const [deleting, startDelete] = useTransition();
  const draft = dialog.draft;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDialog((d) => ({ ...d, draft: { ...d.draft, [k]: v } }));
    // a field's message goes away once it's edited; switching the type also drops the collection's
    setErrors((e) => ({ ...e, [k]: undefined, ...(k === "isShipping" && { collectionId: undefined }) }));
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

  const openDialog = (o: TaxOverrideRow | null) => {
    setErrors({});
    setFormError(null);
    setDialog({
      open: true,
      id: o?.id ?? null,
      draft: o ? { isShipping: o.isShipping, collectionId: o.collectionId ?? "", countryCode: o.countryCode, provinceCode: o.provinceCode ?? "", percent: percentInputValue(o.percent) } : blank,
    });
  };

  const save = () => {
    const percent = parsePercent(draft.percent);
    if (percent === null) {
      setFormError(null);
      return setErrors({ percent: [PERCENT_ERROR] });
    }
    startSave(async () => {
      const res = await saveTaxOverrideAction(handle, dialog.id, {
        isShipping: draft.isShipping,
        collectionId: draft.isShipping ? null : draft.collectionId || null,
        countryCode: draft.countryCode,
        provinceCode: draft.provinceCode || null,
        percent,
      });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        setFormError(res.fieldErrors ? null : res.error);
        return void toast.error(res.error);
      }
      toast.success(dialog.id ? "Tax override saved" : "Tax override added");
      setDialog((d) => ({ ...d, open: false }));
      router.refresh();
    });
  };

  const remove = () => {
    const o = confirm.override;
    if (!o) return;
    startDelete(async () => {
      const res = await deleteTaxOverrideAction(handle, o.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Tax override deleted");
      setConfirm((c) => ({ ...c, open: false }));
      router.refresh();
    });
  };

  return (
    <>
      <Card
        title="Tax overrides"
        padded={false}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => openDialog(null)}>
            <Plus /> Add tax override
          </Button>
        }
      >
        <p className="px-4 pb-3 text-[13px] text-[var(--p-text-subdued)]">
          Charge a different rate for products in a collection, or for shipping, in a country or region. An override replaces the regular rates for the items it matches; when a product is in more than one overridden collection, the lowest rate applies.
        </p>
        {overrides.length === 0 ? (
          <div className="border-t border-[var(--p-border)] px-4 py-10 text-center">
            <p className="text-sm font-medium">No tax overrides</p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] text-[var(--p-text-subdued)]">Every product and shipping rate uses the regular rates above.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Tax overrides" className="w-full text-[13px] whitespace-nowrap">
              <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                <tr className="border-t border-[var(--p-border)]">
                  <th scope="col" className="px-4 py-2 font-medium">Applies to</th>
                  <th scope="col" className="px-2 py-2 font-medium">Country</th>
                  <th scope="col" className="px-2 py-2 font-medium">Region</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium sm:w-24">Rate</th>
                  <th scope="col" className="w-px px-4 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {overrides.map((o) => (
                  <tr key={o.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                    <td className="px-4 py-2">
                      <span className="flex items-center gap-2">
                        {o.isShipping ? <StatusBadge tone="info">Shipping</StatusBadge> : <StatusBadge>Collection</StatusBadge>}
                        {!o.isShipping && <span className="font-medium">{o.collectionTitle ?? "Deleted collection"}</span>}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      {o.countryName} <span className="font-mono text-xs text-[var(--p-text-subdued)]">{o.countryCode}</span>
                    </td>
                    <td className="px-2 py-2">{o.provinceCode ?? <span className="text-[var(--p-text-subdued)]">{regionLabel(null)}</span>}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{formatPercent(o.percent)}</td>
                    <td className="px-4 py-1">
                      <span className="flex justify-end gap-0.5">
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit ${subject(o)} override (${where(o)})`} onClick={() => openDialog(o)}>
                          <Pencil />
                        </Button>
                        <Button type="button" variant="ghost" size="icon-sm" className="hover:text-[var(--p-critical)]" aria-label={`Delete ${subject(o)} override (${where(o)})`} onClick={() => setConfirm({ open: true, override: o })}>
                          <Trash2 />
                        </Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog open={dialog.open} onOpenChange={(open) => !saving && setDialog((d) => ({ ...d, open }))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{dialog.id ? "Edit tax override" : "Add tax override"}</DialogTitle>
            <DialogDescription>Charge this rate instead of the regular rates for the destination.</DialogDescription>
          </DialogHeader>
          <form
            id="tax-override-form"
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
            <fieldset className="space-y-2 sm:col-span-2">
              <legend className="mb-1.5 text-[13px]">Applies to</legend>
              {[
                { key: "collection", value: false, label: "Products in a collection", help: "Products in the collection are taxed at this rate." },
                { key: "shipping", value: true, label: "Shipping rates", help: "Only charged when “Charge tax on shipping rates” is on." },
              ].map((choice) => (
                <label key={choice.key} className={cn("flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--p-border)] px-3 py-2 text-[13px]", draft.isShipping === choice.value && "border-[var(--p-border-strong)] bg-[var(--p-surface-secondary)]")}>
                  <input
                    type="radio"
                    name="tax-override-kind"
                    className="mt-0.5 accent-[var(--p-primary)]"
                    aria-labelledby={`tax-override-kind-${choice.key}`}
                    aria-describedby={`tax-override-kind-${choice.key}-help`}
                    checked={draft.isShipping === choice.value}
                    onChange={() => set("isShipping", choice.value)}
                  />
                  <span>
                    <span id={`tax-override-kind-${choice.key}`} className="font-medium">
                      {choice.label}
                    </span>
                    <span id={`tax-override-kind-${choice.key}-help`} className="block text-xs text-[var(--p-text-subdued)]">
                      {choice.help}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!draft.isShipping && (
              <Field
                label="Collection"
                htmlFor="tax-override-collection"
                className="sm:col-span-2"
                error={errors.collectionId?.[0]}
                help={
                  collections.length === 0 ? (
                    <>
                      You don&apos;t have any collections yet.{" "}
                      <Link href={`/store/${handle}/products/collections/new`} className="text-[var(--p-link)] hover:underline">
                        Create a collection
                      </Link>
                    </>
                  ) : undefined
                }
              >
                <select
                  id="tax-override-collection"
                  className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                  aria-invalid={!!errors.collectionId || undefined}
                  value={draft.collectionId}
                  onChange={(e) => set("collectionId", e.target.value)}
                >
                  <option value="">Select a collection</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Country code" htmlFor="tax-override-country" error={errors.countryCode?.[0]} help={countryHelp(draft.countryCode)}>
              <CodeInput id="tax-override-country" maxLength={2} value={draft.countryCode} onChange={(v) => set("countryCode", v)} invalid={!!errors.countryCode} />
            </Field>
            <Field label="Region code" htmlFor="tax-override-region" error={errors.provinceCode?.[0]} help="Optional. Blank covers the whole country">
              <CodeInput id="tax-override-region" maxLength={10} placeholder="All regions" value={draft.provinceCode} onChange={(v) => set("provinceCode", v)} invalid={!!errors.provinceCode} />
            </Field>
            <Field label="Tax rate" htmlFor="tax-override-percent" error={errors.percent?.[0]} help="Use 0 to charge no tax" className="sm:col-span-2">
              <PercentInput id="tax-override-percent" value={draft.percent} onChange={(v) => set("percent", v)} invalid={!!errors.percent} />
            </Field>
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setDialog((d) => ({ ...d, open: false }))}>
              Cancel
            </Button>
            <Button type="submit" form="tax-override-form" disabled={saving}>
              {saving ? "Saving…" : dialog.id ? "Save" : "Add tax override"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDelete
        open={confirm.open}
        onOpenChange={(open) => !deleting && setConfirm((c) => ({ ...c, open }))}
        pending={deleting}
        onConfirm={remove}
        title={confirm.override ? `Delete the ${subject(confirm.override)} override for ${where(confirm.override)}?` : "Delete tax override?"}
        description="Matching items go back to the regular rates for this destination."
      />
    </>
  );
}
