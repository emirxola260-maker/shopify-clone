"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { formatMoney } from "@/lib/money";
import type { CartView } from "@/server/modules/cart";

type StorefrontClientContext = {
  storeId: string;
  base: string;
  currencyCode: string;
  cartType: "drawer" | "page";
  href: (path: string) => string;
  money: (amount: number) => string;
  cart: CartView | null;
  setCart: (cart: CartView | null) => void;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
};

const Ctx = createContext<StorefrontClientContext | null>(null);

export function StorefrontProvider({
  storeId,
  base,
  currencyCode,
  cartType,
  children,
}: {
  storeId: string;
  base: string;
  currencyCode: string;
  cartType: "drawer" | "page";
  children: React.ReactNode;
}) {
  const [cart, setCart] = useState<CartView | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const href = useCallback((path: string) => `${base}${path.startsWith("/") ? path : `/${path}`}`, [base]);
  const money = useCallback((amount: number) => formatMoney(amount, currencyCode), [currencyCode]);
  const value = useMemo(
    () => ({
      storeId,
      base,
      currencyCode,
      cartType,
      href,
      money,
      cart,
      setCart,
      drawerOpen,
      openDrawer: () => setDrawerOpen(true),
      closeDrawer: () => setDrawerOpen(false),
    }),
    [storeId, base, currencyCode, cartType, href, money, cart, drawerOpen],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStorefront() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useStorefront must be used inside <StorefrontProvider>");
  return ctx;
}
