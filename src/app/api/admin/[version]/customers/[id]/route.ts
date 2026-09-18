import { deleteCustomer, getCustomerProfile, updateCustomer } from "@/server/modules/customers";
import { customerUpdateSchema } from "@/lib/customers/schemas";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, readRawJson, withApiRoute } from "@/server/api/http";
import { adminCustomer } from "@/server/api/serialize";

/**
 * One customer. PATCH is genuinely partial — customerUpdateSchema is `.partial()`, and only the
 * keys sent are written — so unlike products there is no whole-document rule here. A duplicate
 * email or phone comes back as a 422 with `fields`, the same sentence the admin form shows.
 */

type Ctx = RouteContext<"/api/admin/[version]/customers/[id]">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "customers", action: "read" });
  const profile = await getCustomerProfile(store.id, idParamSchema.parse(id));
  if (!profile) throw new ApiError("not_found", "Customer not found");
  return apiOk(adminCustomer(profile, store.currencyCode), { headers: rateHeaders });
});

export const PATCH = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "customers", action: "write" });
  const customerId = idParamSchema.parse(id);
  const patch = customerUpdateSchema.parse(await readRawJson(request));
  const existing = await getCustomerProfile(store.id, customerId);
  if (!existing) throw new ApiError("not_found", "Customer not found");
  const { changed } = await updateCustomer(store.id, customerId, patch, apiActor(token));
  kickJobs();
  return apiOk({ id: customerId, changed }, { headers: rateHeaders });
});

export const DELETE = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "customers", action: "write" });
  const customerId = idParamSchema.parse(id);
  const existing = await getCustomerProfile(store.id, customerId);
  if (!existing) throw new ApiError("not_found", "Customer not found");
  const { name } = await deleteCustomer(store.id, customerId);
  return apiOk({ id: customerId, name, deleted: true }, { headers: rateHeaders });
});
