"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { createFulfillment, fulfillmentInputSchema } from "@/server/modules/orders/operations";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { carrierTrackingUrl } from "./carriers";

/** Fulfill some or all remaining units of one fulfillment order ("Fulfill items" / "Mark as ready for pickup"). */
export async function fulfillItemsAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = parseInput(fulfillmentInputSchema, raw);
  if (!parsed.ok) {
    const fieldErrors = { ...parsed.fieldErrors };
    if (fieldErrors["tracking.url"]) fieldErrors["tracking.url"] = ["Enter a valid URL, like https://example.com/track/123"];
    return fail(parsed.error, fieldErrors);
  }
  const id = z.string().min(1).max(100).safeParse(orderId);
  if (!id.success) return fail("Order not found");
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] }).catch((e: unknown) => {
      // permission problems are user-facing messages, not crashes
      if (e instanceof AuthError) throw new UserError(e.message);
      throw e;
    });
    const input = parsed.data;
    const tracking = input.tracking
      ? { ...input.tracking, url: input.tracking.url || carrierTrackingUrl(input.tracking.company, input.tracking.number) }
      : input.tracking;
    const fulfillment = await createFulfillment(store.id, id.data, { ...input, tracking }, session.user.id);
    return { id: fulfillment.id, name: fulfillment.name };
  });
}
