import { getCollectionProducts, searchProducts, type SortKey } from "@/server/storefront/queries";
import { marketForStore } from "@/server/modules/markets";
import { authenticateStorefront } from "@/server/api/auth";
import { apiOk, assertApiVersion, corsPreflight, pageInfo, readPage, readQuery, STOREFRONT_CACHE_CONTROL, withApiRoute } from "@/server/api/http";
import { storefrontProductCard } from "@/server/api/serialize";

/**
 * Published products, through the very queries the theme uses — so a headless client sees exactly
 * what a shopper sees, and nothing that is draft, archived or unpublished.
 */

const SORTS: readonly SortKey[] = ["manual", "best-selling", "title-ascending", "title-descending", "price-ascending", "price-descending", "created-ascending", "created-descending"];

export const GET = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/products">) => {
    assertApiVersion((await ctx.params).version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const market = await marketForStore(store.id, store.currencyCode);
    const url = new URL(request.url);
    const { page, pageSize } = readPage(url);
    const q = readQuery(url, "q", 100);

    if (q) {
      const found = await searchProducts(store.id, q, page, pageSize);
      return apiOk(
        found.products.map((card) => storefrontProductCard(card, market)),
        { page: pageInfo(page, pageSize, found.total), headers: { ...rateHeaders, "Cache-Control": STOREFRONT_CACHE_CONTROL } },
      );
    }

    // the whole catalog is "the collection with no collection": getCollectionProducts(…, null, …)
    const sort = readQuery(url, "sort", 32);
    const result = await getCollectionProducts(store.id, null, {
      sort: SORTS.includes(sort as SortKey) ? (sort as SortKey) : "best-selling",
      page,
      perPage: pageSize,
      filters: {},
    });
    return apiOk(
      result.products.map((card) => storefrontProductCard(card, market)),
      { page: pageInfo(result.page, result.perPage, result.total), headers: { ...rateHeaders, "Cache-Control": STOREFRONT_CACHE_CONTROL } },
    );
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
