import * as z from "zod";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { updateOrderNote, updateOrderTags } from "@/server/modules/orders/operations";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { kickJobs } from "@/server/jobs/kick";
import { authenticateAdmin } from "@/server/api/auth";
import { apiActor } from "@/server/api/actor";
import { ApiError, apiOk, assertApiVersion, readRawJson, withApiRoute } from "@/server/api/http";
import { adminOrder } from "@/server/api/serialize";

/**
 * One order. PATCH takes the note and the tags and nothing else: fulfilling, refunding, capturing
 * and cancelling all move money or stock, and each has its own rules the admin screens enforce.
 */

type Ctx = RouteContext<"/api/admin/[version]/orders/[id]">;

const orderPatchSchema = z
  .object({ note: z.string().max(5000).nullish(), tags: z.array(z.string().trim().max(255)).max(250).optional() })
  .refine((v) => v.note !== undefined || v.tags !== undefined, "Send a note or tags to change");

export const GET = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, rateHeaders } = await authenticateAdmin(request, { resource: "orders", action: "read" });
  const detail = await getOrderDetail(store.id, idParamSchema.parse(id));
  if (!detail) throw new ApiError("not_found", "Order not found");
  return apiOk(adminOrder(detail), { headers: rateHeaders });
});

export const PATCH = withApiRoute(async (request: Request, ctx: Ctx) => {
  const { version, id } = await ctx.params;
  assertApiVersion(version);
  const { store, token, rateHeaders } = await authenticateAdmin(request, { resource: "orders", action: "write" });
  const orderId = idParamSchema.parse(id);
  const patch = orderPatchSchema.parse(await readRawJson(request));
  const detail = await getOrderDetail(store.id, orderId);
  if (!detail) throw new ApiError("not_found", "Order not found");
  if (patch.note !== undefined) await updateOrderNote(store.id, orderId, patch.note ?? "", apiActor(token));
  if (patch.tags !== undefined) await updateOrderTags(store.id, orderId, patch.tags, apiActor(token));
  kickJobs();
  const updated = await getOrderDetail(store.id, orderId);
  return apiOk(adminOrder(updated!), { headers: rateHeaders });
});
