import { THEME_SETTINGS_SCHEMA } from "./theme/settings-schema";
import { withDefaults, type ThemeSettings } from "./theme/types";
import { FONT_STACKS } from "./fonts";

export function resolveThemeSettings(settings: ThemeSettings) {
  return withDefaults(THEME_SETTINGS_SCHEMA, settings);
}

const safeColor = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback);
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Theme settings → CSS custom properties consumed by storefront components. */
export function ThemeStyle({ settings }: { settings: ThemeSettings }) {
  const s = resolveThemeSettings(settings);
  const css = `
:root{
  --sf-bg:${safeColor(s.color_background, "#ffffff")};
  --sf-text:${safeColor(s.color_text, "#121212")};
  --sf-accent:${safeColor(s.color_accent, "#121212")};
  --sf-accent-text:${safeColor(s.color_accent_text, "#ffffff")};
  --sf-muted:${safeColor(s.color_muted, "#f3f3f3")};
  --sf-sale:${safeColor(s.color_sale, "#c0392b")};
  --sf-radius:${num(s.corner_radius, 8)}px;
  --sf-page-width:${num(s.page_width, 1200)}px;
  --sf-heading-scale:${num(s.heading_scale, 100) / 100};
  --sf-font-heading:${FONT_STACKS[String(s.font_heading)] ?? FONT_STACKS.inter};
  --sf-font-body:${FONT_STACKS[String(s.font_body)] ?? FONT_STACKS.inter};
}`;
  return <style dangerouslySetInnerHTML={{ __html: css }} />;
}
