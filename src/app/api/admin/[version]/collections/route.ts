import { listCollections, saveCollection } from "@/server/modules/collections";
import { collectionInputSchema } from "@/lib/schemas/collection";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { apiOk, assertApiVersion, pageInfo, readEnum, readPage, readQuery, readRawJson, withApiRoute } from "@/server/api/http";
import { adminCollectionListItem } from "@/server/api/serialize";

/** Collections, manual and automated. They live behind the products scopes, as they do in the admin. */

type Ctx = RouteContext<"/api/admin/[version]/collections">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const url = new URL(request.url);
  const rows = await listCollections(store.id, { q: readQuery(url, "q"), type: readEnum(url, "type", ["CUSTOM", "SMART"] as const) });
  // listCollections has no paging of its own: a store's collections are few, so the page is cut here
  const { page, pageSize, skip, take } = readPage(url);
  return apiOk(rows.slice(skip, skip + take).map(adminCollectionListItem), { page: pageInfo(page, pageSize, rows.length), headers: rateHeaders });
});

export const POST = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const input = collectionInputSchema.parse(await readRawJson(request));
  const collection = await saveCollection(store.id, null, input, apiActor(token));
  kickJobs();
  return apiOk(
    { id: collection.id, handle: collection.handle },
    { status: 201, headers: { ...rateHeaders, Location: `/api/admin/${version}/collections/${collection.id}` } },
  );
});
