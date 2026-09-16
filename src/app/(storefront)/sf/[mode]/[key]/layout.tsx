import type { Metadata } from "next";
import { Suspense } from "react";
import { resolveStorefront } from "@/server/storefront/context";
import { getTheme } from "@/server/storefront/queries";
import { ThemeStyle, resolveThemeSettings } from "@/storefront/theme-style";
import { StorefrontProvider } from "@/storefront/context";
import { FONT_VARIABLES } from "@/storefront/fonts";
import { AnalyticsBeacon } from "@/storefront/analytics/beacon";

export async function generateMetadata({ params }: LayoutProps<"/sf/[mode]/[key]">): Promise<Metadata> {
  const { store } = await resolveStorefront(params);
  return {
    title: { default: store.name, template: `%s – ${store.name}` },
    description: store.description ?? undefined,
  };
}

/** Store root: theme variables + storefront context. Chrome lives in the (shop) and (checkout) groups. */
export default function StoreLayout({ children, params }: LayoutProps<"/sf/[mode]/[key]">) {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <StoreRoot params={params}>{children}</StoreRoot>
    </Suspense>
  );
}

async function StoreRoot({ params, children }: Pick<LayoutProps<"/sf/[mode]/[key]">, "params" | "children">) {
  const sf = await resolveStorefront(params);
  const theme = await getTheme(sf.store.id);
  const settings = resolveThemeSettings(theme.settings);
  return (
    <div className={`sf-root ${FONT_VARIABLES}`}>
      <ThemeStyle settings={theme.settings} />
      <StorefrontProvider storeId={sf.store.id} base={sf.base} currencyCode={sf.store.currencyCode} cartType={settings.cart_type === "page" ? "page" : "drawer"}>
        {children}
        <Suspense fallback={null}>
          <AnalyticsBeacon base={sf.base} />
        </Suspense>
      </StorefrontProvider>
    </div>
  );
}
