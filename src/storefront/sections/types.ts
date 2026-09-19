import type { StorefrontContext } from "@/server/storefront/context";
import type { PublishedTheme } from "@/server/modules/theme";
import type { StorefrontProduct, ProductFilters, SortKey, StorefrontArticleCard } from "@/server/storefront/queries";
import type { CustomerOrderRow } from "@/server/modules/customer-accounts";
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
    password?: { message: string | null };
    /**
     * The signed-in customer's order history. The page runs `requireCustomer` and reads the orders
     * itself, then hands them to the section here — a section takes a RenderContext, never props,
     * and nothing inside a section may decide who is signed in.
     */
    account?: { orders: CustomerOrderRow[]; page: number; pageCount: number; total: number };
    blog?: {
      blog: { id: string; title: string; handle: string };
      articles: StorefrontArticleCard[];
      total: number;
      page: number;
      pageSize: number;
      tag: string | null;
    };
    article?: {
      article: {
        title: string;
        handle: string;
        body: string;
        summary: string | null;
        authorName: string;
        publishedAt: Date | null;
        tags: string[];
        imageUrl: string | null;
        imageAlt: string | null;
        blog: { id: string; title: string; handle: string };
      };
      more: StorefrontArticleCard[];
    };
  };
};

export type SectionProps = { id: string; section: SectionData; ctx: RenderContext };

export type SectionDefinition = {
  schema: SectionSchema;
  Component: (props: SectionProps) => React.ReactNode | Promise<React.ReactNode>;
};
