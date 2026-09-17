"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { editOrder, previewOrderEdit, type OrderEditResult } from "@/server/modules/orders/edit";
import { searchDraftProducts } from "@/server/modules/draft-orders";
import type { DraftPickerProduct } from "@/server/modules/draft-orders/types";
import { orderEditInputSchema, orderEditRequestSchema } from "@/lib/schemas/order-edit";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import type { OrderEditPlan } from "@/lib/commerce/order-edit";
import { orderAction } from "../../_lib/order-action";

/*
 * Order-edit actions. Adding items is orders "write"; taking items off sends money back, so it
 * needs orders "refund" as well — which the built-in "staff" role does not have. That check is
 * decidable here because removals are an explicit delta list: an empty `removals` really means
 * "nothing is being taken off". Each action re-checks membership and the permission on the server
 * and validates with the service's own schema; the service re-prices everything itself.
 */

const orderIdSchema = z.string().trim().min(1).max(100);
const querySchema = z.string().trim().max(100).catch("");

/** Recompute what the edit would add, remove, owe and refund, for the summary card. */
export async function previewOrderEditAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<OrderEditPlan>> {
  const id = orderIdSchema.safeParse(orderId);
  if (!id.success) return fail("Order not found");
  const parsed = parseInput(orderEditRequestSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store } = await requireStore(handle, { orders: ["write"] });
    return previewOrderEdit(store.id, id.data, parsed.data);
  });
}

/** Apply the edit: add the items, refund the removed ones, recompute what the customer owes. */
export async function saveOrderEditAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<OrderEditResult>> {
  const id = orderIdSchema.safeParse(orderId);
  if (!id.success) return fail("Order not found");
  const parsed = parseInput(orderEditInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: parsed.data.removals.length ? ["write", "refund"] : ["write"] });
    return editOrder(store.id, id.data, parsed.data, session.user.id);
  });
}

/** The product picker's search, with this screen's own permission rather than the draft editor's. */
export async function searchOrderEditProductsAction(handle: string, q: string): Promise<DraftPickerProduct[]> {
  const { store } = await requireStore(handle, { orders: ["write"] });
  return searchDraftProducts(store.id, querySchema.parse(q));
}
