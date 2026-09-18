import { listProducts, saveProduct, type ProductListQuery } from "@/server/modules/products";
import { productInputSchema } from "@/lib/schemas/product";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { apiOk, assertApiVersion, pageInfo, readEnum, readPage, readQuery, readRawJson, withApiRoute } from "@/server/api/http";
import { adminProductListItem } from "@/server/api/serialize";

/** Admin API: the store's products. The store comes from the token, never from the host. */

export const GET = withApiRoute(async (request: Request, ctx: RouteContext<"/api/admin/[version]/products">) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const url = new URL(request.url);
  const { page, pageSize } = readPage(url);
  const query: ProductListQuery = {
    status: readEnum(url, "status", ["ACTIVE", "DRAFT", "ARCHIVED"] as const),
    q: readQuery(url, "q"),
    vendor: readQuery(url, "vendor"),
    productType: readQuery(url, "productType"),
    tag: readQuery(url, "tag"),
    sort: readEnum(url, "sort", ["title-asc", "title-desc", "created-desc", "created-asc", "updated-desc", "inventory-asc", "inventory-desc"] as const),
    page,
    pageSize,
  };
  const result = await listProducts(store.id, query);
  return apiOk(
    result.rows.map((row) => adminProductListItem(row, store.currencyCode)),
    { page: pageInfo(result.page, result.pageSize, result.total), headers: rateHeaders },
  );
});

export const POST = withApiRoute(async (request: Request, ctx: RouteContext<"/api/admin/[version]/products">) => {
  const { version } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const input = productInputSchema.parse(await readRawJson(request));
  const product = await saveProduct(store.id, null, input, apiActor(token));
  kickJobs();
  return apiOk(
    { id: product.id, handle: product.handle },
    { status: 201, headers: { ...rateHeaders, Location: `/api/admin/${version}/products/${product.id}` } },
  );
});
