import type { SectionSchema, TemplateData, TemplateKind } from "@/storefront/theme/types";

/** One editable document of the theme: a template, or the header/footer section group. */
export type TargetKey = `template:${TemplateKind}` | "group:header" | "group:footer";

export type EditorDocs = Record<TargetKey, TemplateData>;

export type Selection = { key: TargetKey; id: string } | { key: "theme-settings"; id: "" } | null;

export const targetOf = (key: TargetKey) =>
  key.startsWith("template:") ? ({ kind: "template" as const, template: key.slice("template:".length) as TemplateKind }) : ({ kind: "group" as const, group: key.slice("group:".length) as "header" | "footer" });

export const TEMPLATE_LABELS: Record<TemplateKind, string> = {
  INDEX: "Home page",
  PRODUCT: "Product",
  COLLECTION: "Collection",
  LIST_COLLECTIONS: "Collections list",
  PAGE: "Page",
  BLOG: "Blog",
  ARTICLE: "Blog post",
  CART: "Cart",
  SEARCH: "Search results",
  CUSTOMERS_ACCOUNT: "Account",
  PASSWORD: "Password",
  NOT_FOUND: "404 page",
};

/** A new section id, unique within its document. */
export function newId(existing: string[], prefix: string) {
  const base = prefix.replace(/[^a-z0-9]+/gi, "-").slice(0, 20) || "section";
  for (let n = 1; ; n++) {
    const candidate = `${base}-${n}`;
    if (!existing.includes(candidate)) return candidate;
  }
}

/** The sections a merchant may add here, in the order the picker shows them. */
export function addableSections(schemas: Record<string, SectionSchema>, key: TargetKey) {
  const target = targetOf(key);
  return Object.values(schemas)
    .filter((s) => (target.kind === "group" ? s.enabledOn === target.group : !s.enabledOn || (Array.isArray(s.enabledOn) && s.enabledOn.includes(target.template))))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Sections whose content is the template itself (main-product, main-blog…) can't be added twice. */
export const isMainSection = (type: string) => type.startsWith("main-");
