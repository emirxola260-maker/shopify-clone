import type { Metadata } from "next";
import { Suspense } from "react";
import { resolveStorefront } from "@/server/storefront/context";
import { getTheme, socialImageUrl } from "@/server/storefront/queries";
import { isLocked } from "@/server/storefront/lock";
import { ThemeStyle, resolveThemeSettings } from "@/storefront/theme-style";
import { StorefrontProvider } from "@/storefront/context";
import { FONT_VARIABLES } from "@/storefront/fonts";
import { AnalyticsBeacon } from "@/storefront/analytics/beacon";

export async function generateMetadata({ params }: LayoutProps<"/sf/[mode]/[key]">): Promise<Metadata> {
  // the root of every storefront page, the password page included: it draws no store content itself
  const { store } = await resolveStorefront(params, { allowLocked: true });
  if (await isLocked(store.id)) return { title: { default: store.name, template: "%s" }, robots: { index: false } };
  const social = await socialImageUrl(store.socialImageFileId);
  // Online Store › Preferences fills these in; a page with its own title or description wins
  return {
    title: { default: store.seoTitle || store.name, template: `%s – ${store.name}` },
    description: store.seoDescription ?? store.description ?? undefined,
    openGraph: {
      siteName: store.name,
      title: store.seoTitle || store.name,
      description: store.seoDescription ?? store.description ?? undefined,
      images: social ? [social] : undefined,
    },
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
  const sf = await resolveStorefront(params, { allowLocked: true });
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
