import { deleteCollections, getCollectionForEdit, saveCollection } from "@/server/modules/collections";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, readRawJson, withApiRoute } from "@/server/api/http";
import { COLLECTION_DOCUMENT_PRODUCT_LIMIT, parseCollectionDocument } from "@/server/api/documents";
import { adminCollection } from "@/server/api/serialize";

/**
 * One collection, with the same GET-hands-back-what-PUT-takes contract products use — except that
 * a manual collection longer than the document can hold cannot be round-tripped at all, so PUT
 * refuses it rather than dropping the products the document had no room for.
 */

type Ctx = RouteContext<"/api/admin/[version]/collections/[id]">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const collection = await getCollectionForEdit(store.id, idParamSchema.parse(id));
  if (!collection) throw new ApiError("not_found", "Collection not found");
  return apiOk(adminCollection(collection), { headers: rateHeaders });
});

export const PUT = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const collectionId = idParamSchema.parse(id);
  const document = parseCollectionDocument(await readRawJson(request));
  const existing = await getCollectionForEdit(store.id, collectionId);
  // another store's collection is a 404 here, the same answer its GET gives
  if (!existing) throw new ApiError("not_found", "Collection not found");
  if (existing.input.type === "CUSTOM" && existing.productsCount > COLLECTION_DOCUMENT_PRODUCT_LIMIT) {
    throw new ApiError(
      "invalid_request",
      `This collection holds ${existing.productsCount} products and GET returns the first ${COLLECTION_DOCUMENT_PRODUCT_LIMIT}, so replacing it would drop the rest. Change its products in the admin.`,
      { fields: { productIds: [`A collection of more than ${COLLECTION_DOCUMENT_PRODUCT_LIMIT} products can't be replaced through the API`] } },
    );
  }
  const saved = await saveCollection(store.id, collectionId, document, apiActor(token));
  kickJobs();
  return apiOk({ id: saved.id, handle: saved.handle }, { headers: rateHeaders });
});

export const DELETE = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const deleted = await deleteCollections(store.id, [idParamSchema.parse(id)], apiActor(token));
  if (!deleted) throw new ApiError("not_found", "Collection not found");
  kickJobs();
  return apiOk({ id, deleted: true }, { headers: rateHeaders });
});
