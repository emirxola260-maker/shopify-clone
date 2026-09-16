import Link from "next/link";
import { getCollectionProducts, listStorefrontCollections, SORT_OPTIONS } from "@/server/storefront/queries";
import { ProductCard, ProductGrid } from "@/storefront/components/product-card";
import { CollectionToolbar } from "@/storefront/components/collection-toolbar";
import { applyMarketToCard, marketPrice } from "@/lib/commerce/markets";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import type { SectionDefinition, SectionProps } from "./types";

const bannerSchema: SectionSchema = {
  type: "main-collection-banner",
  name: "Collection banner",
  enabledOn: ["COLLECTION"],
  settings: [
    { id: "show_description", type: "checkbox", label: "Show collection description", default: true },
    { id: "show_image", type: "checkbox", label: "Show collection image", default: true },
  ],
};

function CollectionBanner({ section, ctx }: SectionProps) {
  const c = ctx.page.collection;
  if (!c) return null;
  const showImage = settingValue<boolean>(bannerSchema.settings, section.settings, "show_image") && c.imageUrl;
  return (
    <div className="mx-auto grid max-w-[var(--sf-page-width)] items-center gap-8 px-5 pb-6 pt-12 md:grid-cols-2">
      <div className="space-y-4">
        <h1 className="sf-heading text-[calc(2.5rem*var(--sf-heading-scale))] leading-tight">{c.title}</h1>
        {settingValue<boolean>(bannerSchema.settings, section.settings, "show_description") && c.descriptionHtml && (
          <div className="sf-rte opacity-80" dangerouslySetInnerHTML={{ __html: c.descriptionHtml }} />
        )}
      </div>
      {showImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={c.imageUrl!} alt="" className="aspect-[16/9] w-full rounded-[var(--sf-radius)] object-cover" />
      )}
    </div>
  );
}

const gridSchema: SectionSchema = {
  type: "main-collection-product-grid",
  name: "Product grid",
  enabledOn: ["COLLECTION"],
  settings: [
    { id: "products_per_page", type: "range", label: "Products per page", min: 8, max: 48, step: 4, default: 24 },
    { id: "columns", type: "range", label: "Columns on desktop", min: 2, max: 5, step: 1, default: 4 },
    { id: "enable_filtering", type: "checkbox", label: "Enable filtering", default: true },
    { id: "enable_sorting", type: "checkbox", label: "Enable sorting", default: true },
  ],
};

async function CollectionGrid({ section, ctx }: SectionProps) {
  const c = ctx.page.collection;
  const listing = ctx.page.listing;
  if (!c || !listing) return null;
  const s = (id: string) => settingValue<number | boolean>(gridSchema.settings, section.settings, id);
  const perPage = Number(s("products_per_page"));
  const cached = await getCollectionProducts(ctx.sf.store.id, c.id, { sort: listing.sort, page: listing.page, perPage, filters: listing.filters });
  // the cached query is market-independent; the market is applied on the way out, here and nowhere else
  const market = ctx.sf.market;
  const result = {
    ...cached,
    products: cached.products.map((p) => applyMarketToCard(p, market)),
    facets: { ...cached.facets, priceMax: marketPrice(cached.facets.priceMax, market.priceAdjustmentBps) },
  };
  const pages = Math.max(1, Math.ceil(result.total / perPage));
  const pageHref = (n: number) => {
    const qs = new URLSearchParams();
    if (listing.sort) qs.set("sort", listing.sort);
    if (n > 1) qs.set("page", String(n));
    return `${ctx.sf.base}/collections/${c.handle}${qs.size ? `?${qs}` : ""}`;
  };
  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 pb-10">
      <CollectionToolbar
        sortOptions={SORT_OPTIONS}
        sort={listing.sort}
        total={result.total}
        enableFiltering={Boolean(s("enable_filtering"))}
        enableSorting={Boolean(s("enable_sorting"))}
        facets={result.facets}
        market={ctx.sf.market}
      />
      {result.products.length === 0 ? (
        <div className="py-20 text-center">
          <p className="sf-heading text-xl">No products found</p>
          <p className="mt-2 opacity-70">Try removing some filters.</p>
        </div>
      ) : (
        <ProductGrid columns={Number(s("columns"))}>
          {result.products.map((p) => (
            <ProductCard key={p.id} product={p} base={ctx.sf.base} market={ctx.sf.market} options={ctx.card} />
          ))}
        </ProductGrid>
      )}
      {pages > 1 && (
        <nav aria-label="Pagination" className="mt-12 flex items-center justify-center gap-2 text-sm">
          {listing.page > 1 && (
            <Link href={pageHref(listing.page - 1)} className="rounded-full px-3 py-1.5 hover:bg-[var(--sf-muted)]">
              ← Previous
            </Link>
          )}
          {Array.from({ length: pages }, (_, i) => i + 1)
            .filter((n) => n === 1 || n === pages || Math.abs(n - listing.page) <= 2)
            .map((n) => (
              <Link key={n} href={pageHref(n)} aria-current={n === listing.page ? "page" : undefined} className={n === listing.page ? "rounded-full bg-[var(--sf-text)] px-3 py-1.5 text-[var(--sf-bg)]" : "rounded-full px-3 py-1.5 hover:bg-[var(--sf-muted)]"}>
                {n}
              </Link>
            ))}
          {listing.page < pages && (
            <Link href={pageHref(listing.page + 1)} className="rounded-full px-3 py-1.5 hover:bg-[var(--sf-muted)]">
              Next →
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

const listSchema: SectionSchema = {
  type: "main-list-collections",
  name: "Collections list page",
  enabledOn: ["LIST_COLLECTIONS"],
  settings: [{ id: "heading", type: "text", label: "Heading", default: "Collections" }],
};

async function ListCollections({ section, ctx }: SectionProps) {
  const collections = await listStorefrontCollections(ctx.sf.store.id);
  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-12">
      <h1 className="sf-heading mb-10 text-[calc(2.5rem*var(--sf-heading-scale))]">{String(settingValue(listSchema.settings, section.settings, "heading"))}</h1>
      {collections.length === 0 ? (
        <p className="opacity-70">No collections yet.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-6 md:grid-cols-3">
          {collections.map((c) => (
            <li key={c.id}>
              <Link href={`${ctx.sf.base}/collections/${c.handle}`} className="group block">
                <div className="aspect-square overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.imageUrl && <img src={c.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />}
                </div>
                <p className="mt-3 underline-offset-4 group-hover:underline">
                  {c.title} <span className="opacity-60">({c.productsCount})</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const collectionSections: Record<string, SectionDefinition> = {
  "main-collection-banner": { schema: bannerSchema, Component: CollectionBanner },
  "main-collection-product-grid": { schema: gridSchema, Component: CollectionGrid },
  "main-list-collections": { schema: listSchema, Component: ListCollections },
};
