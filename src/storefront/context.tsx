"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { formatChargedMoney, formatMarketMoney, isPresenting, type MarketPricing } from "@/lib/commerce/markets";
import type { CartView } from "@/server/modules/cart";

type StorefrontClientContext = {
  storeId: string;
  base: string;
  /** the currency every amount is really in, and the only one anything can be charged in */
  currencyCode: string;
  market: MarketPricing;
  /** the page prints a currency the checkout will not charge in */
  presenting: boolean;
  cartType: "drawer" | "page";
  href: (path: string) => string;
  /** format an amount that is already market money: converts for display, never for charging */
  money: (amount: number) => string;
  /** the same amount as the checkout will take it: "$55.00 USD" */
  charged: (amount: number) => string;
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
  market,
  cartType,
  children,
}: {
  storeId: string;
  base: string;
  market: MarketPricing;
  cartType: "drawer" | "page";
  children: React.ReactNode;
}) {
  const [cart, setCart] = useState<CartView | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const href = useCallback((path: string) => `${base}${path.startsWith("/") ? path : `/${path}`}`, [base]);
  // every price reaching a client component is already this market's money; here it is only formatted
  const money = useCallback((amount: number) => formatMarketMoney(amount, market), [market]);
  const charged = useCallback((amount: number) => formatChargedMoney(amount, market), [market]);
  // stable identities: the cart drawer refetches the cart in an effect that depends on closeDrawer,
  // so an arrow recreated whenever `cart` changes would make that effect fetch the cart forever
  const openDrawer = useCallback(() => setDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const value = useMemo(
    () => ({
      storeId,
      base,
      currencyCode: market.shopCurrency,
      market,
      presenting: isPresenting(market),
      cartType,
      href,
      money,
      charged,
      cart,
      setCart,
      drawerOpen,
      openDrawer,
      closeDrawer,
    }),
    [storeId, base, market, cartType, href, money, charged, cart, drawerOpen, openDrawer, closeDrawer],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStorefront() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useStorefront must be used inside <StorefrontProvider>");
  return ctx;
}
