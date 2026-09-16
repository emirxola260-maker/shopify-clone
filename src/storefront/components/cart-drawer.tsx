"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { Minus, Plus, X } from "lucide-react";
import { useStorefront } from "@/storefront/context";
import { formatMarketMoney } from "@/lib/commerce/markets";
import { ApproximateNote } from "@/storefront/components/price";
import { fetchCartAction, updateCartLineAction } from "@/storefront/actions";
import type { CartView } from "@/server/modules/cart";
import { cn } from "@/lib/utils";

export function CartDrawer() {
  const { storeId, drawerOpen, closeDrawer, cart, setCart, href } = useStorefront();
  // a cart prints its *own* market: once a shipping address exists the cart follows the destination,
  // which can differ from the market the catalogue on this page is in
  const money = (amount: number) => (cart ? formatMarketMoney(amount, cart.market) : String(amount));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDrawer();
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    // make sure the drawer shows the latest server cart (offline, it keeps showing what it has)
    fetchCartAction(storeId).then(
      (c) => setCart(c),
      () => {},
    );
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [drawerOpen, closeDrawer, storeId, setCart]);

  if (!drawerOpen) return null;

  const update = (lineId: string, quantity: number) =>
    start(async () => {
      setError(null);
      try {
        const res = await updateCartLineAction(storeId, lineId, quantity);
        setCart(res.cart);
        if (!res.ok) setError(res.error);
      } catch {
        // a request that never got an answer is a message, not an error page
        setError("We couldn't update your cart. Check your connection and try again.");
      }
    });

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Your cart">
      <div className="absolute inset-0 bg-black/40" onClick={closeDrawer} />
      <aside className="absolute inset-y-0 right-0 flex w-[420px] max-w-full flex-col bg-[var(--sf-bg)] shadow-2xl">
        <header className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] px-5 py-4">
          <h2 className="sf-heading text-lg">Your cart</h2>
          <button type="button" aria-label="Close cart" onClick={closeDrawer}>
            <X className="size-5" />
          </button>
        </header>
        {!cart || cart.lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <p className="sf-heading text-xl">Your cart is empty</p>
            <Link href={href("/collections/all")} onClick={closeDrawer} className="sf-button">
              Continue shopping
            </Link>
          </div>
        ) : (
          <>
            <ul className={cn("flex-1 divide-y divide-[color-mix(in_srgb,var(--sf-text)_8%,transparent)] overflow-y-auto px-5", pending && "opacity-60")}>
              {cart.lines.map((line) => (
                <CartLineRow key={line.id} line={line} money={money} href={href} onChange={update} onNavigate={closeDrawer} />
              ))}
            </ul>
            <footer className="space-y-3 border-t border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] px-5 py-5">
              {error && <p className="text-sm text-[var(--sf-sale)]">{error}</p>}
              <div className="flex items-center justify-between">
                <span>Subtotal</span>
                <span className="font-medium">{money(cart.subtotal)}</span>
              </div>
              <ApproximateNote amount={cart.subtotal} market={cart.market} className="text-xs" />
              <p className="text-xs opacity-70">Taxes, discounts and shipping calculated at checkout.</p>
              {/* the drawer's open state outlives the shop pages: close it so it isn't open again after checkout */}
              <Link href={href("/checkout")} onClick={closeDrawer} className="sf-button w-full">
                Check out
              </Link>
              <Link href={href("/cart")} onClick={closeDrawer} className="block text-center text-sm underline underline-offset-4">
                View cart
              </Link>
            </footer>
          </>
        )}
      </aside>
    </div>
  );
}

export function CartLineRow({
  line,
  money,
  href,
  onChange,
  onNavigate,
}: {
  line: NonNullable<CartView>["lines"][number];
  money: (n: number) => string;
  href: (p: string) => string;
  onChange: (lineId: string, qty: number) => void;
  onNavigate?: () => void;
}) {
  return (
    <li className="flex gap-4 py-4">
      <Link href={href(`/products/${line.productHandle}`)} onClick={onNavigate} className="size-20 shrink-0 overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {line.imageUrl && <img src={line.imageUrl} alt="" className="h-full w-full object-cover" />}
      </Link>
      <div className="min-w-0 flex-1">
        <Link href={href(`/products/${line.productHandle}`)} onClick={onNavigate} className="block text-sm hover:underline">
          {line.productTitle}
        </Link>
        {line.variantTitle && <p className="text-xs opacity-70">{line.variantTitle}</p>}
        <p className="mt-1 text-sm">{money(line.unitPrice)}</p>
        {!line.sellable && <p className="mt-1 text-xs text-[var(--sf-sale)]">Not available in this quantity</p>}
        <div className="mt-2 flex items-center gap-3">
          <div className="inline-flex items-center rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_20%,transparent)]">
            <button type="button" aria-label={`Decrease quantity of ${line.productTitle}`} className="px-2.5 py-1.5" onClick={() => onChange(line.id, line.quantity - 1)}>
              <Minus className="size-3.5" />
            </button>
            <span className="min-w-6 text-center text-sm" aria-live="polite">
              {line.quantity}
            </span>
            <button
              type="button"
              aria-label={`Increase quantity of ${line.productTitle}`}
              className="px-2.5 py-1.5 disabled:opacity-30"
              disabled={line.quantity >= line.maxQuantity}
              onClick={() => onChange(line.id, line.quantity + 1)}
            >
              <Plus className="size-3.5" />
            </button>
          </div>
          <button type="button" className="text-xs underline underline-offset-4 opacity-70" onClick={() => onChange(line.id, 0)}>
            Remove
          </button>
        </div>
      </div>
      <p className="text-sm font-medium">{money(line.lineTotal)}</p>
    </li>
  );
}
