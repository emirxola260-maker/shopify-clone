"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { approveReturn, closeReturn, createReturn, declineReturn, receiveReturnItems } from "@/server/modules/orders/returns";
import { createReturnInputSchema, declineReturnInputSchema, receiveReturnInputSchema } from "@/lib/schemas/returns";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import type { ReturnStatus } from "@/lib/commerce/returns";
import { orderAction } from "../../_lib/order-action";

/*
 * Return actions. Recording, approving, declining, receiving and closing a return are all
 * orders "write" — the money keeps needing orders "refund", which the refund screen checks. Each
 * one re-checks membership and the permission on the server and validates with the service's own
 * schema; quantities are never trusted, the service caps them against what actually shipped.
 */

const idSchema = z.string().trim().min(1).max(100);

/** Record a return for units the customer is sending back (OPEN), or their request (REQUESTED). */
export async function createReturnAction(handle: string, orderId: string, raw: unknown): Promise<ActionResult<{ id: string; name: string; status: ReturnStatus }>> {
  const id = idSchema.safeParse(orderId);
  if (!id.success) return fail("Order not found");
  const parsed = parseInput(createReturnInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const created = await createReturn(store.id, id.data, parsed.data, session.user.id);
    return { id: created.id, name: created.name, status: created.status as ReturnStatus };
  });
}

export async function approveReturnAction(handle: string, returnId: string): Promise<ActionResult<{ status: ReturnStatus }>> {
  const id = idSchema.safeParse(returnId);
  if (!id.success) return fail("Return not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const { status } = await approveReturn(store.id, id.data, session.user.id);
    return { status };
  });
}

export async function declineReturnAction(handle: string, returnId: string, raw: unknown): Promise<ActionResult<{ status: ReturnStatus }>> {
  const id = idSchema.safeParse(returnId);
  if (!id.success) return fail("Return not found");
  const parsed = parseInput(declineReturnInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const { status } = await declineReturn(store.id, id.data, parsed.data, session.user.id);
    return { status };
  });
}

/** The items arrived: count them in and say where they go (restock, damaged, or nowhere). */
export async function receiveReturnItemsAction(
  handle: string,
  returnId: string,
  raw: unknown,
): Promise<ActionResult<{ status: ReturnStatus; closed: boolean; received: number; restocked: number }>> {
  const id = idSchema.safeParse(returnId);
  if (!id.success) return fail("Return not found");
  const parsed = parseInput(receiveReturnInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return receiveReturnItems(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function closeReturnAction(handle: string, returnId: string): Promise<ActionResult<{ status: ReturnStatus }>> {
  const id = idSchema.safeParse(returnId);
  if (!id.success) return fail("Return not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const { status } = await closeReturn(store.id, id.data, session.user.id);
    return { status };
  });
}
