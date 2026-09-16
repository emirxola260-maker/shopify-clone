import { listStorefrontCollections } from "@/server/storefront/queries";
import { authenticateStorefront } from "@/server/api/auth";
import { apiOk, assertApiVersion, corsPreflight, pageInfo, readPage, STOREFRONT_CACHE_CONTROL, withApiRoute } from "@/server/api/http";
import { storefrontCollection } from "@/server/api/serialize";

/** Published collections, in the theme's own order. */

export const GET = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/collections">) => {
    assertApiVersion((await ctx.params).version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const rows = await listStorefrontCollections(store.id);
    const { page, pageSize, skip, take } = readPage(new URL(request.url));
    return apiOk(rows.slice(skip, skip + take).map((row) => storefrontCollection(row)), {
      page: pageInfo(page, pageSize, rows.length),
      headers: { ...rateHeaders, "Cache-Control": STOREFRONT_CACHE_CONTROL },
    });
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
