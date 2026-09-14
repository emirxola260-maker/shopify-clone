"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { createFulfillment, fulfillmentInputSchema } from "@/server/modules/orders/operations";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { TRACKING_URL_ERROR, carrierTrackingUrl } from "../../_lib/carriers";
import { orderAction } from "../../_lib/order-action";

/** Fulfill some or all remaining units of one fulfillment order ("Fulfill items" / "Mark as ready for pickup"). */
export async function fulfillItemsAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  // the service schema only accepts http(s) tracking links; report that next to the field
  const parsed = parseInput(fulfillmentInputSchema, raw);
  if (!parsed.ok) {
    const fieldErrors = { ...parsed.fieldErrors };
    if (fieldErrors["tracking.url"]) fieldErrors["tracking.url"] = [TRACKING_URL_ERROR];
    return fail(parsed.error, fieldErrors);
  }
  const id = z.string().min(1).max(100).safeParse(orderId);
  if (!id.success) return fail("Order not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const input = parsed.data;
    // known carriers link to their public tracking page when no URL was entered
    const tracking = input.tracking ? { ...input.tracking, url: input.tracking.url || carrierTrackingUrl(input.tracking.company, input.tracking.number) } : input.tracking;
    const fulfillment = await createFulfillment(store.id, id.data, { ...input, tracking }, session.user.id);
    return { id: fulfillment.id, name: fulfillment.name };
  });
}
