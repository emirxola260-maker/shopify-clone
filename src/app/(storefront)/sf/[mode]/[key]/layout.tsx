import type { Metadata } from "next";
import { Suspense } from "react";
import { resolveStorefront } from "@/server/storefront/context";
import { buildRenderContext, RenderSections } from "@/storefront/render";
import { ThemeStyle } from "@/storefront/theme-style";
import { StorefrontProvider } from "@/storefront/context";
import { CartDrawer } from "@/storefront/components/cart-drawer";
import { FONT_VARIABLES } from "@/storefront/fonts";

export async function generateMetadata({ params }: LayoutProps<"/sf/[mode]/[key]">): Promise<Metadata> {
  const { store } = await resolveStorefront(params);
  return {
    title: { default: store.name, template: `%s – ${store.name}` },
    description: store.description ?? undefined,
  };
}

export default function StoreLayout({ children, params }: LayoutProps<"/sf/[mode]/[key]">) {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <StoreShell params={params}>{children}</StoreShell>
    </Suspense>
  );
}

async function StoreShell({ params, children }: Pick<LayoutProps<"/sf/[mode]/[key]">, "params" | "children">) {
  const sf = await resolveStorefront(params);
  const ctx = await buildRenderContext(sf);
  const cartType = ctx.settings.cart_type === "page" ? "page" : "drawer";
  return (
    <div className={`sf-root ${FONT_VARIABLES}`}>
      <ThemeStyle settings={ctx.theme.settings} />
      <StorefrontProvider storeId={sf.store.id} base={sf.base} currencyCode={sf.store.currencyCode} cartType={cartType}>
        <RenderSections template={ctx.theme.groups.header} ctx={ctx} />
        <main id="main" className="flex-1">
          {children}
        </main>
        <RenderSections template={ctx.theme.groups.footer} ctx={ctx} />
        <CartDrawer />
      </StorefrontProvider>
    </div>
  );
}
