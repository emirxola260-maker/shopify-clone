/**
 * Online Store 2.0-style theme data model: templates are JSON documents of sections,
 * each section has settings and ordered blocks. Section schemas drive both rendering
 * defaults and (Phase 4) the theme editor's settings panels.
 */
export type SettingType =
  | "text"
  | "textarea"
  | "richtext"
  | "image"
  | "color"
  | "range"
  | "select"
  | "checkbox"
  | "url"
  | "collection"
  | "product"
  | "menu"
  | "font";

export type SettingDef = {
  id: string;
  type: SettingType;
  label: string;
  default?: string | number | boolean | null;
  info?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label: string }[];
};

export type BlockDef = { type: string; name: string; settings: SettingDef[]; limit?: number };

export type TemplateKind =
  | "INDEX"
  | "PRODUCT"
  | "COLLECTION"
  | "LIST_COLLECTIONS"
  | "PAGE"
  | "BLOG"
  | "ARTICLE"
  | "CART"
  | "SEARCH"
  | "CUSTOMERS_ACCOUNT"
  | "PASSWORD"
  | "NOT_FOUND";

export type SectionSchema = {
  type: string;
  name: string;
  settings: SettingDef[];
  blocks?: BlockDef[];
  maxBlocks?: number;
  /** Where merchants may add this section; omitted = everywhere except groups. */
  enabledOn?: TemplateKind[] | "header" | "footer";
  presets?: { name: string; settings?: Record<string, unknown>; blocks?: { type: string; settings?: Record<string, unknown> }[] }[];
};

export type BlockData = { type: string; settings: Record<string, unknown>; disabled?: boolean };

export type SectionData = {
  type: string;
  settings: Record<string, unknown>;
  blocks?: Record<string, BlockData>;
  block_order?: string[];
  disabled?: boolean;
};

export type TemplateData = { sections: Record<string, SectionData>; order: string[] };

export type ThemeSettings = Record<string, unknown>;

/** Resolve a setting value with the schema default as fallback. */
export function settingValue<T = unknown>(schema: SettingDef[], values: Record<string, unknown> | undefined, id: string): T {
  const v = values?.[id];
  if (v !== undefined && v !== null && v !== "") return v as T;
  return schema.find((s) => s.id === id)?.default as T;
}

/** Fill a settings object with schema defaults. */
export function withDefaults(schema: SettingDef[], values: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of schema) out[s.id] = values?.[s.id] ?? s.default ?? null;
  for (const [k, v] of Object.entries(values ?? {})) if (!(k in out)) out[k] = v;
  return out;
}
