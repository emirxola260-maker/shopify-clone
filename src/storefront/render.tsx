import { Suspense } from "react";
import { SECTIONS } from "./sections";
import type { RenderContext } from "./sections/types";
import type { TemplateData, TemplateKind } from "./theme/types";
import { DEFAULT_TEMPLATES } from "./theme/defaults";
import { resolveThemeSettings } from "./theme-style";
import type { StorefrontContext } from "@/server/storefront/context";
import { getTheme } from "@/server/storefront/queries";
import type { PublishedTheme } from "@/server/modules/theme";

/** Render a template's sections in order. Unknown or disabled sections are skipped. */
export function RenderSections({ template, ctx }: { template: TemplateData; ctx: RenderContext }) {
  return (
    <>
      {template.order.map((id) => {
        const section = template.sections[id];
        if (!section || section.disabled) return null;
        const def = SECTIONS[section.type];
        if (!def) return null;
        const Component = def.Component;
        return (
          <div key={id} id={`section-${id}`} data-section-id={id} data-section-type={section.type}>
            <Suspense fallback={<div className="min-h-24" />}>
              <Component id={id} section={section} ctx={ctx} />
            </Suspense>
          </div>
        );
      })}
    </>
  );
}

/** Build the render context for a page from the published theme (or a given one, for the editor's preview). */
export async function buildRenderContext(sf: StorefrontContext, page: RenderContext["page"] = {}, override?: PublishedTheme): Promise<RenderContext> {
  const theme = override ?? (await getTheme(sf.store.id));
  const settings = resolveThemeSettings(theme.settings);
  return {
    sf,
    theme,
    settings,
    card: {
      imageRatio: String(settings.card_image_ratio ?? "portrait"),
      showVendor: Boolean(settings.card_show_vendor),
      showSecondImage: settings.card_show_second_image !== false,
    },
    page,
  };
}

export async function RenderTemplate({ kind, sf, page, theme }: { kind: TemplateKind; sf: StorefrontContext; page?: RenderContext["page"]; theme?: PublishedTheme }) {
  const ctx = await buildRenderContext(sf, page, theme);
  const template = ctx.theme.templates[kind] ?? DEFAULT_TEMPLATES[kind] ?? { sections: {}, order: [] };
  return <RenderSections template={template} ctx={ctx} />;
}
