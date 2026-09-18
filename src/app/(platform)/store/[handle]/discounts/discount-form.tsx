"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { AlertCircle, Search } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, MoneyInput } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { discountInputSchema, KIND_LABELS, type DiscountStatus } from "@/lib/schemas/discount";
import { parseInput } from "@/lib/action";
import { formatMoney } from "@/lib/money";
import { deleteDiscountsAction, saveDiscountAction, setDiscountsActiveAction } from "./actions";
import { countryName } from "./countries";
import { CheckRow, IntInput, PercentInput, RadioOption, Segmented, SelectedList, useBrowserClock } from "./form-controls";
import { isoToLocalInput, localInputToIso, randomCode, summaryOf, toFormState, toPayload, type DiscountFormInput, type FormState } from "./form-model";
import { CountryPicker, ResourcePicker, type PickerItem, type PickerResource } from "./resource-picker";
import { DiscountStatusBadge } from "./status-badge";
import { CLASS_LABELS, describeDiscount } from "./summary";

type Labels = { products: Record<string, string>; collections: Record<string, string>; customers: Record<string, string> };
type Items = FormState["customerGets"];
type PickerTarget = "gets" | "buys" | "customers";

const EMPTY_LABELS: Labels = { products: {}, collections: {}, customers: {} };

/** Changing a field clears its own errors plus the errors of the inputs it controls. */
const RELATED_ERRORS: Partial<Record<keyof FormState, string[]>> = {
  method: ["code", "title"],
  valueType: ["percentageBps", "amount"],
  bxgyValue: ["percentageBps", "amount"],
  customerBuysValueType: ["customerBuysQuantity", "customerBuysAmount"],
  minimumRequirementType: ["minimumSubtotal", "minimumQuantity"],
  customerSelectionType: ["customerIds"],
  destinationSelectionType: ["destinationCountryCodes"],
  limitTotal: ["usageLimit"],
  limitPerOrder: ["usesPerOrderLimit"],
  excludeRates: ["maximumShippingPrice"],
  hasEndDate: ["endsAt"],
  startsAt: ["endsAt"],
};
const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const SELECT_CLASS = "h-8 w-full rounded-lg border border-input bg-white px-2 text-[13px]";

export function DiscountForm(props: {
  handle: string;
  currency: string;
  discountId: string | null;
  initial: DiscountFormInput;
  labels?: Labels;
  status?: DiscountStatus;
  usageCount?: number;
  totalSales?: number;
}) {
  const { handle, currency, discountId } = props;
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() => toFormState(props.initial));
  const [baseline, setBaseline] = useState(() => JSON.stringify(toFormState(props.initial)));
  const [labels, setLabels] = useState<Labels>(props.labels ?? EMPTY_LABELS);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [picker, setPicker] = useState<{ resource: PickerResource; target: PickerTarget; query: string } | null>(null);
  const [countriesOpen, setCountriesOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, start] = useTransition();
  const { today, timeZone } = useBrowserClock();
  // Visited routes stay mounted (hidden), so a "new" and an edit form can coexist in the
  // document: element ids and radio group names must be unique per form instance.
  const uid = useId();
  const fid = (key: string) => `${uid}${key}`;

  const dirty = JSON.stringify(form) !== baseline;
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    const keys = [k as string, ...(RELATED_ERRORS[k] ?? [])];
    setErrors((current) => {
      const kept = Object.entries(current).filter(([key]) => !keys.some((x) => key === x || key.startsWith(`${x}.`)));
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });
  };
  const errorFor = (key: string) => errors[key]?.[0] ?? Object.entries(errors).find(([k]) => k.startsWith(`${key}.`))?.[1][0];
  const kind = form.kind;
  const bxgy = kind === "BUY_X_GET_Y";
  const shipping = kind === "FREE_SHIPPING";
  const productsKind = kind === "AMOUNT_OFF_PRODUCTS";
  const moneySymbol = new Intl.NumberFormat("en", { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;

  const save = () =>
    start(async () => {
      const { payload, errors: local } = toPayload(form);
      const parsed = parseInput(discountInputSchema, payload);
      const found = { ...(parsed.ok ? {} : parsed.fieldErrors), ...local };
      if (Object.keys(found).length) {
        setErrors(found);
        return void toast.error("Please fix the highlighted fields.");
      }
      let res: Awaited<ReturnType<typeof saveDiscountAction>>;
      try {
        res = await saveDiscountAction(handle, discountId, payload);
      } catch {
        // keep the page (and the unsaved edits) instead of falling through to the error screen
        return void toast.error("Discount couldn't be saved. Check your connection and try again.");
      }
      if (!res.ok) {
        setErrors(res.fieldErrors ?? (form.method === "CODE" && res.error.startsWith("The code") ? { code: [res.error] } : {}));
        return void toast.error(res.error);
      }
      setErrors({});
      toast.success(discountId ? "Discount saved" : "Discount created");
      if (!discountId) {
        // visited routes stay mounted: leave the "new" form blank for the next visit
        const blank = toFormState(props.initial);
        setForm(blank);
        setBaseline(JSON.stringify(blank));
        router.replace(`/store/${handle}/discounts/${res.data.id}`);
      } else {
        setBaseline(JSON.stringify(form));
        router.refresh();
      }
    });

  const discard = () => {
    setForm(JSON.parse(baseline));
    setErrors({});
  };

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string, after?: () => void) =>
    start(async () => {
      const res = await fn().catch(() => ({ ok: false, error: "Something went wrong. Check your connection and try again." }));
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong");
      toast.success(success);
      if (after) after();
      else router.refresh();
    });

  // ── item selections (products / collections / customers) ──
  const itemsOf = (target: "gets" | "buys"): Items => (target === "gets" ? form.customerGets : (form.customerBuys ?? { type: "PRODUCTS", productIds: [], collectionIds: [] }));
  const setItems = (target: "gets" | "buys", next: Items) => (target === "gets" ? set("customerGets", next) : set("customerBuys", next));
  const selectedFor = (target: PickerTarget): PickerItem[] => {
    if (target === "customers") return form.customerIds.map((id) => ({ id, title: labels.customers[id] ?? "Customer" }));
    const sel = itemsOf(target);
    return sel.type === "PRODUCTS" ? sel.productIds.map((id) => ({ id, title: labels.products[id] ?? "Product" })) : sel.collectionIds.map((id) => ({ id, title: labels.collections[id] ?? "Collection" }));
  };
  const applyPicked = (target: PickerTarget, resource: PickerResource, list: PickerItem[]) => {
    setLabels((l) => ({ ...l, [resource]: { ...l[resource], ...Object.fromEntries(list.map((i) => [i.id, i.title])) } }));
    const idList = list.map((i) => i.id);
    if (target === "customers") return set("customerIds", idList);
    const sel = itemsOf(target);
    setItems(target, sel.type === "PRODUCTS" ? { ...sel, productIds: idList } : { ...sel, collectionIds: idList });
  };
  const removeItem = (target: PickerTarget, id: string) => {
    if (target === "customers") return set("customerIds", form.customerIds.filter((x) => x !== id));
    const sel = itemsOf(target);
    setItems(target, { ...sel, productIds: sel.productIds.filter((x) => x !== id), collectionIds: sel.collectionIds.filter((x) => x !== id) });
  };

  const itemsSection = (target: "gets" | "buys", browseLabel: string, errorKey: string) => {
    const sel = itemsOf(target);
    if (sel.type === "ALL") return null;
    const resource: PickerResource = sel.type === "PRODUCTS" ? "products" : "collections";
    const error = errorFor(errorKey);
    return (
      <div className="space-y-2">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
            <Input
              aria-label={`${browseLabel.replace("Browse", "Search")} to add`}
              placeholder={`Search ${resource}`}
              className="pl-8"
              value=""
              onChange={(e) => setPicker({ resource, target, query: e.target.value })}
            />
          </div>
          <Button type="button" variant="outline" aria-label={browseLabel} onClick={() => setPicker({ resource, target, query: "" })}>
            Browse
          </Button>
        </div>
        <SelectedList items={selectedFor(target)} onRemove={(id) => removeItem(target, id)} />
        {error && <p className="text-xs text-[var(--p-critical)]">{error}</p>}
      </div>
    );
  };

  const itemsTypeSelect = (target: "gets" | "buys", id: string, label: string, allowAll: boolean) => (
    <select id={id} aria-label={label} className={SELECT_CLASS} value={itemsOf(target).type} onChange={(e) => setItems(target, { ...itemsOf(target), type: e.target.value as Items["type"] })}>
      {allowAll && <option value="ALL">All products</option>}
      <option value="COLLECTIONS">Specific collections</option>
      <option value="PRODUCTS">Specific products</option>
    </select>
  );

  // ── summary ──
  const details = describeDiscount(summaryOf(form), currency);
  const activeLine = (() => {
    if (!today || !form.startsAt) return null;
    const startDate = new Date(form.startsAt);
    const startText = startDate.toDateString() === today ? "today" : DATE_FORMAT.format(startDate);
    return form.hasEndDate && form.endsAt ? `Active from ${startText} until ${DATE_FORMAT.format(new Date(form.endsAt))}` : `Active from ${startText}`;
  })();
  const errorMessages = [...new Set(Object.values(errors).flat())];
  const heading = discountId ? (form.method === "CODE" ? form.code : form.title) || "Untitled discount" : "Create discount";
  const combinationsIntro = `This ${CLASS_LABELS[kind].toLowerCase()} can be combined with:`;

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={discard} />
      <AdminPage
        backHref={`/store/${handle}/discounts`}
        title={
          <span className="flex items-center gap-2">
            <span className="truncate">{heading}</span>
            {props.status && <DiscountStatusBadge status={props.status} />}
          </span>
        }
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-4">
            {errorMessages.length > 0 && (
              <div role="alert" className="flex gap-2 rounded-xl border border-[#fcb9b0] bg-[var(--p-critical-bg)] px-4 py-3 text-[13px] text-[#8e1f0b]">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <div>
                  <p className="font-semibold">
                    {errorMessages.length === 1 ? "There is 1 error with this discount:" : `There are ${errorMessages.length} errors with this discount:`}
                  </p>
                  <ul className="mt-1 list-disc pl-4">
                    {errorMessages.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            <Card title={KIND_LABELS[kind]} actions={<span className="text-xs text-[var(--p-text-subdued)]">{CLASS_LABELS[kind]}</span>}>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <p className="text-[13px]">Method</p>
                  <Segmented
                    label="Method"
                    value={form.method}
                    onChange={(m) => set("method", m)}
                    options={[
                      { value: "CODE", label: "Discount code" },
                      { value: "AUTOMATIC", label: "Automatic discount" },
                    ]}
                  />
                </div>
                {form.method === "CODE" ? (
                  <Field label="Discount code" htmlFor={fid("discount-code")} error={errorFor("code")} help="Customers must enter this code at checkout.">
                    <div className="flex gap-2">
                      <Input id={fid("discount-code")} autoComplete="off" spellCheck={false} aria-invalid={!!errorFor("code") || undefined} value={form.code} onChange={(e) => set("code", e.target.value)} />
                      <Button type="button" variant="outline" onClick={() => set("code", randomCode())}>
                        Generate random code
                      </Button>
                    </div>
                  </Field>
                ) : (
                  <Field label="Title" htmlFor={fid("discount-title")} error={errorFor("title")} help="Customers will see this in their cart and at checkout.">
                    <Input id={fid("discount-title")} aria-invalid={!!errorFor("title") || undefined} value={form.title} onChange={(e) => set("title", e.target.value)} />
                  </Field>
                )}
              </div>
            </Card>

            {(productsKind || kind === "AMOUNT_OFF_ORDER") && (
              <Card title="Discount value">
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Segmented
                      label="Value type"
                      value={form.valueType}
                      onChange={(v) => set("valueType", v)}
                      options={[
                        { value: "PERCENTAGE", label: "Percentage" },
                        { value: "FIXED_AMOUNT", label: "Fixed amount" },
                      ]}
                    />
                    <div className="w-40">
                      {form.valueType === "PERCENTAGE" ? (
                        <PercentInput ariaLabel="Discount value" bps={form.percentageBps} onChange={(v) => set("percentageBps", v)} invalid={!!errorFor("percentageBps")} />
                      ) : (
                        <MoneyInput ariaLabel="Discount value" currency={currency} allowEmpty value={form.amount} onChange={(v) => set("amount", v)} />
                      )}
                    </div>
                  </div>
                  {(errorFor("percentageBps") || errorFor("amount")) && <p className="text-xs text-[var(--p-critical)]">{errorFor("percentageBps") ?? errorFor("amount")}</p>}
                  {productsKind && (
                    <>
                      <Field label="Applies to" htmlFor={fid("applies-to")}>
                        {itemsTypeSelect("gets", fid("applies-to"), "Applies to", true)}
                      </Field>
                      {itemsSection("gets", form.customerGets.type === "PRODUCTS" ? "Browse products" : "Browse collections", "customerGets")}
                      {form.valueType === "FIXED_AMOUNT" && (
                        <CheckRow
                          label="Only apply discount once per order"
                          help="If not selected, the amount is taken off each eligible item in the order."
                          checked={!form.appliesOnEachItem}
                          onChange={(c) => set("appliesOnEachItem", !c)}
                        />
                      )}
                    </>
                  )}
                </div>
              </Card>
            )}

            {bxgy && (
              <>
                <Card title="Customer buys">
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <RadioOption name={fid("buys-type")} label="Minimum quantity of items" checked={form.customerBuysValueType === "QUANTITY"} onSelect={() => set("customerBuysValueType", "QUANTITY")} />
                      <RadioOption name={fid("buys-type")} label="Minimum purchase amount" checked={form.customerBuysValueType === "PURCHASE_AMOUNT"} onSelect={() => set("customerBuysValueType", "PURCHASE_AMOUNT")} />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
                      {form.customerBuysValueType === "QUANTITY" ? (
                        <Field label="Quantity" htmlFor={fid("buys-quantity")} error={errorFor("customerBuysQuantity")}>
                          <IntInput id={fid("buys-quantity")} ariaLabel="Quantity customers buy" value={form.customerBuysQuantity} onChange={(v) => set("customerBuysQuantity", v)} invalid={!!errorFor("customerBuysQuantity")} />
                        </Field>
                      ) : (
                        <Field label="Amount" htmlFor={fid("buys-amount")} error={errorFor("customerBuysAmount")}>
                          <MoneyInput id={fid("buys-amount")} ariaLabel="Amount customers spend" currency={currency} allowEmpty value={form.customerBuysAmount} onChange={(v) => set("customerBuysAmount", v)} />
                        </Field>
                      )}
                      <Field label="Any items from" htmlFor={fid("buys-items")}>
                        {itemsTypeSelect("buys", fid("buys-items"), "Customer buys items from", false)}
                      </Field>
                    </div>
                    {itemsSection("buys", form.customerBuys?.type === "COLLECTIONS" ? "Browse collections customers buy" : "Browse products customers buy", "customerBuys")}
                  </div>
                </Card>

                <Card title="Customer gets">
                  <div className="space-y-4">
                    <p className="text-xs text-[var(--p-text-subdued)]">Customers must add the quantity of items specified below to their cart.</p>
                    <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
                      <Field label="Quantity" htmlFor={fid("gets-quantity")} error={errorFor("customerGetsQuantity")}>
                        <IntInput id={fid("gets-quantity")} ariaLabel="Quantity customers get" value={form.customerGetsQuantity} onChange={(v) => set("customerGetsQuantity", v)} invalid={!!errorFor("customerGetsQuantity")} />
                      </Field>
                      <Field label="Any items from" htmlFor={fid("gets-items")}>
                        {itemsTypeSelect("gets", fid("gets-items"), "Customer gets items from", false)}
                      </Field>
                    </div>
                    {itemsSection("gets", form.customerGets.type === "COLLECTIONS" ? "Browse collections customers get" : "Browse products customers get", "customerGets")}
                    <div className="space-y-2">
                      <p className="text-[13px] font-medium">At a discounted value</p>
                      <RadioOption name={fid("bxgy-value")} label="Percentage" checked={form.bxgyValue === "PERCENTAGE"} onSelect={() => set("bxgyValue", "PERCENTAGE")}>
                        <div className="w-40">
                          <PercentInput ariaLabel="Percentage off" bps={form.percentageBps} onChange={(v) => set("percentageBps", v)} invalid={!!errorFor("percentageBps")} />
                        </div>
                      </RadioOption>
                      <RadioOption name={fid("bxgy-value")} label="Amount off each" checked={form.bxgyValue === "AMOUNT"} onSelect={() => set("bxgyValue", "AMOUNT")}>
                        <div className="w-40">
                          <MoneyInput ariaLabel="Amount off each item" currency={currency} allowEmpty value={form.amount} onChange={(v) => set("amount", v)} />
                        </div>
                      </RadioOption>
                      <RadioOption name={fid("bxgy-value")} label="Free" checked={form.bxgyValue === "FREE"} onSelect={() => set("bxgyValue", "FREE")} />
                      {(errorFor("percentageBps") || errorFor("amount")) && <p className="text-xs text-[var(--p-critical)]">{errorFor("percentageBps") ?? errorFor("amount")}</p>}
                    </div>
                    <div className="space-y-2">
                      <CheckRow label="Set a maximum number of uses per order" checked={form.limitPerOrder} onChange={(c) => set("limitPerOrder", c)} />
                      {form.limitPerOrder && (
                        <div className="ml-6 w-40">
                          <IntInput ariaLabel="Maximum uses per order" value={form.usesPerOrderLimit} onChange={(v) => set("usesPerOrderLimit", v)} invalid={!!errorFor("usesPerOrderLimit")} />
                        </div>
                      )}
                      {errorFor("usesPerOrderLimit") && <p className="ml-6 text-xs text-[var(--p-critical)]">{errorFor("usesPerOrderLimit")}</p>}
                    </div>
                  </div>
                </Card>
              </>
            )}

            {shipping && (
              <>
                <Card title="Countries">
                  <div className="space-y-2">
                    <RadioOption name={fid("destination")} label="All countries" checked={form.destinationSelectionType === "ALL"} onSelect={() => set("destinationSelectionType", "ALL")} />
                    <RadioOption name={fid("destination")} label="Selected countries" checked={form.destinationSelectionType === "COUNTRIES"} onSelect={() => set("destinationSelectionType", "COUNTRIES")}>
                      <div className="space-y-2">
                        <Button type="button" variant="outline" onClick={() => setCountriesOpen(true)}>
                          {form.destinationCountryCodes.length ? "Edit countries" : "Select countries"}
                        </Button>
                        <SelectedList
                          items={form.destinationCountryCodes.map((code) => ({ id: code, title: countryName(code), subtitle: code }))}
                          onRemove={(code) => set("destinationCountryCodes", form.destinationCountryCodes.filter((c) => c !== code))}
                        />
                        <CheckRow
                          label="Include the rest of the world"
                          checked={form.includeRestOfWorld}
                          onChange={(c) => set("includeRestOfWorld", c)}
                          help="Also free for countries your shipping zones don't name, if one of your zones covers the rest of the world."
                        />
                      </div>
                    </RadioOption>
                    {errorFor("destinationCountryCodes") && <p className="text-xs text-[var(--p-critical)]">{errorFor("destinationCountryCodes")}</p>}
                  </div>
                </Card>
                <Card title="Shipping rates">
                  <div className="space-y-2">
                    <CheckRow label="Exclude shipping rates over a certain amount" checked={form.excludeRates} onChange={(c) => set("excludeRates", c)} />
                    {form.excludeRates && (
                      <div className="ml-6 w-48">
                        <MoneyInput ariaLabel="Maximum shipping rate" currency={currency} allowEmpty value={form.maximumShippingPrice} onChange={(v) => set("maximumShippingPrice", v)} />
                      </div>
                    )}
                    {errorFor("maximumShippingPrice") && <p className="ml-6 text-xs text-[var(--p-critical)]">{errorFor("maximumShippingPrice")}</p>}
                  </div>
                </Card>
              </>
            )}

            {!bxgy && (
              <Card title="Minimum purchase requirements">
                <div className="space-y-2">
                  <RadioOption name={fid("minimum")} label="No minimum requirements" checked={form.minimumRequirementType === "NONE"} onSelect={() => set("minimumRequirementType", "NONE")} />
                  <RadioOption name={fid("minimum")} label={`Minimum purchase amount (${moneySymbol})`} checked={form.minimumRequirementType === "SUBTOTAL"} onSelect={() => set("minimumRequirementType", "SUBTOTAL")}>
                    <div className="w-48">
                      <MoneyInput ariaLabel="Minimum amount" currency={currency} allowEmpty value={form.minimumSubtotal} onChange={(v) => set("minimumSubtotal", v)} />
                    </div>
                    <p className="mt-1 text-xs text-[var(--p-text-subdued)]">{productsKind ? "Applies only to the selected products or collections." : "Applies to all products in the order."}</p>
                    {errorFor("minimumSubtotal") && <p className="mt-1 text-xs text-[var(--p-critical)]">{errorFor("minimumSubtotal")}</p>}
                  </RadioOption>
                  <RadioOption name={fid("minimum")} label="Minimum quantity of items" checked={form.minimumRequirementType === "QUANTITY"} onSelect={() => set("minimumRequirementType", "QUANTITY")}>
                    <div className="w-48">
                      <IntInput ariaLabel="Minimum quantity" value={form.minimumQuantity} onChange={(v) => set("minimumQuantity", v)} invalid={!!errorFor("minimumQuantity")} />
                    </div>
                    {errorFor("minimumQuantity") && <p className="mt-1 text-xs text-[var(--p-critical)]">{errorFor("minimumQuantity")}</p>}
                  </RadioOption>
                </div>
              </Card>
            )}

            <Card title="Customer eligibility">
              <div className="space-y-2">
                <RadioOption name={fid("eligibility")} label="All customers" checked={form.customerSelectionType === "ALL"} onSelect={() => set("customerSelectionType", "ALL")} />
                <RadioOption name={fid("eligibility")} label="Specific customers" checked={form.customerSelectionType === "CUSTOMERS"} onSelect={() => set("customerSelectionType", "CUSTOMERS")}>
                  <div className="space-y-2">
                    <Button type="button" variant="outline" onClick={() => setPicker({ resource: "customers", target: "customers", query: "" })}>
                      Browse customers
                    </Button>
                    <SelectedList items={selectedFor("customers")} onRemove={(id) => removeItem("customers", id)} />
                  </div>
                </RadioOption>
                {errorFor("customerIds") && <p className="text-xs text-[var(--p-critical)]">{errorFor("customerIds")}</p>}
              </div>
            </Card>

            <Card title="Maximum discount uses">
              <div className="space-y-2">
                {form.method === "CODE" && (
                  <>
                    <CheckRow label="Limit number of times this discount can be used in total" checked={form.limitTotal} onChange={(c) => set("limitTotal", c)} />
                    {form.limitTotal && (
                      <div className="ml-6 w-40">
                        <IntInput ariaLabel="Total usage limit" value={form.usageLimit} onChange={(v) => set("usageLimit", v)} invalid={!!errorFor("usageLimit")} />
                      </div>
                    )}
                    {errorFor("usageLimit") && <p className="ml-6 text-xs text-[var(--p-critical)]">{errorFor("usageLimit")}</p>}
                  </>
                )}
                <CheckRow label="Limit to one use per customer" checked={form.appliesOncePerCustomer} onChange={(c) => set("appliesOncePerCustomer", c)} />
              </div>
            </Card>

            <Card title="Combinations">
              <div className="space-y-2">
                <p className="text-xs text-[var(--p-text-subdued)]">{combinationsIntro}</p>
                <CheckRow label="Product discounts" checked={form.combinesWithProductDiscounts} onChange={(c) => set("combinesWithProductDiscounts", c)} />
                <CheckRow label="Order discounts" checked={form.combinesWithOrderDiscounts} onChange={(c) => set("combinesWithOrderDiscounts", c)} />
                <CheckRow label="Shipping discounts" checked={form.combinesWithShippingDiscounts} onChange={(c) => set("combinesWithShippingDiscounts", c)} />
              </div>
            </Card>

            <Card title="Active dates">
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Start date and time" htmlFor={fid("starts-at")} error={errorFor("startsAt")}>
                    <Input id={fid("starts-at")} type="datetime-local" value={today ? isoToLocalInput(form.startsAt) : ""} onChange={(e) => set("startsAt", localInputToIso(e.target.value) ?? "")} />
                  </Field>
                </div>
                <CheckRow label="Set end date" checked={form.hasEndDate} onChange={(c) => set("hasEndDate", c)} />
                {form.hasEndDate && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="End date and time" htmlFor={fid("ends-at")} error={errorFor("endsAt")}>
                      <Input id={fid("ends-at")} type="datetime-local" min={today ? isoToLocalInput(form.startsAt) : undefined} value={today ? isoToLocalInput(form.endsAt) : ""} onChange={(e) => set("endsAt", localInputToIso(e.target.value))} />
                    </Field>
                  </div>
                )}
                {!form.hasEndDate && errorFor("endsAt") && <p className="text-xs text-[var(--p-critical)]">{errorFor("endsAt")}</p>}
                {timeZone && <p className="text-xs text-[var(--p-text-subdued)]">Times are in your time zone ({timeZone}).</p>}
              </div>
            </Card>
          </div>

          <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
            <div role="region" aria-label="Discount summary">
              <Card title="Summary">
                <div className="space-y-4 text-[13px]">
                  <div>
                    <p className="font-semibold break-all">{(form.method === "CODE" ? form.code.trim() : form.title.trim()) || (form.method === "CODE" ? "No discount code yet" : "No title yet")}</p>
                    <p className="text-[var(--p-text-subdued)]">{form.method === "CODE" ? "Code" : "Automatic"}</p>
                  </div>
                  <div>
                    <p className="font-medium">Type</p>
                    <p>{KIND_LABELS[kind]}</p>
                    <p className="text-xs text-[var(--p-text-subdued)]">{CLASS_LABELS[kind]}</p>
                  </div>
                  <div>
                    <p className="font-medium">Details</p>
                    <ul className="mt-1 list-disc space-y-1 pl-4">
                      {details.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                      {activeLine && <li>{activeLine}</li>}
                    </ul>
                  </div>
                  {discountId && (
                    <div>
                      <p className="font-medium">Performance</p>
                      <p>
                        {props.usageCount ?? 0} used{form.method === "CODE" && props.initial.usageLimit ? ` of ${props.initial.usageLimit}` : ""}
                      </p>
                      <p className="text-[var(--p-text-subdued)]">{formatMoney(props.totalSales ?? 0, currency)} in sales</p>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--p-border)] pt-4">
          <div className="flex flex-wrap gap-2">
            {discountId && (
              <>
                <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={saving} onClick={() => setConfirmDelete(true)}>
                  Delete discount
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || dirty}
                  title={dirty ? "Save or discard your changes first" : undefined}
                  onClick={() => run(() => setDiscountsActiveAction(handle, [discountId], props.status !== "ACTIVE"), props.status === "ACTIVE" ? "Discount deactivated" : "Discount activated")}
                >
                  {props.status === "ACTIVE" ? "Deactivate discount" : "Activate discount"}
                </Button>
              </>
            )}
          </div>
          <Button type="button" onClick={save} disabled={saving || (!!discountId && !dirty)}>
            {saving ? "Saving…" : "Save discount"}
          </Button>
        </div>
      </AdminPage>

      {picker && (
        <ResourcePicker
          key={`${picker.target}-${picker.resource}`}
          handle={handle}
          resource={picker.resource}
          initialQuery={picker.query}
          selected={selectedFor(picker.target)}
          onClose={() => setPicker(null)}
          onDone={(list) => {
            applyPicked(picker.target, picker.resource, list);
            setPicker(null);
          }}
        />
      )}
      {countriesOpen && (
        <CountryPicker
          selected={form.destinationCountryCodes}
          onClose={() => setCountriesOpen(false)}
          onDone={(codes) => {
            set("destinationCountryCodes", codes);
            setCountriesOpen(false);
          }}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {heading}?</AlertDialogTitle>
            <AlertDialogDescription>Customers won’t be able to use this discount anymore. This can’t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90"
              onClick={() => run(() => deleteDiscountsAction(handle, [discountId!]), "Discount deleted", () => router.push(`/store/${handle}/discounts`))}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
