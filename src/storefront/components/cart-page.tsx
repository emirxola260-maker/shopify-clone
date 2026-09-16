"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useStorefront } from "@/storefront/context";
import { formatMarketMoney } from "@/lib/commerce/markets";
import { ApproximateNote } from "@/storefront/components/price";
import { updateCartLineAction, updateCartNoteAction } from "@/storefront/actions";
import type { CartView } from "@/server/modules/cart";
import { CartLineRow } from "./cart-drawer";
import { cn } from "@/lib/utils";

export function CartPage({ initialCart }: { initialCart: CartView | null }) {
  const { storeId, href, setCart, cart } = useStorefront();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState(initialCart?.note ?? "");

  useEffect(() => setCart(initialCart), [initialCart, setCart]);
  const view = cart ?? initialCart;
  // the cart prints its own market, which follows the shipping address once there is one
  const money = (amount: number) => (view ? formatMarketMoney(amount, view.market) : String(amount));

  if (!view || view.lines.length === 0) {
    return (
      <div className="py-24 text-center">
        <h1 className="sf-heading text-[calc(2.25rem*var(--sf-heading-scale))]">Your cart is empty</h1>
        <Link href={href("/collections/all")} className="sf-button mt-8">
          Continue shopping
        </Link>
      </div>
    );
  }

  const update = (lineId: string, quantity: number) =>
    start(async () => {
      setError(null);
      const res = await updateCartLineAction(storeId, lineId, quantity);
      setCart(res.cart);
      if (!res.ok) setError(res.error);
    });

  return (
    <div className="grid gap-12 lg:grid-cols-[2fr_1fr]">
      <div>
        <div className="mb-6 flex items-end justify-between">
          <h1 className="sf-heading text-[calc(2.25rem*var(--sf-heading-scale))]">Your cart</h1>
          <Link href={href("/collections/all")} className="text-sm underline underline-offset-4">
            Continue shopping
          </Link>
        </div>
        <ul className={cn("divide-y divide-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] border-y border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)]", pending && "opacity-60")}>
          {view.lines.map((line) => (
            <CartLineRow key={line.id} line={line} money={money} href={href} onChange={update} />
          ))}
        </ul>
        <label className="mt-8 block max-w-md space-y-2">
          <span className="text-sm">Order special instructions</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => start(async () => void (await updateCartNoteAction(storeId, note)))}
            rows={3}
            className="w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent p-3 text-sm"
          />
        </label>
      </div>
      <aside className="h-fit space-y-4 rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-6">
        {error && <p className="text-sm text-[var(--sf-sale)]">{error}</p>}
        <div className="flex items-center justify-between text-lg">
          <span>Subtotal</span>
          <span>{money(view.subtotal)}</span>
        </div>
        <ApproximateNote amount={view.subtotal} market={view.market} className="text-sm" />
        <p className="text-sm opacity-70">Taxes, discounts and shipping calculated at checkout.</p>
        <Link href={href("/checkout")} className="sf-button w-full">
          Check out
        </Link>
      </aside>
    </div>
  );
}
