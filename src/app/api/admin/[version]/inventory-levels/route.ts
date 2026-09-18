import * as z from "zod";
import { listInventoryRows, listLocations, setInventoryAvailable } from "@/server/modules/inventory";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, pageInfo, readPage, readQuery, readRawJson, withApiRoute } from "@/server/api/http";
import { adminInventoryLevel } from "@/server/api/serialize";

/**
 * Stock at a location. POST sets "available" to an absolute number through the very function the
 * admin's own inventory edit calls, so the same ledger row is written either way.
 */

type Ctx = RouteContext<"/api/admin/[version]/inventory-levels">;

const setLevelSchema = z.object({
  inventoryItemId: z.string().trim().min(1).max(64),
  locationId: z.string().trim().min(1).max(64),
  available: z.number().int().min(-1_000_000).max(1_000_000_000),
});

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "read" });
  const url = new URL(request.url);
  const locationId = readQuery(url, "locationId", 64);
  if (!locationId) throw new ApiError("invalid_request", "Pass ?locationId= — stock is always at a location", { fields: { locationId: ["This field is required"] } });
  // listInventoryRows scopes its variants by store but not its levels by location, so a location
  // belonging to nobody (or to another store) would answer "0 everywhere" instead of "no such
  // location". POST checks the same thing through setInventoryAvailable.
  const locations = await listLocations(store.id);
  if (!locations.some((location) => location.id === locationId)) throw new ApiError("not_found", "Location not found");
  // listInventoryRows speaks take/skip; the API speaks page/pageSize, so this is where they meet
  const { page, pageSize, skip, take } = readPage(url);
  const result = await listInventoryRows(store.id, locationId, { q: readQuery(url, "q"), take, skip });
  return apiOk(
    result.rows.map((row) => adminInventoryLevel(row, locationId)),
    { page: pageInfo(page, pageSize, result.total), headers: rateHeaders },
  );
});

export const POST = withApiRoute(async (request: Request, ctx: Ctx) => {
  assertApiVersion((await ctx.params).version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "products", action: "write" });
  const input = setLevelSchema.parse(await readRawJson(request));
  await setInventoryAvailable(store.id, { ...input, actor: apiActor(token) });
  kickJobs();
  return apiOk({ inventoryItemId: input.inventoryItemId, locationId: input.locationId, available: input.available }, { headers: rateHeaders });
});
