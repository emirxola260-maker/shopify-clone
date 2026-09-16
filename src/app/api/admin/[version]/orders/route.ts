import { listOrders, type OrderListQuery } from "@/server/modules/orders/queries";
import { authenticateAdmin } from "@/server/api/auth";
import { apiOk, assertApiVersion, pageInfo, readEnum, readPage, readQuery, withApiRoute } from "@/server/api/http";
import { adminOrderListItem } from "@/server/api/serialize";

/**
 * Orders, read only. There is no POST: an order is created by checkout or by a draft order, and
 * giving the API a second way to make one would give the store two different truths about stock.
 */

export const GET = withApiRoute(async (request: Request, ctx: RouteContext<"/api/admin/[version]/orders">) => {
  assertApiVersion((await ctx.params).version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "orders", action: "read" });
  const url = new URL(request.url);
  const { page, pageSize } = readPage(url);
  const query: OrderListQuery = {
    tab: readEnum(url, "tab", ["all", "unfulfilled", "unpaid", "open", "archived"] as const),
    q: readQuery(url, "q"),
    // these reach enum columns, so an unknown value is the caller's 422, not a Prisma error
    financialStatus: readEnum(url, "financialStatus", ["PENDING", "AUTHORIZED", "PARTIALLY_PAID", "PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED"] as const),
    fulfillmentStatus: readEnum(url, "fulfillmentStatus", ["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "ON_HOLD", "SCHEDULED"] as const),
    page,
    pageSize,
  };
  const result = await listOrders(store.id, query);
  return apiOk(result.rows.map(adminOrderListItem), { page: pageInfo(result.page, result.pageSize, result.total), headers: rateHeaders });
});
