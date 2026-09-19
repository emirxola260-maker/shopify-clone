"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronDown, ExternalLink, ImageIcon, Pencil, Search, X } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { TagInput } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { DraftOrderInput } from "@/server/modules/draft-orders";
import { percentFromBps, priceDraft, type DraftTaxContext } from "@/server/modules/draft-orders/pricing";
import type { DraftAddressForm, DraftCustomerSummary, DraftEditorLine, DraftEditorState, DraftStatus } from "@/server/modules/draft-orders/types";
import { countryName } from "../_lib/format";
import { DraftStatusBadge } from "../_lib/status-badges";
import { UNEXPECTED_ERROR } from "../_lib/use-order-action";
import { completeDraftOrderAction, deleteDraftOrdersAction, saveDraftOrderAction, sendDraftInvoiceAction } from "./actions";
import { DraftCustomerCard } from "./customer-card";
import { CustomItemDialog, DiscountDialog, InvoiceDialog, ShippingDialog, type CustomItemValue, type InvoiceValue } from "./draft-dialogs";
import { ProductPicker, type PickedVariant } from "./product-picker";
import { QuantityInput } from "./quantity-input";

export type DraftEditorProps = {
  handle: string;
  /** Staff without the orders write permission see the draft read-only (the actions re-check it). */
  canWrite: boolean;
  currency: string;
  /** null on the "Create order" page until the draft is first saved */
  draftId: string | null;
  name: string | null;
  status: DraftStatus | null;
  createdLabel: string | null;
  invoiceUrl: string | null;
  invoiceSentLabel: string | null;
  order: { id: string; name: string } | null;
  initial: DraftEditorState;
  taxContext: DraftTaxContext;
  defaultCountry: string;
  /**
   * Today as the *server* reckons it, "YYYY-MM-DD" UTC, for the "Reserve stock until" control's
   * `min`. Passed down rather than read from `new Date()` during render, the way the two gift card
   * screens pass `today`: this is a client component that is still server-prerendered, so a browser
   * clock would emit one `min` on the server and another on hydration for a few hours of every day.
   * It is the UTC day on purpose — that is the calendar the service validates the date against.
   */
  today: string;
  /**
   * The draft's custom data card, rendered on the server. Optional and omitted on the "Create
   * order" page: a draft that has never been saved has no id to hang metafield values on.
   */
  metafields?: React.ReactNode;
};

type OpenDialog =
  | { kind: "picker"; query: string }
  | { kind: "custom"; key: string | null }
  | { kind: "discount" }
  | { kind: "shipping" }
  | { kind: "invoice" }
  | { kind: "collect"; paymentPending: boolean }
  | { kind: "delete" }
  | null;

const lineName = (l: Pick<DraftEditorLine, "title" | "variantTitle">) => (l.variantTitle ? `${l.title} - ${l.variantTitle}` : l.title);

/** Editor payload: what the service's draftOrderInputSchema parses. */
function toPayload(f: DraftEditorState): DraftOrderInput {
  const a = f.shippingAddress;
  return {
    lines: f.lines.map((l) =>
      l.custom || !l.variantId
        ? { id: l.id, custom: true as const, title: l.title, price: l.unitPrice, quantity: l.quantity, taxable: l.taxable, requiresShipping: l.requiresShipping, weightGrams: l.weightGrams }
        : { id: l.id, custom: false as const, variantId: l.variantId, quantity: l.quantity },
    ),
    customerId: f.customer?.id ?? null,
    email: f.customer ? null : f.email.trim() || null,
    shippingAddress: a
      ? { firstName: a.firstName, lastName: a.lastName, company: a.company, address1: a.address1, address2: a.address2, city: a.city, province: null, provinceCode: a.provinceCode, country: countryName(a.countryCode) || null, countryCode: a.countryCode, zip: a.zip, phone: a.phone }
      : null,
    discount: f.discount,
    shipping: f.shipping,
    note: f.note.trim() || null,
    tags: f.tags,
    reserveInventoryUntil: f.reserveInventoryUntil,
  };
}

/**
 * Draft order editor (Shopify's "Create order" page): products and custom items, an order
 * discount, a custom shipping rate, live totals from the same pricing engine the server stores
 * and completes with, customer and shipping address, notes and tags. Changes are kept locally and
 * saved explicitly through the save bar; "Send invoice" and "Collect payment" save first.
 */
export function DraftEditor(props: DraftEditorProps) {
  const { handle, currency, draftId, taxContext, today } = props;
  const router = useRouter();
  const readOnly = props.status === "COMPLETED" || !props.canWrite;
  const [form, setForm] = useState<DraftEditorState>(props.initial);
  const [baseline, setBaseline] = useState(() => JSON.stringify(props.initial));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [search, setSearch] = useState("");
  const [busy, startTransition] = useTransition();
  const keySeq = useRef(0);
  const reserveId = useId();
  // a hidden (kept-mounted) route must not come back with a dialog still open
  useLayoutEffect(() => () => setDialog(null), []);

  /** Runs an editor flow in a transition; a thrown (unexpected) error becomes a toast instead of the error page. */
  const start = (flow: () => Promise<void>) =>
    startTransition(async () => {
      try {
        await flow();
      } catch {
        toast.error(UNEXPECTED_ERROR);
      }
    });

  const dirty = !readOnly && JSON.stringify(form) !== baseline;
  const m = (n: number) => formatMoney(n, currency);
  const set = <K extends keyof DraftEditorState>(k: K, v: DraftEditorState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const pricing = useMemo(
    () =>
      priceDraft({
        lines: form.lines.map((l) => ({ key: l.key, unitPrice: l.unitPrice, quantity: l.quantity, taxable: l.taxable, isGiftCard: l.isGiftCard, collectionIds: l.collectionIds })),
        discount: form.discount,
        shipping: form.shipping,
        taxExempt: form.customer?.taxExempt ?? false,
        shippingAddress: form.shippingAddress?.countryCode ? { countryCode: form.shippingAddress.countryCode, provinceCode: form.shippingAddress.provinceCode || null } : null,
        tax: taxContext,
      }),
    [form, taxContext],
  );

  // ───────────── line edits ─────────────

  const newKey = () => `new-${++keySeq.current}`;

  const addPicked = (picked: PickedVariant[]) => {
    const keys = picked.map(() => newKey());
    setForm((f) => {
      const lines = [...f.lines];
      picked.forEach((p, i) => {
        const at = lines.findIndex((l) => !l.custom && l.variantId === p.variant.id);
        if (at >= 0) {
          lines[at] = { ...lines[at], quantity: Math.min(100_000, lines[at].quantity + p.quantity) };
          return;
        }
        lines.push({
          key: keys[i],
          id: null,
          custom: false,
          variantId: p.variant.id,
          productId: p.product.id,
          title: p.product.title,
          variantTitle: p.variant.title,
          sku: p.variant.sku,
          imageUrl: p.variant.imageUrl,
          unitPrice: p.variant.price,
          quantity: p.quantity,
          taxable: p.variant.taxable,
          requiresShipping: p.variant.requiresShipping,
          weightGrams: p.variant.weightGrams,
          isGiftCard: p.variant.isGiftCard,
          collectionIds: p.variant.collectionIds,
          available: p.variant.available,
          inventoryPolicy: p.variant.inventoryPolicy,
        });
      });
      return { ...f, lines };
    });
    setDialog(null);
  };

  const saveCustomItem = (key: string | null, v: CustomItemValue) => {
    const k = key ?? newKey();
    setForm((f) => {
      if (key) return { ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, title: v.title, unitPrice: v.price, quantity: v.quantity, taxable: v.taxable, requiresShipping: v.requiresShipping } : l)) };
      const line: DraftEditorLine = {
        key: k,
        id: null,
        custom: true,
        variantId: null,
        productId: null,
        title: v.title,
        variantTitle: null,
        sku: null,
        imageUrl: null,
        unitPrice: v.price,
        quantity: v.quantity,
        taxable: v.taxable,
        requiresShipping: v.requiresShipping,
        weightGrams: 0,
        isGiftCard: false,
        collectionIds: [],
        available: null,
        inventoryPolicy: "CONTINUE",
      };
      return { ...f, lines: [...f.lines, line] };
    });
    setDialog(null);
  };

  const setQuantity = (key: string, quantity: number) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) }));
  const removeLine = (key: string) => setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }));

  const selectCustomer = (c: DraftCustomerSummary) => setForm((f) => ({ ...f, customer: c, email: "", shippingAddress: f.shippingAddress ?? c.defaultAddress }));
  const setAddress = (a: DraftAddressForm | null) => set("shippingAddress", a);

  // ───────────── persistence ─────────────

  /** Forget local edits. The "Create order" route stays mounted (hidden) after leaving it, so it must start blank next time. */
  const resetNew = () => {
    setForm(props.initial);
    setBaseline(JSON.stringify(props.initial));
    setErrors({});
    setDialog(null);
    setSearch("");
  };

  const goToDraft = (id: string) => {
    resetNew();
    router.replace(`/store/${handle}/orders/drafts/${id}`);
  };

  /** Save when needed; returns the draft id, or null after showing the error. */
  const persist = async (): Promise<{ id: string; created: boolean } | null> => {
    if (draftId && !dirty) return { id: draftId, created: false };
    setErrors({});
    const res = await saveDraftOrderAction(handle, draftId, toPayload(form));
    if (!res.ok) {
      setErrors(res.fieldErrors ?? {});
      toast.error(res.error);
      return null;
    }
    if (draftId) setBaseline(JSON.stringify(form));
    return { id: res.data.id, created: !draftId };
  };

  const save = () =>
    start(async () => {
      const saved = await persist();
      if (!saved) return;
      toast.success(saved.created ? "Draft order created" : "Draft order saved");
      if (saved.created) goToDraft(saved.id);
      else router.refresh();
    });

  const discard = () => {
    setForm(JSON.parse(baseline) as DraftEditorState);
    setErrors({});
  };

  const sendInvoice = (v: InvoiceValue) =>
    start(async () => {
      const saved = await persist();
      if (!saved) return;
      const res = await sendDraftInvoiceAction(handle, saved.id, { to: v.to, subject: v.subject.trim() || null, message: v.message.trim() || null });
      if (!res.ok) {
        toast.error(res.error);
        if (saved.created) goToDraft(saved.id);
        return;
      }
      toast.success(`Invoice sent to ${v.to}`);
      setDialog(null);
      if (saved.created) goToDraft(saved.id);
      else router.refresh();
    });

  const collect = (paymentPending: boolean) =>
    start(async () => {
      const saved = await persist();
      if (!saved) return;
      const res = await completeDraftOrderAction(handle, saved.id, paymentPending);
      if (!res.ok) {
        toast.error(res.error);
        if (saved.created) goToDraft(saved.id);
        else router.refresh();
        return;
      }
      toast.success(`Order ${res.data.name} created`);
      setDialog(null);
      if (saved.created) resetNew();
      router.push(`/store/${handle}/orders/${res.data.orderId}`);
    });

  const remove = () =>
    start(async () => {
      if (!draftId) return;
      const res = await deleteDraftOrdersAction(handle, [draftId]);
      if (!res.ok) return void toast.error(res.error);
      if (res.data === 0) return void toast.error("This draft order can't be deleted");
      toast.success("Draft order deleted");
      setDialog(null);
      router.push(`/store/${handle}/orders/drafts`);
    });

  // ───────────── render ─────────────

  const hasLines = form.lines.length > 0;
  const editingCustom = dialog?.kind === "custom" && dialog.key ? form.lines.find((l) => l.key === dialog.key) : null;
  const taxDetail = form.customer?.taxExempt
    ? "Customer is tax exempt"
    : pricing.taxSummary.length
      ? pricing.taxSummary.map((t) => `${t.title} ${Math.round(t.ratePpm) / 10_000}%`).join(", ")
      : "No tax applies";
  const discountDetail = form.discount ? `${form.discount.title ?? "Custom discount"}${form.discount.valueType === "PERCENTAGE" ? ` (${percentFromBps(form.discount.value)}%)` : ""}` : "—";
  const contactEmail = form.customer?.email ?? (form.email || "");

  const linkButton = (label: string, onClick: () => void) =>
    readOnly ? (
      <span>{label}</span>
    ) : (
      <button type="button" className="text-[var(--p-link)] hover:underline" onClick={onClick}>
        {label}
      </button>
    );

  return (
    <>
      <SaveBar dirty={dirty} saving={busy && dirty} onSave={save} onDiscard={discard} message={draftId ? "Unsaved changes" : "Unsaved draft order"} />
      <AdminPage
        title={props.name ?? "Create order"}
        backHref={`/store/${handle}/orders/drafts`}
        subtitle={
          props.status ? (
            <span className="flex flex-wrap items-center gap-2">
              <DraftStatusBadge status={props.status} />
              {props.createdLabel && <span>{props.createdLabel}</span>}
            </span>
          ) : undefined
        }
        actions={
          props.order ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/store/${handle}/orders/${props.order.id}`}>View order</Link>
            </Button>
          ) : props.invoiceUrl ? (
            <Button asChild variant="outline" size="sm">
              <a href={props.invoiceUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="size-4" aria-hidden /> View invoice
              </a>
            </Button>
          ) : undefined
        }
      >
        {props.order && (
          <div role="status" className="mb-4 rounded-xl border border-[var(--p-border)] bg-[var(--p-success-bg)] px-4 py-3 text-[13px]">
            This draft order was completed and became order{" "}
            <Link href={`/store/${handle}/orders/${props.order.id}`} className="font-semibold underline underline-offset-2">
              {props.order.name}
            </Link>
            .
          </div>
        )}

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <Card
              title="Products"
              actions={
                readOnly ? undefined : (
                  <Button type="button" variant="link" size="xs" className="h-auto px-0 text-[var(--p-link)]" onClick={() => setDialog({ kind: "custom", key: null })}>
                    Add custom item
                  </Button>
                )
              }
            >
              {!readOnly && (
                <div className="mb-3 flex gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
                    <Input
                      aria-label="Find products to add"
                      placeholder="Search products"
                      className="pl-8"
                      value={search}
                      onChange={(e) => {
                        setDialog({ kind: "picker", query: e.target.value });
                        setSearch("");
                      }}
                    />
                  </div>
                  <Button type="button" variant="outline" onClick={() => setDialog({ kind: "picker", query: "" })}>
                    Browse
                  </Button>
                </div>
              )}
              {hasLines ? (
                <div className="overflow-x-auto rounded-lg border border-[var(--p-border)]">
                  <table className="w-full text-[13px]" aria-label="Order items">
                    <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Product</th>
                        <th className="px-2 py-2 font-medium">Quantity</th>
                        <th className="px-3 py-2 text-right font-medium">Total</th>
                        {!readOnly && <th className="w-16" aria-label="Actions" />}
                      </tr>
                    </thead>
                    <tbody>
                      {form.lines.map((l) => {
                        const name = lineName(l);
                        const short = !l.custom && l.inventoryPolicy === "DENY" && l.available !== null && l.quantity > l.available;
                        return (
                          <tr key={l.key} className="border-t border-[var(--p-border)] align-top">
                            <td className="px-3 py-3">
                              <div className="flex gap-3">
                                <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  {l.imageUrl ? <img src={l.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
                                </span>
                                <span className="min-w-0">
                                  <span className={cn("block font-medium", !l.custom && "text-[var(--p-link)]")}>{l.title}</span>
                                  {l.variantTitle && <span className="block text-xs text-[var(--p-text-subdued)]">{l.variantTitle}</span>}
                                  {l.sku && <span className="block text-xs text-[var(--p-text-subdued)]">SKU: {l.sku}</span>}
                                  {l.custom && (
                                    <span className="block text-xs text-[var(--p-text-subdued)]">
                                      Custom item{l.taxable ? "" : " · Not taxable"}
                                      {l.requiresShipping ? "" : " · No shipping required"}
                                    </span>
                                  )}
                                  <span className="block tabular-nums">{m(l.unitPrice)}</span>
                                  {short && <span className="block text-xs text-[var(--p-critical)]">Only {Math.max(0, l.available ?? 0)} available</span>}
                                </span>
                              </div>
                            </td>
                            <td className="px-2 py-3">
                              {readOnly ? <span className="tabular-nums">{l.quantity}</span> : <QuantityInput label={`Quantity for ${name}`} value={l.quantity} onChange={(n) => setQuantity(l.key, n)} />}
                            </td>
                            <td className="px-3 py-3 text-right tabular-nums">{m(l.unitPrice * l.quantity)}</td>
                            {!readOnly && (
                              <td className="py-2 pr-2">
                                <span className="flex justify-end">
                                  {l.custom && (
                                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit ${name}`} onClick={() => setDialog({ kind: "custom", key: l.key })}>
                                      <Pencil className="size-3.5" />
                                    </Button>
                                  )}
                                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} onClick={() => removeLine(l.key)}>
                                    <X className="size-4" />
                                  </Button>
                                </span>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-[var(--p-border)] px-4 py-8 text-center text-[13px] text-[var(--p-text-subdued)]">Add products or custom items to this order.</p>
              )}
            </Card>

            <Card title="Payment">
              <div className="rounded-lg border border-[var(--p-border)] p-3">
                <table className="w-full text-[13px]" aria-label="Payment summary">
                  <tbody>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-normal">
                        Subtotal
                      </th>
                      <td className="py-1 text-[var(--p-text-subdued)]">
                        {pricing.itemCount} {pricing.itemCount === 1 ? "item" : "items"}
                      </td>
                      <td className="py-1 text-right tabular-nums">{m(pricing.lineItemsTotal)}</td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-normal">
                        {linkButton(form.discount ? "Discount" : "Add discount", () => setDialog({ kind: "discount" }))}
                      </th>
                      <td className="py-1 text-[var(--p-text-subdued)]">{discountDetail}</td>
                      <td className="py-1 text-right tabular-nums">{form.discount ? `-${m(pricing.discountAmount)}` : "—"}</td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-normal">
                        {linkButton(form.shipping ? "Shipping" : "Add shipping", () => setDialog({ kind: "shipping" }))}
                      </th>
                      <td className="py-1 text-[var(--p-text-subdued)]">{form.shipping?.title ?? "—"}</td>
                      <td className="py-1 text-right tabular-nums">{form.shipping ? (pricing.shippingPrice === 0 ? "Free" : m(pricing.shippingPrice)) : "—"}</td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-normal">
                        {pricing.taxesIncluded ? "Estimated tax (included)" : "Estimated tax"}
                      </th>
                      <td className="py-1 text-[var(--p-text-subdued)]">{taxDetail}</td>
                      <td className="py-1 text-right tabular-nums">{m(pricing.totalTax)}</td>
                    </tr>
                    <tr className="border-t border-[var(--p-border)]">
                      <th scope="row" className="pt-2 pr-2 text-left font-semibold">
                        Total
                      </th>
                      <td className="pt-2" />
                      <td className="pt-2 text-right font-semibold tabular-nums">{m(pricing.totalPrice)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {props.invoiceSentLabel && !readOnly && <p className="mt-3 text-xs text-[var(--p-text-subdued)]">Invoice sent {props.invoiceSentLabel}</p>}
              {!readOnly && (
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" disabled={busy || !hasLines} onClick={() => setDialog({ kind: "invoice" })}>
                    Send invoice
                  </Button>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" disabled={busy || !hasLines}>
                        Collect payment <ChevronDown className="size-4" aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      <DropdownMenuItem onSelect={() => setDialog({ kind: "collect", paymentPending: false })}>Mark as paid</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setDialog({ kind: "collect", paymentPending: true })}>Payment pending</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
            </Card>

            {draftId && !readOnly && (
              <div className="flex justify-start">
                <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setDialog({ kind: "delete" })}>
                  Delete draft order
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-4">
            <DraftCustomerCard
              handle={handle}
              readOnly={readOnly}
              customer={form.customer}
              email={form.email}
              emailError={errors.email?.[0]}
              shippingAddress={form.shippingAddress}
              defaultCountry={props.defaultCountry}
              onSelectCustomer={selectCustomer}
              onSetEmail={(email) => setForm((f) => ({ ...f, customer: null, email }))}
              onClear={() => setForm((f) => ({ ...f, customer: null, email: "" }))}
              onAddress={setAddress}
            />
            <Card title="Notes">
              {readOnly ? (
                <p className="text-[13px] whitespace-pre-line text-[var(--p-text-subdued)]">{form.note || "No notes"}</p>
              ) : (
                <Textarea aria-label="Notes" placeholder="Add a note" rows={3} value={form.note} onChange={(e) => set("note", e.target.value)} />
              )}
            </Card>
            <Card title="Tags">
              {readOnly ? (
                form.tags.length ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {form.tags.map((t) => (
                      <li key={t} className="rounded-md bg-[var(--p-surface-selected)] px-2 py-0.5 text-xs">
                        {t}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-[var(--p-text-subdued)]">No tags</p>
                )
              ) : (
                <TagInput value={form.tags} onChange={(tags) => set("tags", tags)} ariaLabel="Tags" />
              )}
            </Card>
            <Card title="Stock">
              {readOnly ? (
                /* A completed draft holds nothing any more: completion turned the reservation into
                   the order's committed units. Only an open draft a staff member cannot edit still
                   has a live hold, so only that one says the stock is reserved. */
                <p className="text-[13px] text-[var(--p-text-subdued)]">
                  {!form.reserveInventoryUntil
                    ? "No stock is reserved for this order."
                    : props.status === "COMPLETED"
                      ? `Stock was reserved for this order until ${form.reserveInventoryUntil}; completing it moved those items onto the order.`
                      : `Stock reserved for this order until ${form.reserveInventoryUntil}.`}
                </p>
              ) : (
                <div className="space-y-2">
                  <label htmlFor={reserveId} className="block text-[13px]">
                    Reserve stock until
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id={reserveId}
                      type="date"
                      className="w-auto"
                      min={today}
                      value={form.reserveInventoryUntil ?? ""}
                      aria-invalid={errors.reserveInventoryUntil ? true : undefined}
                      onChange={(e) => set("reserveInventoryUntil", e.target.value || null)}
                    />
                    {form.reserveInventoryUntil && (
                      <Button type="button" variant="link" size="xs" className="h-auto px-0 text-[var(--p-link)]" onClick={() => set("reserveInventoryUntil", null)}>
                        Don’t reserve
                      </Button>
                    )}
                  </div>
                  {errors.reserveInventoryUntil?.[0] ? (
                    <p className="text-xs text-[var(--p-critical)]">{errors.reserveInventoryUntil[0]}</p>
                  ) : (
                    <p className="text-xs text-[var(--p-text-subdued)]">
                      Held when you save, through the end of that day: the items come out of what the store can sell. Changing the items later doesn’t move the hold — clear the date, save, then set it again.
                    </p>
                  )}
                </div>
              )}
            </Card>
            {props.metafields}
          </div>
        </div>
      </AdminPage>

      {dialog?.kind === "picker" && <ProductPicker handle={handle} currency={currency} initialQuery={dialog.query} onClose={() => setDialog(null)} onAdd={addPicked} />}
      {dialog?.kind === "custom" && (
        <CustomItemDialog
          currency={currency}
          initial={editingCustom ? { title: editingCustom.title, price: editingCustom.unitPrice, quantity: editingCustom.quantity, taxable: editingCustom.taxable, requiresShipping: editingCustom.requiresShipping } : null}
          onClose={() => setDialog(null)}
          onSave={(v) => saveCustomItem(editingCustom ? editingCustom.key : null, v)}
        />
      )}
      {dialog?.kind === "discount" && (
        <DiscountDialog
          currency={currency}
          initial={form.discount}
          onClose={() => setDialog(null)}
          onApply={(d) => {
            set("discount", d);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "shipping" && (
        <ShippingDialog
          currency={currency}
          initial={form.shipping}
          onClose={() => setDialog(null)}
          onApply={(s) => {
            set("shipping", s);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "invoice" && <InvoiceDialog draftName={props.name} defaultTo={contactEmail} sending={busy} onClose={() => setDialog(null)} onSend={sendInvoice} />}

      <AlertDialog open={dialog?.kind === "collect"} onOpenChange={(o) => !o && !busy && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.kind === "collect" && dialog.paymentPending ? "Create order with payment pending?" : "Mark as paid?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {dialog?.kind === "collect" && dialog.paymentPending
                ? `An order for ${m(pricing.totalPrice)} will be created. Record the payment on the order once you receive it.`
                : `An order for ${m(pricing.totalPrice)} will be created and the payment recorded as received outside Shopcraft.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                // stay open (showing progress) until the order exists; errors keep it open too
                e.preventDefault();
                if (dialog?.kind === "collect") collect(dialog.paymentPending);
              }}
            >
              {busy ? "Creating order…" : "Create order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog?.kind === "delete"} onOpenChange={(o) => !o && !busy && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {props.name ?? "this draft order"}?</AlertDialogTitle>
            <AlertDialogDescription>This can’t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-[var(--p-critical)] text-white hover:bg-[var(--p-critical)]/90"
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
