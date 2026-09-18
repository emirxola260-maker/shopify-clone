import { deleteProducts, getProductForEdit, saveProduct } from "@/server/modules/products";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, readRawJson, withApiRoute } from "@/server/api/http";
import { parseProductDocument } from "@/server/api/documents";
import { adminProduct } from "@/server/api/serialize";

/**
 * One product. GET hands back `document` — the exact input PUT takes — so a client can round-trip;
 * PUT is a replace, because saveProduct writes the whole product (see src/server/api/documents.ts).
 * A product of another store is a 404, not a 403: the token learns nothing about it either way.
 *
 * The one part of the document PUT does *not* replace is stock: see the comment on the PUT itself.
 */

type Ctx = RouteContext<"/api/admin/[version]/products/[id]">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const product = await getProductForEdit(store.id, idParamSchema.parse(id));
  if (!product) throw new ApiError("not_found", "Product not found");
  return apiOk(adminProduct(product, store.currencyCode), { headers: rateHeaders });
});

export const PUT = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const productId = idParamSchema.parse(id);
  const sent = parseProductDocument(await readRawJson(request));
  const existing = await getProductForEdit(store.id, productId);
  if (!existing) throw new ApiError("not_found", "Product not found");
  // A replace does not replace stock. GET puts each variant's per-location `available` in the
  // document and saveProduct feeds every entry to setAvailable(), which is an absolute set — so a
  // document read before a sale would put the sold units back and write a CORRECTION ledger row
  // for them. Dropping `inventory` leaves an existing variant's levels exactly as they are (a
  // brand-new variant still starts at 0); POST /inventory-levels is how stock moves.
  const document = { ...sent, variants: sent.variants.map((variant) => ({ ...variant, inventory: [] })) };
  const saved = await saveProduct(store.id, productId, document, apiActor(token));
  kickJobs();
  return apiOk({ id: saved.id, handle: saved.handle }, { headers: rateHeaders });
});

export const DELETE = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const deleted = await deleteProducts(store.id, [idParamSchema.parse(id)], apiActor(token));
  if (!deleted) throw new ApiError("not_found", "Product not found");
  kickJobs();
  return apiOk({ id, deleted: true }, { headers: rateHeaders });
});
