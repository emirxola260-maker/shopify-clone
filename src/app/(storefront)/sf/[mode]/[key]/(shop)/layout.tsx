import { Suspense } from "react";
import { resolveStorefront } from "@/server/storefront/context";
import { buildRenderContext, RenderSections } from "@/storefront/render";
import { CartDrawer } from "@/storefront/components/cart-drawer";

/** Shopping pages: themed header/footer section groups and the cart drawer. */
export default function ShopLayout({ children, params }: LayoutProps<"/sf/[mode]/[key]">) {
  return (
    <Suspense fallback={<main className="flex-1">{children}</main>}>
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
