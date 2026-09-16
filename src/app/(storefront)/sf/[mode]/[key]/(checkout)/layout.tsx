import Link from "next/link";
import { Suspense } from "react";
import { ShoppingBag } from "lucide-react";
import { resolveStorefront } from "@/server/storefront/context";
import { getTheme } from "@/server/storefront/queries";

/** Checkout and order status: a focused layout without the store's navigation. */
export default function CheckoutLayout({ children, params }: LayoutProps<"/sf/[mode]/[key]">) {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <CheckoutChrome params={params}>{children}</CheckoutChrome>
    </Suspense>
  );
}

async function CheckoutChrome({ params, children }: Pick<LayoutProps<"/sf/[mode]/[key]">, "params" | "children">) {
  const sf = await resolveStorefront(params);
  const theme = await getTheme(sf.store.id);
  const logo = typeof theme.settings.logo === "string" ? theme.settings.logo : null;
  return (
    <>
      <header className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)]">
        <div className="mx-auto flex h-16 max-w-[var(--sf-page-width)] items-center justify-between px-5">
          <Link href={`${sf.base}/`} className="sf-heading text-xl">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo ? <img src={logo} alt={sf.store.name} style={{ width: Number(theme.settings.logo_width ?? 120) }} /> : sf.store.name}
          </Link>
          <Link href={`${sf.base}/cart`} aria-label="Cart">
            <ShoppingBag className="size-5" />
          </Link>
        </div>
      </header>
      <main id="main" className="flex-1">
        {children}
      </main>
    </>
  );
}
