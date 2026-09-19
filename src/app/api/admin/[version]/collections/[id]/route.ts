import { COLLECTION_EDITOR_WINDOW, deleteCollections, getCollectionDocument, getCollectionSize, saveCollection } from "@/server/modules/collections";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, readRawJson, withApiRoute } from "@/server/api/http";
import { COLLECTION_DOCUMENT_PRODUCT_LIMIT, parseCollectionDocument } from "@/server/api/documents";
import { adminCollection } from "@/server/api/serialize";

/**
 * One collection, with the same GET-hands-back-what-PUT-takes contract products use. The read is
 * getCollectionDocument, not the editor's getCollectionForEdit: `document.productIds` names every
 * product a manual collection holds, so one of any length round-trips. Past the 5000 the document
 * schema can carry the round trip stops being possible, and PUT refuses it — by its own size,
 * before the body is parsed — rather than dropping the products the document had no room for.
 * PUT's pre-read is getCollectionSize and not the document: it replaces the membership from the
 * request, so reading the collection's current ids would be a query whose answer it discards.
 */

type Ctx = RouteContext<"/api/admin/[version]/collections/[id]">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const collection = await getCollectionDocument(store.id, idParamSchema.parse(id));
  if (!collection) throw new ApiError("not_found", "Collection not found");
  return apiOk(adminCollection(collection), { headers: rateHeaders });
});

export const PUT = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const collectionId = idParamSchema.parse(id);
  /*
   * The collection's own size is answered before the body is validated, and that order is the whole
   * point: past the ceiling, the document GET hands out is longer than `collectionInputSchema` will
   * parse, so a client doing exactly the round trip this route advertises would otherwise be told
   * its array is too big rather than why this collection cannot be replaced.
   */
  const existing = await getCollectionSize(store.id, collectionId);
  // another store's collection is a 404 here, the same answer its GET gives
  if (!existing) throw new ApiError("not_found", "Collection not found");
  if (existing.type === "CUSTOM" && existing.productsCount > COLLECTION_DOCUMENT_PRODUCT_LIMIT) {
    throw new ApiError(
      "invalid_request",
      // the admin is a safe place to send them: its editor loads a window of the collection and its
      // save names that window (`seenWindow`), so the products it never loaded are kept
      `This collection holds ${existing.productsCount} products and a document carries at most ${COLLECTION_DOCUMENT_PRODUCT_LIMIT}, so replacing it would drop the rest. It can't be replaced as one list while it is this long; the admin's collection editor changes its first ${COLLECTION_EDITOR_WINDOW} products and keeps the others.`,
      { fields: { productIds: [`A collection of more than ${COLLECTION_DOCUMENT_PRODUCT_LIMIT} products can't be replaced through the API`] } },
    );
  }
  const document = parseCollectionDocument(await readRawJson(request));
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
