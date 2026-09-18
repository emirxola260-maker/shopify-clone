import { createCustomer, listCustomers } from "@/server/modules/customers";
import { customerCreateSchema } from "@/lib/customers/schemas";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, pageInfo, readPage, readQuery, readRawJson, withApiRoute } from "@/server/api/http";
import { adminCustomerListItem } from "@/server/api/serialize";

/**
 * Customers. `query` takes the same segment language the admin's own search bar takes; a query it
 * can't parse comes back as a 422 with the message the admin would show.
 */

type Ctx = RouteContext<"/api/admin/[version]/customers">;

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "customers", action: "read" });
  const url = new URL(request.url);
  const { page, pageSize } = readPage(url);
  const result = await listCustomers(store, { q: readQuery(url, "q"), query: readQuery(url, "query", 1000), page, pageSize });
  if (!result.ok) throw new ApiError("invalid_request", result.error.message);
  return apiOk(
    result.rows.map((row) => adminCustomerListItem(row, store.currencyCode)),
    { page: pageInfo(result.page, result.pageSize, result.total), headers: rateHeaders },
  );
});

export const POST = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "customers", action: "write" });
  const input = customerCreateSchema.parse(await readRawJson(request));
  const customer = await createCustomer(store.id, input, apiActor(token));
  kickJobs();
  return apiOk({ id: customer.id }, { status: 201, headers: { ...rateHeaders, Location: `/api/admin/${version}/customers/${customer.id}` } });
});
