"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Menu, Search, ShoppingBag, User, X } from "lucide-react";
import { useStorefront } from "@/storefront/context";
import type { ResolvedMenuItem } from "@/server/modules/menus";
import type { CartView } from "@/server/modules/cart";
import { cn } from "@/lib/utils";

export function HeaderClient({
  storeName,
  logoUrl,
  logoWidth,
  menu,
  sticky,
  centered,
  cartSlot,
  accounts = true,
}: {
  storeName: string;
  logoUrl: string | null;
  logoWidth: number;
  menu: ResolvedMenuItem[];
  sticky: boolean;
  centered: boolean;
  cartSlot: React.ReactNode;
  /** the store offers customer accounts (otherwise no Account links, as their pages only say so) */
  accounts?: boolean;
}) {
  const { href } = useStorefront();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const link = (url: string) => (url.startsWith("/") ? href(url) : url);

  const logo = (
    <Link href={href("/")} className="sf-heading shrink-0 text-xl tracking-tight">
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt={storeName} style={{ width: logoWidth }} className="h-auto" />
      ) : (
        storeName
      )}
    </Link>
  );

  return (
    <header className={cn("z-30 border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-bg)]", sticky && "sticky top-0")}>
      <div className={cn("mx-auto flex h-16 max-w-[var(--sf-page-width)] items-center gap-6 px-5", centered && "grid grid-cols-[1fr_auto_1fr]")}>
        <button type="button" className="md:hidden" aria-label="Open menu" onClick={() => setMobileOpen(true)}>
          <Menu className="size-5" />
        </button>
        {!centered && logo}
        <nav aria-label="Main" className={cn("hidden md:block", centered ? "justify-self-start" : "flex-1")}>
          <ul className="flex flex-wrap items-center gap-6 text-sm">
            {menu.map((item) => (
              <li key={item.title + item.url} className="group relative">
                <Link href={link(item.url)} className="py-2 underline-offset-8 hover:underline">
                  {item.title}
                </Link>
                {item.items.length > 0 && (
                  <ul className="invisible absolute left-0 top-full z-40 min-w-48 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-bg)] p-2 opacity-0 shadow-lg transition group-hover:visible group-hover:opacity-100">
                    {item.items.map((child) => (
                      <li key={child.title + child.url}>
                        <Link href={link(child.url)} className="block rounded px-3 py-2 hover:bg-[var(--sf-muted)]">
                          {child.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </nav>
        {centered && logo}
        <div className="ml-auto flex items-center gap-4 justify-self-end">
          <button type="button" aria-label="Search" onClick={() => setSearchOpen(true)}>
            <Search className="size-5" />
          </button>
          {accounts && (
            <Link href={href("/account")} aria-label="Account" className="hidden sm:block">
              <User className="size-5" />
            </Link>
          )}
          {cartSlot}
        </div>
      </div>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-80 max-w-[85%] overflow-y-auto bg-[var(--sf-bg)] p-5">
            <button type="button" aria-label="Close menu" onClick={() => setMobileOpen(false)} className="mb-6">
              <X className="size-5" />
            </button>
            <ul className="space-y-1">
              {menu.map((item) => (
                <li key={item.title + item.url}>
                  <Link href={link(item.url)} onClick={() => setMobileOpen(false)} className="block py-2 text-lg">
                    {item.title}
                  </Link>
                  {item.items.length > 0 && (
                    <ul className="ml-4 space-y-1">
                      {item.items.map((child) => (
                        <li key={child.title + child.url}>
                          <Link href={link(child.url)} onClick={() => setMobileOpen(false)} className="block py-1.5 opacity-80">
                            {child.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
              {accounts && (
                <li>
                  <Link href={href("/account")} onClick={() => setMobileOpen(false)} className="block py-2 text-lg">
                    Account
                  </Link>
                </li>
              )}
            </ul>
          </div>
        </div>
      )}

      {searchOpen && <SearchOverlay onClose={() => setSearchOpen(false)} />}
    </header>
  );
}

type Predictive = { products: { id: string; title: string; handle: string; price: number; image: { url: string } | null }[]; collections: { title: string; handle: string }[] };

function SearchOverlay({ onClose }: { onClose: () => void }) {
  const { href, storeId, money } = useStorefront();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Predictive | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const visible = q.trim().length >= 2 ? results : null;

  useEffect(() => {
    if (q.trim().length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/storefront/search?store=${encodeURIComponent(storeId)}&q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setResults(d))
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, storeId]);

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Search">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-[var(--sf-bg)] shadow-xl">
        <form action={href("/search")} method="get" className="mx-auto flex max-w-[var(--sf-page-width)] items-center gap-3 px-5 py-4">
          <Search className="size-5 opacity-60" />
          <input
            ref={inputRef}
            name="q"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search"
            autoComplete="off"
            className="h-11 flex-1 bg-transparent text-lg outline-none"
          />
          <button type="button" aria-label="Close search" onClick={onClose}>
            <X className="size-5" />
          </button>
        </form>
        {visible && (visible.products.length > 0 || visible.collections.length > 0) && (
          <div className="mx-auto grid max-w-[var(--sf-page-width)] gap-6 border-t border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] px-5 py-5 sm:grid-cols-[1fr_2fr]">
            {visible.collections.length > 0 && (
              <div>
                <p className="mb-2 text-xs uppercase tracking-wider opacity-60">Collections</p>
                <ul className="space-y-1 text-sm">
                  {visible.collections.map((c) => (
                    <li key={c.handle}>
                      <Link href={href(`/collections/${c.handle}`)} onClick={onClose} className="hover:underline">
                        {c.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <p className="mb-2 text-xs uppercase tracking-wider opacity-60">Products</p>
              <ul className="space-y-2">
                {visible.products.map((p) => (
                  <li key={p.id}>
                    <Link href={href(`/products/${p.handle}`)} onClick={onClose} className="flex items-center gap-3 hover:underline">
                      <span className="size-12 shrink-0 overflow-hidden rounded bg-[var(--sf-muted)]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {p.image && <img src={p.image.url} alt="" className="h-full w-full object-cover" />}
                      </span>
                      <span className="text-sm">
                        {p.title}
                        <span className="block opacity-70">{money(p.price)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href={href(`/search?q=${encodeURIComponent(q)}`)} onClick={onClose} className="mt-4 inline-block text-sm underline underline-offset-4">
                Search for “{q}”
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Cart icon with item count; seeds the client cart state and opens the drawer (or links to /cart). */
export function CartCountBadge({ initialCart }: { initialCart: CartView | null }) {
  const { href, cart, setCart, openDrawer, cartType } = useStorefront();
  useEffect(() => {
    setCart(initialCart);
  }, [initialCart, setCart]);
  const count = (cart ?? initialCart)?.itemCount ?? 0;
  const icon = (
    <span className="relative inline-flex">
      <ShoppingBag className="size-5" />
      {count > 0 && (
        <span className="absolute -right-2 -top-2 grid min-w-4 place-items-center rounded-full bg-[var(--sf-accent)] px-1 text-[10px] font-semibold leading-4 text-[var(--sf-accent-text)]">
          {count}
        </span>
      )}
    </span>
  );
  if (cartType === "page") {
    return (
      <Link href={href("/cart")} aria-label={`Cart, ${count} items`}>
        {icon}
      </Link>
    );
  }
  return (
    <button type="button" aria-label={`Cart, ${count} items`} onClick={openDrawer}>
      {icon}
    </button>
  );
}
