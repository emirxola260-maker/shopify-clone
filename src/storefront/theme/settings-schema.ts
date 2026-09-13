import type { SettingDef } from "./types";

/** Global theme settings (Meridian). Grouped for the editor sidebar. */
export const THEME_SETTINGS_GROUPS: { name: string; settings: SettingDef[] }[] = [
  {
    name: "Logo",
    settings: [
      { id: "logo", type: "image", label: "Logo image" },
      { id: "logo_width", type: "range", label: "Logo width", min: 50, max: 300, step: 10, unit: "px", default: 120 },
      { id: "favicon", type: "image", label: "Favicon" },
    ],
  },
  {
    name: "Colors",
    settings: [
      { id: "color_background", type: "color", label: "Background", default: "#ffffff" },
      { id: "color_text", type: "color", label: "Text", default: "#121212" },
      { id: "color_accent", type: "color", label: "Buttons", default: "#121212" },
      { id: "color_accent_text", type: "color", label: "Button label", default: "#ffffff" },
      { id: "color_muted", type: "color", label: "Muted background", default: "#f3f3f3" },
      { id: "color_sale", type: "color", label: "Sale badge", default: "#c0392b" },
    ],
  },
  {
    name: "Typography",
    settings: [
      {
        id: "font_heading",
        type: "select",
        label: "Headings",
        default: "inter",
        options: [
          { value: "inter", label: "Inter" },
          { value: "playfair", label: "Playfair Display" },
          { value: "dm_sans", label: "DM Sans" },
          { value: "space_grotesk", label: "Space Grotesk" },
          { value: "lora", label: "Lora" },
        ],
      },
      {
        id: "font_body",
        type: "select",
        label: "Body",
        default: "inter",
        options: [
          { value: "inter", label: "Inter" },
          { value: "dm_sans", label: "DM Sans" },
          { value: "lora", label: "Lora" },
        ],
      },
      { id: "heading_scale", type: "range", label: "Heading size", min: 80, max: 150, step: 5, unit: "%", default: 100 },
    ],
  },
  {
    name: "Layout",
    settings: [
      { id: "page_width", type: "range", label: "Page width", min: 1000, max: 1600, step: 100, unit: "px", default: 1200 },
      { id: "corner_radius", type: "range", label: "Corner radius", min: 0, max: 24, step: 2, unit: "px", default: 8 },
    ],
  },
  {
    name: "Product cards",
    settings: [
      {
        id: "card_image_ratio",
        type: "select",
        label: "Image ratio",
        default: "portrait",
        options: [
          { value: "adapt", label: "Adapt to image" },
          { value: "square", label: "Square" },
          { value: "portrait", label: "Portrait" },
        ],
      },
      { id: "card_show_vendor", type: "checkbox", label: "Show vendor", default: false },
      { id: "card_show_second_image", type: "checkbox", label: "Show second image on hover", default: true },
    ],
  },
  {
    name: "Cart",
    settings: [
      {
        id: "cart_type",
        type: "select",
        label: "Cart type",
        default: "drawer",
        options: [
          { value: "drawer", label: "Drawer" },
          { value: "page", label: "Page" },
        ],
      },
    ],
  },
  {
    name: "Social media",
    settings: [
      { id: "social_instagram", type: "url", label: "Instagram" },
      { id: "social_facebook", type: "url", label: "Facebook" },
      { id: "social_tiktok", type: "url", label: "TikTok" },
      { id: "social_x", type: "url", label: "X" },
      { id: "social_youtube", type: "url", label: "YouTube" },
    ],
  },
];

export const THEME_SETTINGS_SCHEMA: SettingDef[] = THEME_SETTINGS_GROUPS.flatMap((g) => g.settings);
