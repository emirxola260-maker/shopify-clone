"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import {
  completeDraftOrder,
  deleteDraftOrders,
  draftInvoiceInputSchema,
  draftOrderInputSchema,
  saveDraftOrder,
  searchDraftCustomers,
  searchDraftProducts,
  sendDraftInvoice,
} from "@/server/modules/draft-orders";
import type { DraftCustomerSummary, DraftPickerProduct } from "@/server/modules/draft-orders/types";
import { orderAction } from "../_lib/order-action";

const idSchema = z.string().min(1).max(64);
const querySchema = z.string().max(200).catch("");

/** The first field message reads better in a toast than the generic "fix the highlighted fields". */
const firstError = (fieldErrors: Record<string, string[]>, fallback: string) => Object.values(fieldErrors)[0]?.[0] ?? fallback;

export async function saveDraftOrderAction(handle: string, draftId: string | null, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = parseInput(draftOrderInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  const id = draftId === null ? null : idSchema.safeParse(draftId);
  if (id && !id.success) return fail("Draft order not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    return saveDraftOrder(store.id, id ? id.data : null, parsed.data, session.user.id);
  });
}

export async function deleteDraftOrdersAction(handle: string, ids: string[]): Promise<ActionResult<number>> {
  const parsed = z.array(idSchema).min(1).max(250).safeParse(ids);
  if (!parsed.success) return fail("Select draft orders to delete");
  return orderAction(async () => {
    const { store } = await requireStore(handle, { orders: ["write"] });
    return deleteDraftOrders(store.id, parsed.data);
  });
}

export async function completeDraftOrderAction(handle: string, draftId: string, paymentPending: boolean): Promise<ActionResult<{ orderId: string; name: string }>> {
  const id = idSchema.safeParse(draftId);
  if (!id.success || typeof paymentPending !== "boolean") return fail("Draft order not found");
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const placed = await completeDraftOrder(store.id, id.data, { paymentPending }, session.user.id);
    return { orderId: placed.orderId, name: placed.name };
  });
}

export async function sendDraftInvoiceAction(handle: string, draftId: string, raw: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(draftId);
  if (!id.success) return fail("Draft order not found");
  const parsed = parseInput(draftInvoiceInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    await sendDraftInvoice(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function searchDraftProductsAction(handle: string, q: string): Promise<DraftPickerProduct[]> {
  const { store } = await requireStore(handle, { orders: ["write"] });
  return searchDraftProducts(store.id, querySchema.parse(q));
}

export async function searchDraftCustomersAction(handle: string, q: string): Promise<DraftCustomerSummary[]> {
  const { store } = await requireStore(handle, { orders: ["write"] });
  return searchDraftCustomers(store.id, querySchema.parse(q));
}
