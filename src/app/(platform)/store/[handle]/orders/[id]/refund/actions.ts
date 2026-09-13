"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { createRefund, previewRefund, refundInputSchema } from "@/server/modules/orders/operations";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";
import type { SuggestedRefund } from "@/lib/commerce/refunds";

const orderIdSchema = z.string().min(1).max(100);

/** Recompute the suggested refund (amounts, tax, maximum) for the refund screen. */
export async function previewRefundAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<SuggestedRefund>> {
  const id = orderIdSchema.safeParse(orderId);
  if (!id.success) return fail("Order not found");
  const parsed = parseInput(refundInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { orders: ["refund"] });
    return previewRefund(store.id, id.data, parsed.data);
  });
}

/** Refund items, shipping and/or an amount back to the original payments. */
export async function createRefundAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<{ refundId: string }>> {
  const id = orderIdSchema.safeParse(orderId);
  if (!id.success) return fail("Order not found");
  const parsed = parseInput(refundInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { orders: ["refund"] });
    return createRefund(store.id, id.data, parsed.data, session.user.id);
  });
}
