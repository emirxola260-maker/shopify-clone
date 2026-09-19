"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AlertCircle, ImageIcon, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, MoneyInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { OrderEditPlan } from "@/lib/commerce/order-edit";
import { FinancialStatusBadge } from "../../_lib/status-badges";
import { UNEXPECTED_ERROR } from "../../_lib/use-order-action";
import { ProductPicker, type PickedVariant } from "../../drafts/product-picker";
import { QuantityInput } from "../../drafts/quantity-input";
import { previewOrderEditAction, saveOrderEditAction, searchOrderEditProductsAction } from "./actions";
import type { OrderEditDraftInput, OrderEditLineView, OrderEditPageData } from "./types";

/**
 * "Edit items": take unshipped units off an order and add catalogue items to it, in one save.
 *
 * The summary shows two independent figures — what the customer now owes for what was added, and
 * what goes back for what was removed. They are never netted into one: a paid order really does
 * refund one and charge the other.
 */

type Added = { variantId: string; name: string; imageUrl: string | null; sku: string | null; quantity: number };

/** The one postage charge an edit may put on the order, while the merchant is typing it. */
type ShippingDraft = { title: string; price: number };

type Draft = {
  /** units to take off, by line item id */
  removals: Record<string, number>;
  added: Added[];
  shipping: ShippingDraft | null;
  reason: string;
  notify: boolean;
};

type Preview = { key: string; plan: OrderEditPlan; error: string | null };

/** What this screen sends to preview and save: the shared draft shape plus the shipping charge. */
type EditRequestInput = OrderEditDraftInput & { shippingAdditions: ShippingDraft[] };

const PREVIEW_DELAY_MS = 250;

const DEFAULT_SHIPPING_TITLE = "Shipping";

const emptyDraft = (data: OrderEditPageData): Draft => ({ removals: {}, added: [], shipping: null, reason: "", notify: Boolean(data.email) });

/** Only the quantities and the shipping charge change the money; the reason and the notification do not. */
function previewRequest(draft: Pick<Draft, "removals" | "added" | "shipping">): EditRequestInput {
  const title = draft.shipping?.title.trim() ?? "";
  return {
    additions: draft.added.filter((a) => a.quantity > 0).map((a) => ({ variantId: a.variantId, quantity: a.quantity })),
    removals: Object.entries(draft.removals)
      .filter(([, q]) => q > 0)
      .map(([lineItemId, quantity]) => ({ lineItemId, quantity })),
    // an unnamed charge is one the merchant is still typing, not one to price and refuse every keystroke
    shippingAdditions: draft.shipping && title ? [{ title, price: draft.shipping.price }] : [],
  };
}

/** "3", "", "-1", "2.5" → a non-negative whole number (the engine reports anything above the limit). */
function toQuantity(raw: string) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function OrderEditForm({
  handle,
  data,
  resumeEditId = null,
  unfinishedHref = null,
}: {
  handle: string;
  data: OrderEditPageData;
  /** an edit id the order page handed back, so this screen finishes that edit instead of starting one */
  resumeEditId?: string | null;
  /** …or, when this screen was opened without it, where that unfinished edit can still be picked up */
  unfinishedHref?: string | null;
}) {
  const router = useRouter();
  const money = (amount: number) => formatMoney(amount, data.currency);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(data));
  const startKey = useMemo(() => JSON.stringify(previewRequest({ removals: {}, added: [], shipping: null })), []);
  const [preview, setPreview] = useState<Preview>({ key: startKey, plan: data.initialPlan, error: null });
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, startSubmit] = useTransition();
  // Kept until an edit actually applies, so every retry — after a lost response or a refusal that
  // may have committed half of it — is the same edit rather than a second one. `resumeEditId` is
  // that id coming back from somewhere else: the order page's banner for an edit whose screen is
  // long gone. Adopting it is the difference between finishing that edit and adding its items again.
  const submitKey = useRef<string | null>(resumeEditId);
  const requestSeq = useRef(0);

  const request = useMemo(() => previewRequest({ removals: draft.removals, added: draft.added, shipping: draft.shipping }), [draft.removals, draft.added, draft.shipping]);
  const requestKey = JSON.stringify(request);
  const pending = preview.key !== requestKey;

  // Debounced recompute through the same engine the save uses; an answer for an older input is
  // dropped (also when the input changes back to what is shown while a request is in flight). The
  // submission id goes with it, so once half of this edit is saved the plan describes the rest of
  // it rather than the whole draft.
  useEffect(() => {
    const seq = ++requestSeq.current;
    if (preview.key === requestKey) return;
    const timer = setTimeout(async () => {
      let next: { plan: OrderEditPlan | null; error: string | null };
      try {
        const res = await previewOrderEditAction(handle, data.orderId, request, submitKey.current);
        next = res.ok ? { plan: res.data, error: null } : { plan: null, error: res.error };
      } catch {
        next = { plan: null, error: "The edit couldn't be calculated. Try again." };
      }
      if (seq !== requestSeq.current) return;
      setPreview((p) => ({ key: requestKey, plan: next.plan ?? p.plan, error: next.error }));
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [preview.key, requestKey, request, handle, data.orderId]);

  const plan = preview.plan;
  const engineErrors = pending ? [] : plan.errors;
  const lineError = (id: string) => engineErrors.find((e) => e.lineItemId === id);
  const variantError = (id: string) => engineErrors.find((e) => e.variantId === id);
  const otherErrors = engineErrors.filter((e) => !e.lineItemId && !e.variantId);
  const banners = [preview.error, submitError, ...otherErrors.map((e) => e.message)].filter((m): m is string => Boolean(m));

  // Half of this edit is already on the order (its first transaction committed, the refund was
  // refused). The plan then prices only what a save would still write, and the screen has to say so
  // — otherwise every figure here would double-count the items that are already there.
  const resuming = pending ? null : (plan.resuming ?? null);
  /** Where the added half's figures come from: the anchor on a resume, this plan otherwise. */
  const added: { additions: readonly { variantId: string; name: string; quantity: number; subtotal: number }[]; added: { subtotal: number; tax: number; total: number } } = resuming ?? plan;
  // A resumed edit is always saveable, with nothing chosen as well as with something: its added half
  // is on the order and unrecorded, so "finish it as it stands" — write no more, stamp it applied,
  // describe it on the timeline — is a real outcome, and the only one that clears the banner when
  // the merchant has decided not to take anything off after all.
  const changed = request.additions.length > 0 || request.removals.length > 0 || request.shippingAdditions.length > 0 || Boolean(resuming);
  const canSubmit = !pending && !submitting && !preview.error && engineErrors.length === 0 && changed;
  const finishing = Boolean(resuming) && request.removals.length === 0;
  const editable = data.lines.filter((l) => l.quantity > 0);

  const update = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
    setSubmitError(null);
    setDraft((d) => ({ ...d, ...(typeof patch === "function" ? patch(d) : patch) }));
  };

  const addPicked = (picked: PickedVariant[]) => {
    setPicking(false);
    update((d) => {
      const added = [...d.added];
      for (const p of picked) {
        const name = p.variant.title ? `${p.product.title} - ${p.variant.title}` : p.product.title;
        const existing = added.findIndex((a) => a.variantId === p.variant.id);
        // the same variant picked twice is one line: two rows would be one variant listed twice
        if (existing >= 0) added[existing] = { ...added[existing], quantity: added[existing].quantity + p.quantity };
        else added.push({ variantId: p.variant.id, name, imageUrl: p.variant.imageUrl, sku: p.variant.sku, quantity: p.quantity });
      }
      return { added };
    });
  };

  const submit = () => {
    if (!canSubmit) return;
    const input: EditRequestInput = {
      ...request,
      reason: draft.reason.trim() || null,
      notifyCustomer: draft.notify,
      id: (submitKey.current ??= crypto.randomUUID()),
    };
    startSubmit(async () => {
      let res: Awaited<ReturnType<typeof saveOrderEditAction>>;
      try {
        res = await saveOrderEditAction(handle, data.orderId, input);
      } catch {
        setConfirming(false);
        setSubmitError(UNEXPECTED_ERROR);
        return void toast.error(UNEXPECTED_ERROR);
      }
      setConfirming(false);
      if (!res.ok) {
        // A refusal is not proof that nothing was written: the service commits the added items
        // before it knows the removal half will go through. The id is therefore kept, so the next
        // Save resumes this edit rather than adding the same items a second time. (Nothing is lost
        // when the refusal did come before any write: the id then finds no edit to resume.)
        setSubmitError(res.error);
        // and the numbers on screen may no longer describe what a save would do: the additions may
        // have committed. Dropping the preview key re-runs it with this submission id.
        setPreview((p) => ({ ...p, key: "" }));
        return void toast.error(res.error);
      }
      submitKey.current = null;
      // the route stays mounted (hidden) after navigating: start fresh next time
      requestSeq.current++;
      setDraft(emptyDraft(data));
      setPreview({ key: startKey, plan: data.initialPlan, error: null });
      toast.success("Order updated");
      router.push(`/store/${handle}/orders/${data.orderId}`);
    });
  };

  return (
    <AdminPage
      backHref={`/store/${handle}/orders/${data.orderId}`}
      title="Edit items"
      subtitle={
        <span className="mt-0.5 flex items-center gap-2">
          <span>{data.orderName}</span>
          <FinancialStatusBadge status={data.financialStatus} />
        </span>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {banners.length > 0 && (
            <div role="alert" className="flex gap-2 rounded-xl border border-[#fcb9b0] bg-[var(--p-critical-bg)] px-4 py-3 text-[13px] text-[#8e1f0b]">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <ul className="space-y-0.5">
                {banners.map((m, i) => (
                  <li key={`${i}:${m}`}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {/* A new edit started while an old one is unfinished: the way to a second copy of the same
              items. The order page says so too, but this screen is one menu item away from it. */}
          {!resuming && unfinishedHref && (
            <div role="status" aria-label="Unfinished edit" className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--p-warning-bg)] px-4 py-3 text-[13px] text-[#4f4700]">
              <AlertCircle className="size-4 shrink-0" aria-hidden />
              <p className="min-w-0 flex-1">An earlier edit of this order was never finished, and the items it added are already on the order. Finish that one rather than adding them again.</p>
              <Button asChild variant="outline" size="sm" className="shrink-0">
                <Link href={unfinishedHref}>Resume the edit</Link>
              </Button>
            </div>
          )}

          {resuming && (
            <div role="status" className="flex gap-2 rounded-xl border border-[var(--p-border)] bg-[var(--p-surface-subdued)] px-4 py-3 text-[13px]">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
              <p>
                {resuming.additions.length > 0
                  ? `${resuming.additions.map((a) => `${a.quantity} × ${a.name}`).join(", ")} ${resuming.additions.length === 1 ? "is" : "are"} already on this order: the first half of this edit saved. `
                  : "The first half of this edit is already saved. "}
                {resuming.refunded
                  ? "So is the refund — saving again only finishes recording the edit."
                  : "Saving again finishes it by taking off what you've chosen; nothing more can be added to it."}
              </p>
            </div>
          )}

          <Card title="Current items">
            <ul>
              {editable.map((line) => (
                <CurrentLine
                  key={line.id}
                  line={line}
                  currency={data.currency}
                  canRemove={data.canRefund}
                  quantity={draft.removals[line.id] ?? 0}
                  error={lineError(line.id)?.message ?? null}
                  onChange={(raw) => update((d) => ({ removals: { ...d.removals, [line.id]: toQuantity(raw) } }))}
                />
              ))}
              {editable.length === 0 && <li className="py-3 text-[13px] text-[var(--p-text-subdued)]">Every item has been taken off this order.</li>}
            </ul>
            {!data.canRefund && (
              <p className="mt-3 border-t border-[var(--p-border)] pt-3 text-xs text-[var(--p-text-subdued)]">
                Removing an item sends money back, which needs the orders &ldquo;refund&rdquo; permission. You can still add items.
              </p>
            )}
          </Card>

          <Card
            title="Added items"
            actions={
              <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)}>
                <Plus aria-hidden /> Add items
              </Button>
            }
          >
            {draft.added.length === 0 ? (
              <p className="text-[13px] text-[var(--p-text-subdued)]">Nothing added yet.</p>
            ) : (
              <ul className="space-y-2">
                {draft.added.map((a) => {
                  // on a resume the plan adds nothing more, so the price shown is the one that was written
                  const planned = added.additions.find((p) => p.variantId === a.variantId);
                  const error = variantError(a.variantId);
                  return (
                    <li key={a.variantId} aria-label={a.name} className="flex items-center gap-3 border-t border-[var(--p-border)] py-2 text-[13px] first:border-t-0 first:pt-0">
                      <Thumb url={a.imageUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{a.name}</p>
                        {a.sku && <p className="text-xs text-[var(--p-text-subdued)]">SKU: {a.sku}</p>}
                        {error && <p className="text-xs text-[var(--p-critical)]">{error.message}</p>}
                      </div>
                      <QuantityInput
                        label={`Quantity to add for ${a.name}`}
                        className="h-8 w-16"
                        value={a.quantity}
                        onChange={(n) => update((d) => ({ added: d.added.map((x) => (x.variantId === a.variantId ? { ...x, quantity: n } : x)) }))}
                      />
                      <span className={cn("w-20 text-right tabular-nums transition-opacity", pending && "opacity-60")}>{planned ? formatMoney(planned.subtotal, data.currency) : "—"}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${a.name} from this edit`}
                        onClick={() => update((d) => ({ added: d.added.filter((x) => x.variantId !== a.variantId) }))}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            {/* the discounts this order was given are the refund engine's proration basis, so an
                edit never re-runs them: the merchant needs to know before they pick anything */}
            <p className="mt-3 border-t border-[var(--p-border)] pt-3 text-xs text-[var(--p-text-subdued)]">
              Added items are charged at today&apos;s catalogue price for this order&apos;s market, with no discount. The customer owes what they come to; collect it with Mark as paid on
              the order.
            </p>
          </Card>

          {/* Adding postage only. Taking a charge off, re-rating it, changing the delivery method
              and editing an existing charge's price in place are all out of this screen: the
              refund screen's shipping rows are how over-charged postage comes back.

              A resume may add nothing more, so the card is normally not drawn then — but it IS
              drawn while this draft still carries a charge, because that charge is what the engine
              is refusing and taking it out is the only way forward. Hiding the card hid its remove
              button, and the screen became a dead end: an error that never clears, a Save that
              never enables, and a message telling the merchant to remove something with no control
              left to remove it. (The added-items card is drawn on a resume for the same reason.) */}
          {(!resuming || draft.shipping) && (
            <Card
              title="Shipping"
              actions={
                !resuming && !plan.shippingBlocked && !draft.shipping ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => update({ shipping: { title: DEFAULT_SHIPPING_TITLE, price: 0 } })}>
                    <Plus aria-hidden /> Add a shipping charge
                  </Button>
                ) : undefined
              }
            >
              {resuming && draft.shipping ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="min-w-0 flex-1 text-[13px]">
                      {draft.shipping.title || DEFAULT_SHIPPING_TITLE} · {money(draft.shipping.price)}
                    </p>
                    <Button type="button" variant="ghost" size="icon" aria-label="Remove the shipping charge from this edit" onClick={() => update({ shipping: null })}>
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                  <p className="text-xs text-[var(--p-text-subdued)]">
                    Part of this edit is already saved, so this charge can&apos;t go on it. Take it out to finish the edit, then add it in a new one.
                  </p>
                </div>
              ) : plan.shippingBlocked ? (
                <p className="text-[13px] text-[var(--p-text-subdued)]">{plan.shippingBlocked}</p>
              ) : draft.shipping ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <Input
                      aria-label="Shipping charge name"
                      className="h-8 min-w-0 flex-1"
                      maxLength={255}
                      value={draft.shipping.title}
                      onChange={(e) => update((d) => ({ shipping: d.shipping ? { ...d.shipping, title: e.target.value } : d.shipping }))}
                    />
                    <span className="w-32">
                      <MoneyInput
                        ariaLabel="Shipping charge amount"
                        currency={data.currency}
                        value={draft.shipping.price}
                        onChange={(v) => update((d) => ({ shipping: d.shipping ? { ...d.shipping, price: v ?? 0 } : d.shipping }))}
                      />
                    </span>
                    <Button type="button" variant="ghost" size="icon" aria-label="Remove the shipping charge from this edit" onClick={() => update({ shipping: null })}>
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                  <p className="text-xs text-[var(--p-text-subdued)]">
                    {plan.addedShipping.tax > 0
                      ? `${data.taxesIncluded ? "Includes" : "Plus"} ${money(plan.addedShipping.tax)} tax, at this order's own rates.`
                      : "No tax applies to it, at this order's own rates."}{" "}
                    The customer owes it; collect it with Mark as paid on the order.
                  </p>
                </div>
              ) : (
                <p className="text-[13px] text-[var(--p-text-subdued)]">Charge for postage that was under-charged when the order was placed. To send postage back instead, refund the order.</p>
              )}
            </Card>
          )}

          <Card title="Reason for the edit">
            <Field help="Only you and other staff can see this reason.">
              <Input aria-label="Reason for the edit" maxLength={500} value={draft.reason} onChange={(e) => update({ reason: e.target.value })} />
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
              <Row
                label={resuming ? "Added (already saved)" : "Added"}
                hint={added.additions.length ? `${added.additions.reduce((total: number, a) => total + a.quantity, 0)} items` : undefined}
                value={money(added.added.subtotal)}
              />
              <Row label={data.taxesIncluded ? "Tax on added items (included)" : "Tax on added items"} value={money(added.added.tax)} />
              {plan.shippingAdditions.length > 0 && <Row label="Shipping added" hint={plan.shippingAdditions[0].title} value={money(plan.addedShipping.price)} />}
              <Row label="Removed" hint={plan.removals.length ? `${plan.removals.reduce((s, r) => s + r.quantity, 0)} items` : undefined} value={`−${money(plan.removed.subtotal)}`} />
              <div className="border-t border-[var(--p-border)] pt-2">
                <Row label="New order total" value={money(plan.newOrderTotal)} strong />
              </div>
              <div className="space-y-2 border-t border-[var(--p-border)] pt-2">
                {/* two figures, never one: a paid order refunds the removed units and still owes for the added ones */}
                <Row label="Customer owes" value={money(plan.newTotalOutstanding)} strong />
                <p className="text-xs text-[var(--p-text-subdued)]">
                  {plan.amountDue > 0
                    ? `${money(plan.amountDue)} of that is new. Collect it with Mark as paid on the order.`
                    : resuming && resuming.added.total > 0
                      ? `${money(resuming.added.total)} of that was added by the saved half of this edit. Collect it with Mark as paid on the order.`
                      : "Nothing new to collect."}
                </p>
                <Row label="Refunded to the customer" value={money(plan.amountToRefund)} strong />
                <p className="text-xs text-[var(--p-text-subdued)]">
                  {plan.amountToRefund > 0
                    ? `Goes back to ${data.gatewayName ?? "the original payment"} when you save.`
                    : plan.removals.length > 0
                      ? "No money was received for these items, so the balance simply drops."
                      : "Nothing is being removed."}
                </p>
              </div>
            </dl>

            <div className="mt-4 space-y-3 border-t border-[var(--p-border)] pt-4">
              <div className="flex items-center gap-2">
                <Checkbox id="edit-notify" checked={draft.notify} disabled={!data.email} onCheckedChange={(v) => update({ notify: v === true })} />
                <Label htmlFor="edit-notify" className="text-[13px] font-normal">
                  Send a notification to the customer
                </Label>
              </div>
              <Button type="button" size="lg" className="w-full" disabled={!canSubmit} onClick={() => setConfirming(true)}>
                {submitting ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </Card>
        </div>
      </div>

      {picking && (
        <ProductPicker
          handle={handle}
          currency={data.currency}
          initialQuery=""
          priceAdjustmentBps={data.marketPriceAdjustmentBps}
          search={searchOrderEditProductsAction}
          onClose={() => setPicking(false)}
          onAdd={addPicked}
        />
      )}

      <AlertDialog open={confirming} onOpenChange={(o) => !o && !submitting && setConfirming(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save these changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {[
                resuming
                  ? resuming.additions.length
                    ? `${resuming.additions.map((a) => `${a.quantity} × ${a.name}`).join(", ")} ${resuming.additions.length === 1 ? "is" : "are"} already on this order and nothing more will be added.`
                    : "Nothing more will be added to this edit."
                  : plan.additions.length || plan.shippingAdditions.length
                    ? `${[...plan.additions.map((a) => `${a.quantity} × ${a.name}`), ...plan.shippingAdditions.map((s) => `a ${money(s.price)} shipping charge (${s.title})`)].join(", ")} will be added, and the customer will owe ${money(plan.amountDue)} more.`
                    : null,
                plan.removals.length
                  ? `${plan.removals.map((r) => `${r.quantity} × ${r.name}`).join(", ")} will come off the order${plan.amountToRefund > 0 ? ` and ${money(plan.amountToRefund)} will go back to ${data.gatewayName ?? "the original payment"}` : ""}. Tracked items go back into stock.`
                  : null,
                // finishing it as it stands: no money moves and no stock moves, the edit is simply recorded
                finishing && !resuming?.refunded ? "Nothing will come off the order, and the edit will be recorded as it stands." : null,
                resuming?.refunded ? "The refund is already recorded; saving finishes the edit." : null,
              ]
                .filter(Boolean)
                .join(" ")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={submitting}
              onClick={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              {submitting ? "Saving…" : "Save changes"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

function Thumb({ url }: { url: string | null }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />}
    </span>
  );
}

function CurrentLine({
  line,
  currency,
  canRemove,
  quantity,
  error,
  onChange,
}: {
  line: OrderEditLineView;
  currency: string;
  canRemove: boolean;
  quantity: number;
  error: string | null;
  onChange: (raw: string) => void;
}) {
  return (
    <li aria-label={line.name} className="flex gap-3 border-t border-[var(--p-border)] py-3 text-[13px] first:border-t-0 first:pt-0">
      <Thumb url={line.imageUrl} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{line.title}</p>
            {line.variantTitle && <p className="text-xs text-[var(--p-text-subdued)]">{line.variantTitle}</p>}
            {line.sku && <p className="text-xs text-[var(--p-text-subdued)]">SKU: {line.sku}</p>}
            {line.addedByEdit && <p className="text-xs text-[var(--p-text-subdued)]">Added by an earlier edit</p>}
          </div>
          <div className="flex items-center gap-3">
            <span className="whitespace-nowrap tabular-nums text-[var(--p-text-subdued)]">
              {formatMoney(line.unitPrice, currency)} × {line.quantity}
            </span>
            {canRemove && line.removable > 0 ? (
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
                  max={line.removable}
                  step={1}
                  aria-label={`Quantity to remove for ${line.name}`}
                  aria-invalid={error ? true : undefined}
                  value={String(quantity)}
                  onChange={(e) => onChange(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  className="h-full w-12 bg-transparent pl-2.5 text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
                <span className="pr-2.5 pl-1 whitespace-nowrap text-[var(--p-text-subdued)]">/ {line.removable}</span>
              </span>
            ) : null}
          </div>
        </div>
        {canRemove && line.removable > 0 && (
          <p className="text-xs text-[var(--p-text-subdued)]">
            {line.tracked ? `Removed units go back into stock${line.locationName ? ` at ${line.locationName}` : ""}.` : "This item isn't tracked, so no stock moves."}
            {line.lockedReason ? ` ${line.lockedReason}.` : ""}
          </p>
        )}
        {canRemove && line.removable === 0 && line.lockedReason && <p className="text-xs text-[var(--p-text-subdued)]">{line.lockedReason}</p>}
        {error && <p className="text-xs text-[var(--p-critical)]">{error}</p>}
      </div>
    </li>
  );
}

function Row({ label, hint, value, strong }: { label: string; hint?: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", strong && "font-semibold")}>
      <dt>
        {label}
        {hint && <span className="ml-1.5 font-normal text-[var(--p-text-subdued)]">{hint}</span>}
      </dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
