"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AlertCircle, ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, MoneyInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMoney } from "@/lib/money";
import { distributeRefundAcrossTransactions, type RefundValidationError, type SuggestedRefund } from "@/lib/commerce/refunds";
import { shipmentLocations, takeFromShipments } from "@/lib/commerce/returns";
import type { OrderFulfillmentStatus } from "@/lib/commerce/order-status";
import { cn } from "@/lib/utils";
import { FinancialStatusBadge, FulfillmentStatusBadge, ProgressBadge } from "../../_lib/status-badges";
import { UNEXPECTED_ERROR } from "../../_lib/use-order-action";
import { createRefundAction, previewRefundAction } from "./actions";
import type { RefundDraftInput, RefundLineView, RefundPageData } from "./types";

type Draft = {
  quantities: Record<string, number>;
  restock: Record<string, boolean>;
  locations: Record<string, string>;
  shipping: number | null;
  reason: string;
  notify: boolean;
};

type Preview = { key: string; suggestion: SuggestedRefund; error: string | null };

const PREVIEW_DELAY_MS = 250;

/** The engine request a draft asks for: only quantities and shipping change the money. */
function previewRequest(data: RefundPageData, draft: Pick<Draft, "quantities" | "shipping">): RefundDraftInput {
  return {
    lines: data.lines.filter((l) => (draft.quantities[l.id] ?? 0) > 0).map((l) => ({ lineItemId: l.id, quantity: draft.quantities[l.id] })),
    shipping: draft.shipping != null && draft.shipping > 0 ? { amount: draft.shipping } : null,
  };
}

function initialDraft(data: RefundPageData): Draft {
  return {
    // opened from a return: start on the units that arrived and have not been paid for yet
    quantities: Object.fromEntries((data.fromReturn?.lines ?? []).filter((l) => l.defaultQuantity > 0).map((l) => [l.lineItemId, l.defaultQuantity])),
    restock: Object.fromEntries(data.lines.map((l) => [l.id, l.canRestock])),
    // Only a line with one shipping location gets a location at all. Seeding one for a line that
    // shipped from two would send it, and the service would take an explicit choice as the
    // merchant's — putting both parcels' units on one shelf. Left out, they go back per parcel.
    locations: Object.fromEntries(data.lines.filter((l) => shipmentLocations(l.shipments).length <= 1 && l.locationId).map((l) => [l.id, l.locationId as string])),
    shipping: null,
    reason: "",
    notify: Boolean(data.email),
  };
}

/**
 * Where *this* refund's restocked units are going, for a line that shipped from several places:
 * "Warehouse (2), Annex (1)".
 *
 * The draft's own shipped units — the ones above `unfulfilled`, which is exactly the `fromFulfilled`
 * createRefund computes — taken from the parcels in the order createRefund takes them, then
 * collapsed per shelf. Printing the parcels' whole contents instead would name locations and counts
 * that this refund is not going to touch.
 */
function splitLabel(line: RefundLineView, quantity: number) {
  const names = new Map(line.shipments.map((s) => [s.locationId, s.locationName]));
  return shipmentLocations(takeFromShipments(line.shipments, Math.max(0, quantity - line.unfulfilled)))
    .map((s) => `${names.get(s.locationId) ?? ""} (${s.quantity})`)
    .join(", ");
}

/** "3", "", "-1", "2.5" → a non-negative whole number (the engine reports anything above the limit). */
function toQuantity(raw: string) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

type LineGroup = { status: Extract<OrderFulfillmentStatus, "UNFULFILLED" | "PARTIALLY_FULFILLED" | "FULFILLED">; lines: RefundLineView[] };

/** Refundable lines grouped like the order page: unfulfilled, partially fulfilled, fulfilled. */
function groupLines(lines: RefundLineView[]): LineGroup[] {
  const groups: LineGroup[] = [
    { status: "UNFULFILLED", lines: [] },
    { status: "PARTIALLY_FULFILLED", lines: [] },
    { status: "FULFILLED", lines: [] },
  ];
  for (const line of lines) {
    if (line.refundable === 0) continue;
    const status = line.unfulfilled === line.refundable ? "UNFULFILLED" : line.unfulfilled === 0 ? "FULFILLED" : "PARTIALLY_FULFILLED";
    groups.find((g) => g.status === status)!.lines.push(line);
  }
  return groups.filter((g) => g.lines.length > 0);
}

export function RefundForm({ handle, data }: { handle: string; data: RefundPageData }) {
  const router = useRouter();
  const { currency } = data;
  const money = (amount: number) => formatMoney(amount, currency);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(data));
  // the page already previewed the draft it opens with (a return's units, or nothing at all), so the
  // suggestion on screen is that request's answer: keyed as such, nothing is re-asked on mount
  const startKey = useMemo(() => JSON.stringify(previewRequest(data, initialDraft(data))), [data]);
  const [preview, setPreview] = useState<Preview>({ key: startKey, suggestion: data.initialSuggestion, error: null });
  const [amount, setAmount] = useState(data.initialSuggestion.total);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, startSubmit] = useTransition();
  // kept until the server gives a definite answer, so a retry after a lost response reuses it
  const submitKey = useRef<string | null>(null);
  const requestSeq = useRef(0);

  const previewInput = useMemo<RefundDraftInput>(
    () => previewRequest(data, { quantities: draft.quantities, shipping: draft.shipping }),
    [data, draft.quantities, draft.shipping],
  );
  const previewKey = JSON.stringify(previewInput);
  const pending = preview.key !== previewKey;

  // Debounced recompute through the engine; any answer for an older input is dropped
  // (also when the input changes back to what is already shown while a request is in flight).
  useEffect(() => {
    const seq = ++requestSeq.current;
    if (preview.key === previewKey) return;
    const timer = setTimeout(async () => {
      let next: { suggestion: SuggestedRefund | null; error: string | null };
      try {
        const res = await previewRefundAction(handle, data.orderId, previewInput);
        next = res.ok ? { suggestion: res.data, error: null } : { suggestion: null, error: res.error };
      } catch {
        next = { suggestion: null, error: "The refund couldn't be calculated. Try again." };
      }
      if (seq !== requestSeq.current) return;
      setPreview((p) => ({ key: previewKey, suggestion: next.suggestion ?? p.suggestion, error: next.error }));
      if (next.suggestion) setAmount(next.suggestion.total);
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [preview.key, previewKey, previewInput, handle, data.orderId]);

  const suggestion = preview.suggestion;
  const maxRefundable = suggestion.maxRefundable;
  const maxShipping = suggestion.shipping.maximumRefundable;
  const groups = groupLines(data.lines);
  const refundedLines = data.lines.filter((l) => l.refundedQuantity > 0);
  // units the engine accepted (a rejected quantity is not part of the subtotal next to it)
  const selectedUnits = suggestion.lineItems.reduce((s, l) => s + l.quantity, 0);
  const itemsSubtotal = suggestion.lineItems.reduce((s, l) => s + l.discountedSubtotal, 0);
  const nothingLeft = groups.length === 0 && maxShipping === 0 && data.initialSuggestion.maxRefundable === 0;

  const describe = (e: RefundValidationError) => {
    const line = e.lineItemId ? data.lines.find((l) => l.id === e.lineItemId) : undefined;
    if (e.code === "QUANTITY_EXCEEDS_REFUNDABLE" && line) return `Only ${line.refundable} of ${line.name} can be refunded`;
    if (e.code === "SHIPPING_EXCEEDS_REFUNDABLE") return `You can refund up to ${money(maxShipping)} of shipping`;
    return e.message;
  };
  const engineErrors = pending ? [] : suggestion.errors;
  const lineError = (id: string) => engineErrors.find((e) => e.field === "refundLineItems" && e.lineItemId === id);
  const shippingError = engineErrors.find((e) => e.field === "shipping");
  const otherErrors = engineErrors.filter((e) => !(e.field === "shipping" || (e.lineItemId && data.lines.some((l) => l.id === e.lineItemId))));
  const bannerErrors = [preview.error, submitError, ...otherErrors.map(describe)].filter((m): m is string => Boolean(m));

  const distribution = distributeRefundAcrossTransactions(
    Math.max(0, amount),
    data.gateways.map((g) => ({ id: g.id, gateway: g.gateway, refundableAmount: g.refundable })),
  );
  // 0 is allowed: the selected items come off the order (and are restocked) without moving money
  const amountError =
    amount > maxRefundable
      ? `You can refund up to ${money(maxRefundable)}`
      : distribution.shortfall > 0
        ? `Only ${money(distribution.allocated)} can go back to the original payments`
        : null;
  const hasSomethingToRefund = amount > 0 || previewInput.lines.length > 0;
  const canSubmit = !pending && !submitting && !preview.error && engineErrors.length === 0 && !amountError && hasSomethingToRefund;

  /** Units of this line that can still go back into stock: unshipped ones plus what no return took. */
  const restockCap = (line: RefundLineView) => line.unfulfilled + line.restockableUnits;

  const update = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
    setSubmitError(null);
    setDraft((d) => ({ ...d, ...(typeof patch === "function" ? patch(d) : patch) }));
  };
  const setQuantity = (id: string, raw: string) => update((d) => ({ quantities: { ...d.quantities, [id]: toQuantity(raw) } }));

  const submit = () => {
    if (!canSubmit) return;
    const refunded = amount;
    const units = previewInput.lines.reduce((s, l) => s + l.quantity, 0);
    const input: RefundDraftInput = {
      lines: previewInput.lines.map(({ lineItemId, quantity }) => {
        const line = data.lines.find((l) => l.id === lineItemId)!;
        const restock = line.canRestock && quantity <= restockCap(line) && draft.restock[line.id] !== false;
        // unshipped units are refunded first; any shipped unit in the refund makes it a return
        const restockType = !restock ? "NO_RESTOCK" : quantity > line.unfulfilled ? "RETURN" : "CANCEL";
        return { lineItemId, quantity, restockType, locationId: restock ? (draft.locations[line.id] ?? null) : null };
      }),
      shipping: previewInput.shipping,
      // always explicit: null would make the service refund the suggested total
      amount,
      reason: draft.reason.trim() || null,
      notifyCustomer: draft.notify,
      returnId: data.fromReturn?.id ?? null,
      idempotencyKey: (submitKey.current ??= crypto.randomUUID()),
    };
    startSubmit(async () => {
      let res: Awaited<ReturnType<typeof createRefundAction>>;
      try {
        res = await createRefundAction(handle, data.orderId, input);
      } catch {
        setSubmitError(UNEXPECTED_ERROR);
        return void toast.error(UNEXPECTED_ERROR);
      }
      if (!res.ok) {
        // the server refused this refund: the next attempt is a new submission
        submitKey.current = null;
        setSubmitError(res.error);
        return void toast.error(res.error);
      }
      submitKey.current = null;
      // the route stays mounted (hidden) after navigating: start fresh next time
      requestSeq.current++;
      setDraft(initialDraft(data));
      setPreview({ key: startKey, suggestion: data.initialSuggestion, error: null });
      setAmount(data.initialSuggestion.total);
      setSubmitError(null);
      toast.success(refunded > 0 ? `Refunded ${money(refunded)}` : `${units} item${units === 1 ? "" : "s"} removed from the order`);
      router.push(`/store/${handle}/orders/${data.orderId}`);
    });
  };

  return (
    <AdminPage
      backHref={`/store/${handle}/orders/${data.orderId}`}
      title="Refund"
      subtitle={
        <span className="mt-0.5 flex items-center gap-2">
          <span>{data.orderName}</span>
          <FinancialStatusBadge status={data.financialStatus} />
          {data.fromReturn && <span className="text-[var(--p-text-subdued)]">Returned on {data.fromReturn.name}</span>}
        </span>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {bannerErrors.length > 0 && (
            <div role="alert" className="flex gap-2 rounded-xl border border-[#fcb9b0] bg-[var(--p-critical-bg)] px-4 py-3 text-[13px] text-[#8e1f0b]">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <ul className="space-y-0.5">
                {bannerErrors.map((m, i) => (
                  <li key={`${i}:${m}`}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {nothingLeft && (
            <Card>
              <p className="text-sm font-semibold">Nothing left to refund</p>
              <p className="mt-1 text-[13px] text-[var(--p-text-subdued)]">Every item, shipping and payment on this order has already been refunded.</p>
            </Card>
          )}

          {groups.map((group) => (
            <Card key={group.status} title={<FulfillmentStatusBadge status={group.status} />}>
              <ul>
                {group.lines.map((line) => {
                  const quantity = draft.quantities[line.id] ?? 0;
                  const overRestock = quantity > restockCap(line);
                  const restock = line.canRestock && !overRestock && draft.restock[line.id] !== false;
                  const returning = quantity > line.unfulfilled;
                  const restockNote =
                    line.restockBlockedReason ??
                    (overRestock ? `Only ${restockCap(line)} of these can go back into stock; the rest is already there` : null);
                  const error = lineError(line.id);
                  // the engine's share once computed (a plain estimate while it recalculates); none for a rejected quantity
                  const lineAmount = pending ? line.unitPrice * quantity : error ? null : (suggestion.lineItems.find((l) => l.lineItemId === line.id)?.discountedSubtotal ?? 0);
                  return (
                    <li key={line.id} aria-label={line.name} className="flex gap-3 border-t border-[var(--p-border)] py-3 first:border-t-0 first:pt-1 last:pb-0">
                      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {line.imageUrl ? <img src={line.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />}
                      </span>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium">{line.title}</p>
                            {line.variantTitle && <p className="text-xs text-[var(--p-text-subdued)]">{line.variantTitle}</p>}
                            {line.sku && <p className="text-xs text-[var(--p-text-subdued)]">SKU: {line.sku}</p>}
                          </div>
                          <div className="flex items-center gap-3 text-[13px]">
                            <span className="whitespace-nowrap tabular-nums">
                              {line.originalUnitPrice > line.unitPrice && <s className="mr-1 text-[var(--p-text-subdued)]">{money(line.originalUnitPrice)}</s>}
                              {money(line.unitPrice)} ×
                            </span>
                            <span
                              className={cn(
                                "flex h-8 items-center rounded-lg border bg-[var(--p-surface)] focus-within:ring-3 focus-within:ring-ring/50",
                                error ? "border-[var(--p-critical)]" : "border-[var(--p-border-strong)] focus-within:border-ring",
                              )}
                            >
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                max={line.refundable}
                                step={1}
                                aria-label={`Quantity to refund for ${line.name}`}
                                aria-invalid={error ? true : undefined}
                                value={String(quantity)}
                                onChange={(e) => setQuantity(line.id, e.target.value)}
                                onFocus={(e) => e.target.select()}
                                className="h-full w-12 bg-transparent pl-2.5 text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                              />
                              <span className="pr-2.5 pl-1 whitespace-nowrap text-[var(--p-text-subdued)]">/ {line.refundable}</span>
                            </span>
                            <span className={cn("w-20 text-right tabular-nums transition-opacity", pending && "opacity-60", lineAmount == null && "text-[var(--p-text-subdued)]")}>
                              {lineAmount == null ? "—" : money(lineAmount)}
                            </span>
                          </div>
                        </div>
                        {(line.canRestock || restockNote) && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                            <Checkbox
                              id={`restock-${line.id}`}
                              checked={restock}
                              disabled={!line.canRestock || overRestock}
                              onCheckedChange={(v) => update((d) => ({ restock: { ...d.restock, [line.id]: v === true } }))}
                            />
                            <Label htmlFor={`restock-${line.id}`} className="text-[13px] font-normal">
                              Restock item
                            </Label>
                            {restock && returning && shipmentLocations(line.shipments).length > 1 ? (
                              // no dropdown for a line that shipped from several places: each
                              // parcel's units go back to the shelf that parcel shipped from
                              <span className="text-[var(--p-text-subdued)]">back to where each parcel shipped from: {splitLabel(line, quantity)}</span>
                            ) : restock && returning && data.locations.length > 1 ? (
                              <select
                                aria-label={`Restock location for ${line.name}`}
                                className="h-7 rounded-md border border-[var(--p-border-strong)] bg-[var(--p-surface)] px-2 text-[13px]"
                                value={draft.locations[line.id] ?? ""}
                                onChange={(e) => {
                                  const locationId = e.target.value;
                                  update((d) => ({ locations: { ...d.locations, [line.id]: locationId } }));
                                }}
                              >
                                {data.locations.map((l) => (
                                  <option key={l.id} value={l.id}>
                                    {l.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              restock && line.locationName && <span className="text-[var(--p-text-subdued)]">at {line.locationName}</span>
                            )}
                            {restockNote && <span className="text-xs text-[var(--p-text-subdued)]">{restockNote}</span>}
                          </div>
                        )}
                        {error && <p className="text-xs text-[var(--p-critical)]">{describe(error)}</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}

          {refundedLines.length > 0 && (
            <Card
              title={
                <ProgressBadge tone="neutral" progress="complete">
                  Refunded
                </ProgressBadge>
              }
            >
              <ul className="space-y-2">
                {refundedLines.map((line) => (
                  <li key={line.id} className="flex items-center justify-between gap-3 text-[13px]">
                    <span className="min-w-0 truncate">{line.name}</span>
                    <span className="shrink-0 text-[var(--p-text-subdued)]">× {line.refundedQuantity}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data.hasShipping && (
            <Card title="Refund shipping">
              <Field
                error={shippingError ? describe(shippingError) : null}
                help={maxShipping > 0 ? `${data.shippingTitle ? `${data.shippingTitle} · ` : ""}${money(maxShipping)} left to refund` : "Shipping has been fully refunded"}
              >
                <MoneyInput
                  id="refund-shipping"
                  ariaLabel="Refund shipping"
                  currency={currency}
                  allowEmpty
                  value={draft.shipping}
                  onChange={(v) => update({ shipping: v })}
                />
              </Field>
            </Card>
          )}

          <Card title="Reason for refund">
            <Field help="Only you and other staff can see this reason.">
              <Input aria-label="Reason for refund" maxLength={500} value={draft.reason} onChange={(e) => update({ reason: e.target.value })} />
            </Field>
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <Card
            title="Summary"
            actions={
              <span aria-live="polite" className="text-xs text-[var(--p-text-subdued)]">
                {pending ? "Calculating…" : ""}
              </span>
            }
          >
            <dl className={cn("space-y-2 text-[13px] transition-opacity", pending && "opacity-60")}>
              <SummaryRow label="Items subtotal" hint={selectedUnits > 0 ? `${selectedUnits} ${selectedUnits === 1 ? "item" : "items"}` : undefined} value={money(itemsSubtotal)} />
              {suggestion.orderLevelDiscount > 0 && <SummaryRow label="Order discount" value={`−${money(suggestion.orderLevelDiscount)}`} />}
              <SummaryRow label="Shipping" value={money(suggestion.shipping.subtotal)} />
              <SummaryRow label={data.taxesIncluded ? "Tax (included)" : "Tax"} value={money(suggestion.tax)} />
              <div className="border-t border-[var(--p-border)] pt-2">
                <SummaryRow label="Refund total" value={money(suggestion.total)} strong />
                {suggestion.uncappedTotal > suggestion.total && (
                  <p className="mt-1 text-xs text-[var(--p-text-subdued)]">Limited to what&apos;s left to refund on this order.</p>
                )}
              </div>
              <div className="border-t border-[var(--p-border)] pt-2">
                <SummaryRow label="Total available to refund" value={money(maxRefundable)} />
                {data.totalRefunded > 0 && <SummaryRow label="Refunded" value={money(data.totalRefunded)} subdued />}
              </div>
            </dl>

            <div className="mt-4 space-y-3 border-t border-[var(--p-border)] pt-4">
              <Field label="Refund amount" htmlFor="refund-amount" error={amountError}>
                <MoneyInput id="refund-amount" currency={currency} value={amount} onChange={(v) => setAmount(v ?? 0)} />
              </Field>
              {data.gateways.length === 0 ? (
                <p className="text-xs text-[var(--p-text-subdued)]">No payment has been received on this order, so no money goes back.</p>
              ) : (
                <div className="space-y-1">
                  <p className="text-xs text-[var(--p-text-subdued)]">Refunded to the original payment method</p>
                  <ul className="space-y-1 text-[13px]">
                    {(distribution.transactions.length > 0
                      ? distribution.transactions.map((t) => ({ id: t.parentTransactionId, amount: t.amount }))
                      : data.gateways.filter((g) => g.refundable > 0).slice(-1).map((g) => ({ id: g.id, amount: 0 }))
                    ).map((t) => {
                      const gateway = data.gateways.find((g) => g.id === t.id)!;
                      return (
                        <li key={t.id} className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate">{gateway.name}</span>
                          <span className="tabular-nums">{money(t.amount)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              <div className="flex items-center gap-2">
                <Checkbox id="refund-notify" checked={draft.notify} disabled={!data.email} onCheckedChange={(v) => update({ notify: v === true })} />
                <Label htmlFor="refund-notify" className="text-[13px] font-normal">
                  Send a notification to the customer
                </Label>
              </div>
              <Button type="button" size="lg" className="w-full" disabled={!canSubmit} onClick={submit}>
                {submitting ? "Refunding…" : `Refund ${money(amount)}`}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </AdminPage>
  );
}

function SummaryRow({ label, hint, value, strong, subdued }: { label: string; hint?: string; value: string; strong?: boolean; subdued?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", strong && "font-semibold", subdued && "text-[var(--p-text-subdued)]")}>
      <dt>
        {label}
        {hint && <span className="ml-1.5 font-normal text-[var(--p-text-subdued)]">{hint}</span>}
      </dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
