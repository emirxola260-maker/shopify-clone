"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useState } from "react";
import { ExternalLink, Gift, Plus, X } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field, MoneyInput, productStatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { minorUnitDigits } from "@/lib/money";
import { useGiftCardAction } from "./_lib/use-gift-card-action";
import { createGiftCardProductAction } from "./actions";
import type { GiftCardProductRow } from "./_lib/types";

const MAX_DENOMINATIONS = 20;

/** Gift card products of the store (isGiftCard), with a link to each one's product editor. */
export function GiftCardProductsCard({ handle, currency, products, canWrite, showCreate }: { handle: string; currency: string; products: GiftCardProductRow[]; canWrite: boolean; showCreate: boolean }) {
  return (
    <Card title="Gift card products" actions={canWrite && showCreate ? <CreateGiftCardProductButton handle={handle} currency={currency} variant="outline" size="sm" /> : undefined}>
      <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">
        Customers buy these in your online store. Each unit sold becomes a gift card, emailed once the order is paid to the buyer — or to whoever they addressed it to.
      </p>
      {products.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--p-border-strong)] px-4 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No gift card products yet</p>
      ) : (
        <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]" aria-label="Gift card products">
          {products.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
              <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                {p.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- store media URLs come from any storage host
                  <img src={p.imageUrl} alt={p.imageAlt ?? ""} className="size-full object-cover" />
                ) : (
                  <Gift className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <Link href={`/store/${handle}/products/${p.id}`} className="block truncate font-semibold hover:underline">
                  {p.title}
                </Link>
                <span className="block truncate text-xs text-[var(--p-text-subdued)]">{p.denominations.length ? p.denominations.join(" · ") : "No denominations"}</span>
              </span>
              {productStatusBadge(p.status)}
              {p.storefrontUrl && (
                <a href={p.storefrontUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--p-link)] hover:underline" aria-label={`View ${p.title} in your online store`}>
                  View <ExternalLink className="size-3" aria-hidden />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

type Denomination = { key: number; amount: number | null };

const presets = (currency: string): number[] => [10, 25, 50, 100].map((major) => major * 10 ** minorUnitDigits(currency));

/** "Create gift card product" button with its dialog (title and a list of denominations). */
export function CreateGiftCardProductButton({ handle, currency, variant = "default", size = "default" }: { handle: string; currency: string; variant?: "default" | "outline"; size?: "default" | "sm" }) {
  const [open, setOpen] = useState(false);
  // a transient dialog: closed when this page is hidden by a navigation (Activity keeps it mounted)
  useLayoutEffect(() => () => setOpen(false), []);
  return (
    <>
      <Button type="button" variant={variant} size={size} onClick={() => setOpen(true)}>
        Create gift card product
      </Button>
      {open && <CreateGiftCardProductDialog handle={handle} currency={currency} onClose={() => setOpen(false)} />}
    </>
  );
}

function CreateGiftCardProductDialog({ handle, currency, onClose }: { handle: string; currency: string; onClose: () => void }) {
  const [title, setTitle] = useState("Gift card");
  const [rows, setRows] = useState<Denomination[]>(() => presets(currency).map((amount, i) => ({ key: i, amount })));
  const [nextKey, setNextKey] = useState(rows.length);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const { pending, run } = useGiftCardAction();
  const titleId = useId();

  const setAmount = (key: number, amount: number | null) => setRows((list) => list.map((r) => (r.key === key ? { ...r, amount } : r)));
  const amounts = rows.map((r) => r.amount);

  const submit = () => {
    const next: Record<string, string[]> = {};
    if (!title.trim()) next.title = ["Enter a title"];
    const filled = amounts.filter((a): a is number => a != null && a > 0);
    if (filled.length === 0) next.denominations = ["Add at least one denomination"];
    else if (filled.length !== amounts.length) next.denominations = ["Enter an amount greater than zero for each denomination, or remove it"];
    else if (new Set(filled).size !== filled.length) next.denominations = ["Each denomination can only be listed once"];
    setErrors(next);
    if (Object.keys(next).length) return;
    run(() => createGiftCardProductAction(handle, { title, denominations: filled }), {
      success: `Gift card product “${title.trim()}” created`,
      onError: (res) => {
        if (!res.fieldErrors) return false;
        setErrors(res.fieldErrors);
        return false;
      },
      onSuccess: onClose,
    });
  };

  const denominationError = errors.denominations?.[0] ?? Object.entries(errors).find(([k]) => k.startsWith("denominations."))?.[1]?.[0] ?? null;

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Create gift card product</DialogTitle>
          <DialogDescription>A product with one variant per denomination. It is published to your online store right away; edit it later like any other product.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          aria-label="Create gift card product"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="Title" htmlFor={titleId} error={errors.title?.[0] ?? null}>
            <Input id={titleId} value={title} maxLength={255} autoFocus onChange={(e) => setTitle(e.target.value)} aria-invalid={errors.title ? true : undefined} />
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[13px]">Denominations</legend>
            <ul className="space-y-2">
              {rows.map((r, i) => (
                <li key={r.key} className="flex items-center gap-2">
                  <div className="flex-1">
                    <MoneyInput value={r.amount} allowEmpty currency={currency} ariaLabel={`Denomination ${i + 1}`} onChange={(v) => setAmount(r.key, v)} />
                  </div>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove denomination ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                    <X className="size-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
            {rows.length < MAX_DENOMINATIONS && (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-0 text-[var(--p-link)]"
                onClick={() => {
                  setRows((list) => [...list, { key: nextKey, amount: null }]);
                  setNextKey((k) => k + 1);
                }}
              >
                <Plus aria-hidden /> Add denomination
              </Button>
            )}
            {denominationError && <p className="text-xs text-[var(--p-critical)]">{denominationError}</p>}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating…" : "Create product"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
