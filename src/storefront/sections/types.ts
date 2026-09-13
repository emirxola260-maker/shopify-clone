import type { StorefrontContext } from "@/server/storefront/context";
import type { PublishedTheme } from "@/server/modules/theme";
import type { StorefrontProduct, ProductFilters, SortKey } from "@/server/storefront/queries";
import type { SectionData, SectionSchema } from "@/storefront/theme/types";
import type { CardOptions } from "@/storefront/components/product-card";

/** Data available to every section while rendering a template. */
export type RenderContext = {
  sf: StorefrontContext;
  theme: PublishedTheme;
  settings: Record<string, unknown>;
  card: CardOptions;
  page: {
    product?: StorefrontProduct;
    collection?: { id: string | null; title: string; handle: string; descriptionHtml: string; imageUrl: string | null; sortOrder: string };
    listing?: { sort: SortKey; page: number; filters: ProductFilters };
    search?: { q: string; page: number };
    html?: { title: string; body: string };
  };
};

export type SectionProps = { id: string; section: SectionData; ctx: RenderContext };

export type SectionDefinition = {
  schema: SectionSchema;
  Component: (props: SectionProps) => React.ReactNode | Promise<React.ReactNode>;
};
