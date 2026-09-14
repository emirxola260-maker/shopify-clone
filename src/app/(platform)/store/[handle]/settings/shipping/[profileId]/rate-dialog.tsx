"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Field, MoneyInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { saveRateAction } from "../actions";
import { conditionBounds, rateProblem, type RateCondition, type RateView } from "../format";

type ConditionKind = "none" | "price" | "weight";

const KINDS: { value: ConditionKind; label: string; help: string }[] = [
  { value: "none", label: "No conditions", help: "Always offered in this zone" },
  { value: "price", label: "Based on order price", help: "e.g. free shipping on orders over $50" },
  { value: "weight", label: "Based on item weight", help: "e.g. a heavier rate above 2 kg" },
];

function initialState(rate: RateView | null) {
  const price = conditionBounds(rate?.conditions ?? [], "TOTAL_PRICE");
  const weight = conditionBounds(rate?.conditions ?? [], "TOTAL_WEIGHT");
  const kind: ConditionKind = price.min != null || price.max != null ? "price" : weight.min != null || weight.max != null ? "weight" : "none";
  return {
    name: rate?.name ?? "",
    description: rate?.description ?? "",
    price: rate?.price ?? 0,
    kind,
    priceMin: price.min,
    priceMax: price.max,
    weightMin: weight.min == null ? "" : String(weight.min),
    weightMax: weight.max == null ? "" : String(weight.max),
  };
}

/** Add or edit a flat rate; optional min/max conditions on order price or total weight. */
export function RateDialog({ handle, currency, zone, rate, onClose }: { handle: string; currency: string; zone: { id: string; name: string }; rate: RateView | null; onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState(() => initialState(rate));
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [saving, start] = useTransition();
  const idPrefix = useId();
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const buildConditions = (): { conditions: RateCondition[]; error?: string } => {
    const range = (field: RateCondition["field"], min: number | null, max: number | null) => {
      if (min == null && max == null) return { conditions: [], error: "Enter a minimum, a maximum, or both" };
      const conditions: RateCondition[] = [];
      if (min != null) conditions.push({ field, operator: "GREATER_THAN_OR_EQUAL_TO", value: min });
      if (max != null) conditions.push({ field, operator: "LESS_THAN_OR_EQUAL_TO", value: max });
      return { conditions };
    };
    if (form.kind === "price") return range("TOTAL_PRICE", form.priceMin, form.priceMax);
    if (form.kind === "weight") {
      const grams = (s: string) => (s.trim() === "" ? null : /^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);
      const min = grams(form.weightMin);
      const max = grams(form.weightMax);
      if (Number.isNaN(min) || Number.isNaN(max)) return { conditions: [], error: "Enter weights as whole grams" };
      return range("TOTAL_WEIGHT", min, max);
    }
    return { conditions: [] };
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const { conditions, error } = buildConditions();
    const problem = rateProblem({ price: form.price, conditions: error ? [] : conditions }, currency);
    const next = {
      name: form.name.trim() ? undefined : "Rate name can't be blank",
      price: problem?.field === "price" ? problem.message : undefined,
      conditions: error ?? (problem?.field === "conditions" ? problem.message : undefined),
    };
    setErrors(next);
    if (next.name || next.price || next.conditions) return;
    start(async () => {
      const res = await saveRateAction(handle, zone.id, rate?.id ?? null, {
        name: form.name.trim(),
        description: form.description.trim() || null,
        price: form.price,
        active: rate?.active ?? true,
        conditions,
      });
      if (!res.ok) {
        // zod paths can be nested ("conditions.0.value"); show each under its top-level field
        const first = (key: string) => Object.entries(res.fieldErrors ?? {}).find(([k]) => k === key || k.startsWith(`${key}.`))?.[1][0];
        setErrors({ name: first("name"), price: first("price"), conditions: first("conditions") });
        return void toast.error(res.error);
      }
      toast.success(rate ? "Rate saved" : "Rate added");
      onClose();
      router.refresh();
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{rate ? "Edit rate" : "Add rate"}</DialogTitle>
            <DialogDescription>Shipping zone: {zone.name}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Rate name" htmlFor="rateName" error={errors.name} className="sm:col-span-2" help="Customers see this at checkout.">
              <Input id="rateName" autoFocus maxLength={100} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Standard, Express" />
            </Field>
            <Field label="Description" htmlFor="rateDescription" className="sm:col-span-2" help="Optional, e.g. 3 to 5 business days">
              <Input id="rateDescription" maxLength={200} value={form.description} onChange={(e) => set("description", e.target.value)} />
            </Field>
            <Field label="Price" htmlFor="ratePrice" error={errors.price}>
              <div className="flex gap-2">
                <div className="flex-1">
                  <MoneyInput id="ratePrice" currency={currency} value={form.price} onChange={(v) => set("price", v ?? 0)} />
                </div>
                <Button type="button" variant="outline" onClick={() => set("price", 0)} aria-pressed={form.price === 0}>
                  Free
                </Button>
              </div>
            </Field>
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[13px] font-medium">Conditions</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {KINDS.map((k) => (
                <label
                  key={k.value}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--p-border)] px-3 py-2 text-[13px]",
                    form.kind === k.value && "border-[var(--p-border-strong)] bg-[var(--p-surface-selected)]",
                  )}
                >
                  <input
                    type="radio"
                    name="rateConditionKind"
                    className="mt-0.5"
                    aria-labelledby={`${idPrefix}-${k.value}`}
                    aria-describedby={`${idPrefix}-${k.value}-help`}
                    checked={form.kind === k.value}
                    onChange={() => set("kind", k.value)}
                  />
                  <span>
                    <span id={`${idPrefix}-${k.value}`}>{k.label}</span>
                    <span id={`${idPrefix}-${k.value}-help`} className="block text-xs text-[var(--p-text-subdued)]">
                      {k.help}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {form.kind === "price" && (
              <div className="grid gap-3 pt-1 sm:grid-cols-2">
                <Field label="Minimum order price" htmlFor="rateMinPrice">
                  <MoneyInput id="rateMinPrice" currency={currency} allowEmpty placeholder="No minimum" value={form.priceMin} onChange={(v) => set("priceMin", v)} />
                </Field>
                <Field label="Maximum order price" htmlFor="rateMaxPrice">
                  <MoneyInput id="rateMaxPrice" currency={currency} allowEmpty placeholder="No maximum" value={form.priceMax} onChange={(v) => set("priceMax", v)} />
                </Field>
              </div>
            )}
            {form.kind === "weight" && (
              <div className="grid gap-3 pt-1 sm:grid-cols-2">
                <Field label="Minimum weight" htmlFor="rateMinWeight">
                  <WeightInput id="rateMinWeight" value={form.weightMin} onChange={(v) => set("weightMin", v)} placeholder="No minimum" />
                </Field>
                <Field label="Maximum weight" htmlFor="rateMaxWeight">
                  <WeightInput id="rateMaxWeight" value={form.weightMax} onChange={(v) => set("weightMax", v)} placeholder="No maximum" />
                </Field>
              </div>
            )}
            {errors.conditions && <p className="text-xs text-[var(--p-critical)]">{errors.conditions}</p>}
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : rate ? "Save" : "Add rate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WeightInput({ id, value, onChange, placeholder }: { id: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Input id={id} inputMode="numeric" className="pr-8" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ""))} />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--p-text-subdued)]">g</span>
    </div>
  );
}
