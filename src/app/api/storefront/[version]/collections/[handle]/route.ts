import { defaultSortFor, getCollectionByHandle, getCollectionProducts, type SortKey } from "@/server/storefront/queries";
import { marketForStore } from "@/server/modules/markets";
import { authenticateStorefront } from "@/server/api/auth";
import { ApiError, apiOk, assertApiVersion, corsPreflight, pageInfo, readPage, readQuery, STOREFRONT_CACHE_CONTROL, withApiRoute } from "@/server/api/http";
import { storefrontCollection, storefrontMarketInfo, storefrontProductCard } from "@/server/api/serialize";

/**
 * One collection and its products, sorted and paged by the theme's own rules — including "all",
 * the whole-catalog collection the storefront serves without a Collection row behind it.
 */

const SORTS: readonly SortKey[] = ["manual", "best-selling", "title-ascending", "title-descending", "price-ascending", "price-descending", "created-ascending", "created-descending"];

export const GET = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/collections/[handle]">) => {
    const { version, handle } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const collection = await getCollectionByHandle(store.id, decodeURIComponent(handle).slice(0, 255));
    if (!collection) throw new ApiError("not_found", "Collection not found");

    const url = new URL(request.url);
    const { page, pageSize } = readPage(url);
    const asked = readQuery(url, "sort", 32);
    const sort = SORTS.includes(asked as SortKey) ? (asked as SortKey) : defaultSortFor(collection.sortOrder);
    const result = await getCollectionProducts(store.id, collection.id, { sort, page, perPage: pageSize, filters: {} });
    const market = await marketForStore(store.id, store.currencyCode);

    return apiOk(
      {
        collection: storefrontCollection(collection),
        sort,
        market: storefrontMarketInfo(market),
        products: result.products.map((card) => storefrontProductCard(card, market)),
      },
      { page: pageInfo(result.page, result.perPage, result.total), headers: { ...rateHeaders, "Cache-Control": STOREFRONT_CACHE_CONTROL } },
    );
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
