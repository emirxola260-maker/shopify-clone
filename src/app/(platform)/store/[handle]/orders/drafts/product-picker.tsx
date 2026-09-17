"use client";

import { useEffect, useState } from "react";
import { ImageIcon, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/money";
import { marketPrice } from "@/lib/commerce/markets";
import { cn } from "@/lib/utils";
import type { DraftPickerProduct } from "@/server/modules/draft-orders/types";
import { searchDraftProductsAction } from "./actions";
import { QuantityInput } from "./quantity-input";

export type PickedVariant = { product: DraftPickerProduct; variant: DraftPickerProduct["variants"][number]; quantity: number };

const variantLabel = (p: DraftPickerProduct, v: DraftPickerProduct["variants"][number]) => (v.title ? `${p.title} - ${v.title}` : p.title);

function stockText(v: DraftPickerProduct["variants"][number]) {
  if (v.available === null) return "Not tracked";
  return `${v.available} available`;
}

/**
 * Search the catalog by title or SKU and choose variants (with quantities) to add.
 *
 * `search` lets another screen reuse the picker with its own server action (the order editor asks
 * for orders:write, not draft_orders:write); it defaults to the draft editor's own. It takes and
 * returns a bare array, not an ActionResult — both existing search actions do their own
 * requireStore() and return the raw rows — so a caller must not wrap its action in guarded().
 * The picker's effect depends on the identity of `search`, so a caller that closes over anything
 * (a location, a market) memoizes it with useCallback or it refetches on every render.
 *
 * `availableLabel` renames the stock column for a screen where "Available" alone would mislead:
 * a transfer reads one location's stock, not the store's, so it says "Available at Shop".
 *
 * `priceAdjustmentBps` is the market adjustment the caller will charge these variants at. The order
 * editor prices an added line with `marketPrice(variant.price, order.marketPriceAdjustmentBps)`, so
 * without it a +20% order would show $25.00 here and $30.00 the moment the item lands in the list.
 * Draft orders apply no adjustment and pass nothing.
 */
export function ProductPicker({
  handle,
  currency,
  initialQuery,
  priceAdjustmentBps = 0,
  availableLabel = "Available",
  search,
  onClose,
  onAdd,
}: {
  handle: string;
  currency: string;
  initialQuery: string;
  priceAdjustmentBps?: number;
  availableLabel?: string;
  search?: (handle: string, q: string) => Promise<DraftPickerProduct[]>;
  onClose: () => void;
  onAdd: (picked: PickedVariant[]) => void;
}) {
  const price = (amount: number) => formatMoney(marketPrice(amount, priceAdjustmentBps), currency);
  const [q, setQ] = useState(initialQuery);
  const [results, setResults] = useState<DraftPickerProduct[] | null>(null);
  const [picked, setPicked] = useState<Map<string, PickedVariant>>(new Map());

  useEffect(() => {
    let cancelled = false;
    const run = search ?? searchDraftProductsAction;
    const t = setTimeout(() => {
      run(handle, q)
        .then((rows) => !cancelled && setResults(rows))
        .catch(() => !cancelled && setResults([]));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [handle, q, search]);

  const toggle = (product: DraftPickerProduct, variant: DraftPickerProduct["variants"][number], on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      if (on) next.set(variant.id, { product, variant, quantity: next.get(variant.id)?.quantity ?? 1 });
      else next.delete(variant.id);
      return next;
    });
  const toggleProduct = (product: DraftPickerProduct, on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      for (const v of product.variants) {
        if (on) next.set(v.id, { product, variant: v, quantity: next.get(v.id)?.quantity ?? 1 });
        else next.delete(v.id);
      }
      return next;
    });
  const setQuantity = (variantId: string, quantity: number) =>
    setPicked((m) => {
      const cur = m.get(variantId);
      if (!cur) return m;
      const next = new Map(m);
      next.set(variantId, { ...cur, quantity });
      return next;
    });

  const quantityInput = (p: DraftPickerProduct, v: DraftPickerProduct["variants"][number]) => {
    const cur = picked.get(v.id);
    if (!cur) return null;
    return <QuantityInput label={`Quantity to add for ${variantLabel(p, v)}`} className="h-7 w-16" value={cur.quantity} onChange={(n) => setQuantity(v.id, n)} />;
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Select products</DialogTitle>
          <DialogDescription className="sr-only">Search products by title or SKU and choose the variants to add to this order.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
          <Input autoFocus aria-label="Search products" placeholder="Search products by title or SKU" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <div className="max-h-[26rem] overflow-y-auto rounded-md border border-[var(--p-border)]">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="px-3 py-2 font-medium">Product</th>
                <th className="px-2 py-2 text-right font-medium">{availableLabel}</th>
                <th className="px-3 py-2 text-right font-medium">Price</th>
              </tr>
            </thead>
            <tbody>
              {results?.map((p) => {
                const single = p.variants.length === 1 && p.variants[0].title === null;
                const all = p.variants.length > 0 && p.variants.every((v) => picked.has(v.id));
                const some = p.variants.some((v) => picked.has(v.id));
                const image = (
                  <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />}
                  </span>
                );
                if (single) {
                  const v = p.variants[0];
                  return (
                    <tr key={p.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-3">
                          <Checkbox checked={picked.has(v.id)} onCheckedChange={(c) => toggle(p, v, c === true)} aria-label={p.title} />
                          {image}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{p.title}</span>
                            {p.status === "DRAFT" && <span className="text-xs text-[var(--p-text-subdued)]">Draft</span>}
                          </span>
                          {quantityInput(p, v)}
                        </div>
                      </td>
                      <td className={cn("px-2 py-2 text-right text-[var(--p-text-subdued)]", v.available !== null && v.available <= 0 && "text-[var(--p-critical)]")}>{stockText(v)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{price(v.price)}</td>
                    </tr>
                  );
                }
                return [
                  <tr key={p.id} className="border-t border-[var(--p-border)]">
                    <td className="px-3 py-2" colSpan={3}>
                      <div className="flex items-center gap-3">
                        <Checkbox checked={all ? true : some ? "indeterminate" : false} onCheckedChange={(c) => toggleProduct(p, c === true)} aria-label={p.title} />
                        {image}
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {p.title}
                          {p.status === "DRAFT" && <span className="ml-2 text-xs font-normal text-[var(--p-text-subdued)]">Draft</span>}
                        </span>
                      </div>
                    </td>
                  </tr>,
                  ...p.variants.map((v) => (
                    <tr key={v.id} className="hover:bg-[var(--p-surface-hover)]">
                      <td className="py-1.5 pr-3 pl-12">
                        <div className="flex items-center gap-3">
                          <Checkbox checked={picked.has(v.id)} onCheckedChange={(c) => toggle(p, v, c === true)} aria-label={variantLabel(p, v)} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{v.title}</span>
                            {v.sku && <span className="block truncate text-xs text-[var(--p-text-subdued)]">SKU: {v.sku}</span>}
                          </span>
                          {quantityInput(p, v)}
                        </div>
                      </td>
                      <td className={cn("px-2 py-1.5 text-right text-[var(--p-text-subdued)]", v.available !== null && v.available <= 0 && "text-[var(--p-critical)]")}>{stockText(v)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{price(v.price)}</td>
                    </tr>
                  )),
                ];
              })}
              {results === null && (
                <tr>
                  <td colSpan={3} className="px-3 py-8 text-center text-[var(--p-text-subdued)]">
                    Loading…
                  </td>
                </tr>
              )}
              {results?.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-8 text-center text-[var(--p-text-subdued)]">
                    No products found
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-[var(--p-text-subdued)]">
            {picked.size} variant{picked.size === 1 ? "" : "s"} selected
          </span>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={picked.size === 0} onClick={() => onAdd([...picked.values()])}>
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
