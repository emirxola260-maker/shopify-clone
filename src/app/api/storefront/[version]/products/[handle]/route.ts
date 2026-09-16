import { getProductByHandle } from "@/server/storefront/queries";
import { marketForStore } from "@/server/modules/markets";
import { authenticateStorefront } from "@/server/api/auth";
import { ApiError, apiOk, assertApiVersion, corsPreflight, STOREFRONT_CACHE_CONTROL, withApiRoute } from "@/server/api/http";
import { storefrontProduct } from "@/server/api/serialize";

/** One published product by handle. Draft, archived and unpublished products are simply not there. */

export const GET = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/products/[handle]">) => {
    const { version, handle } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const product = await getProductByHandle(store.id, decodeURIComponent(handle).slice(0, 255));
    if (!product) throw new ApiError("not_found", "Product not found");
    const market = await marketForStore(store.id, store.currencyCode);
    return apiOk(storefrontProduct(product, market), { headers: { ...rateHeaders, "Cache-Control": STOREFRONT_CACHE_CONTROL } });
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
