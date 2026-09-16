import { Suspense } from "react";
import { resolveStorefront } from "@/server/storefront/context";
import { buildRenderContext, RenderSections } from "@/storefront/render";
import { CartDrawer } from "@/storefront/components/cart-drawer";

/**
 * Shopping pages: themed header/footer section groups and the cart drawer. The page itself is only
 * rendered once the chrome has checked the password page, so a closed store never sends any of
 * itself to a visitor without the password.
 */
export default function ShopLayout({ children, params }: LayoutProps<"/sf/[mode]/[key]">) {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <ShopChrome params={params}>{children}</ShopChrome>
    </Suspense>
  );
}

async function ShopChrome({ params, children }: Pick<LayoutProps<"/sf/[mode]/[key]">, "params" | "children">) {
  const sf = await resolveStorefront(params);
  const ctx = await buildRenderContext(sf);
  return (
    <>
      <RenderSections template={ctx.theme.groups.header} ctx={ctx} />
      <main id="main" className="flex-1">
        {children}
      </main>
      <RenderSections template={ctx.theme.groups.footer} ctx={ctx} />
      <CartDrawer />
    </>
  );
}
