import { listLocations } from "@/server/modules/inventory";
import { authenticateAdmin } from "@/server/api/auth";
import { apiOk, assertApiVersion, withApiRoute } from "@/server/api/http";
import { adminLocation } from "@/server/api/serialize";

/** Locations, so a client knows which ids inventory levels can be set at. Read only in v1. */

export const GET = withApiRoute(async (request: Request, ctx: RouteContext<"/api/admin/[version]/locations">) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const locations = await listLocations(store.id);
  return apiOk(locations.map(adminLocation), { headers: rateHeaders });
});
