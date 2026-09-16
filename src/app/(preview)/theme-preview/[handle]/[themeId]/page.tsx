import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { loadDraftTheme } from "@/server/modules/theme/editor";
import { previewPageData } from "@/server/storefront/preview";
import type { StorefrontContext } from "@/server/storefront/context";
import { baseMarket } from "@/lib/commerce/markets";
import { buildRenderContext, RenderSections } from "@/storefront/render";
import { ThemeStyle, resolveThemeSettings } from "@/storefront/theme-style";
import { StorefrontProvider } from "@/storefront/context";
import { FONT_VARIABLES } from "@/storefront/fonts";
import { TEMPLATE_KINDS } from "@/lib/schemas/theme";
import type { TemplateKind } from "@/storefront/theme/types";
import { suspended } from "@/components/suspended";
import { PreviewBridge } from "./preview-bridge";

export const metadata = { title: "Theme preview", robots: { index: false } };

/**
 * What the theme editor shows in its frame: one template of the theme's draft, with the store's own
 * content. It lives on the admin host so the merchant's session guards it — an unpublished draft is
 * nobody else's business.
 */
export default suspended(async function ThemePreviewPage({ params, searchParams }: PageProps<"/theme-preview/[handle]/[themeId]">) {
  const { handle, themeId } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { content: ["read"] });
  const wanted = typeof sp.template === "string" ? sp.template : "INDEX";
  const kind = (TEMPLATE_KINDS as readonly string[]).includes(wanted) ? (wanted as TemplateKind) : "INDEX";

  const theme = await loadDraftTheme(store.id, themeId).catch(() => null);
  if (!theme) notFound();
  const { page, missing } = await previewPageData(store.id, kind);
  // the editor previews the store's own prices: the primary market's rules, with nothing converted
  const sf: StorefrontContext = { store, handle, key: handle, mode: "path", base: `/s/${handle}`, market: baseMarket(store.currencyCode) };
  const ctx = await buildRenderContext(sf, page, theme);
  const settings = resolveThemeSettings(theme.settings);

  return (
    <div className={`sf-root ${FONT_VARIABLES}`}>
      <ThemeStyle settings={theme.settings} />
      <style>{`[data-section-id]{position:relative;outline-offset:-2px}[data-section-id]:hover{outline:2px dashed color-mix(in srgb, var(--sf-text) 30%, transparent)}[data-section-id].sf-selected{outline:2px solid var(--sf-accent)}`}</style>
      <StorefrontProvider storeId={store.id} base={sf.base} market={sf.market} cartType={settings.cart_type === "page" ? "page" : "drawer"}>
        <RenderSections template={ctx.theme.groups.header} ctx={ctx} />
        <main id="main" className="flex-1">
          {missing ? <p className="mx-auto max-w-xl px-5 py-24 text-center text-sm opacity-70">{missing}</p> : <RenderSections template={ctx.theme.templates[kind] ?? { sections: {}, order: [] }} ctx={ctx} />}
        </main>
        <RenderSections template={ctx.theme.groups.footer} ctx={ctx} />
      </StorefrontProvider>
      <PreviewBridge />
    </div>
  );
}, null);
