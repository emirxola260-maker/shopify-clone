"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { addTagsToCustomers, createCustomer, createSegment, deleteSegment, removeTagsFromCustomers, updateSegment } from "@/server/modules/customers";
import { customerCreateSchema, segmentInputSchema, tagSchema } from "@/lib/customers/schemas";
import { CUSTOMERS_BULK_MAX } from "@/lib/customers/list";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { customerAction } from "./_lib/customer-action";

/*
 * Customers index, new customer page and segment mutations. Every action validates its input with
 * zod, re-checks store membership and customers:write on the server, and calls the customers
 * service with the store and the acting staff member.
 */

const idSchema = z.string().trim().min(1).max(64);
const bulkTagsSchema = z.object({
  ids: z.array(idSchema).min(1, "Select at least one customer").max(CUSTOMERS_BULK_MAX, `Select up to ${CUSTOMERS_BULK_MAX} customers at a time`),
  tags: z.array(tagSchema).min(1, "Enter at least one tag").max(50, "Add up to 50 tags at a time"),
});

const firstError = (fieldErrors: Record<string, string[]>, fallback: string) => Object.values(fieldErrors)[0]?.[0] ?? fallback;

export async function createCustomerAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(customerCreateSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return createCustomer(store.id, parsed.data, session.user.id);
  });
}

export async function addTagsAction(handle: string, ids: unknown, tags: unknown): Promise<ActionResult<number>> {
  const parsed = parseInput(bulkTagsSchema, { ids, tags });
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return addTagsToCustomers(store.id, parsed.data.ids, parsed.data.tags, session.user.id);
  });
}

export async function removeTagsAction(handle: string, ids: unknown, tags: unknown): Promise<ActionResult<number>> {
  const parsed = parseInput(bulkTagsSchema, { ids, tags });
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return removeTagsFromCustomers(store.id, parsed.data.ids, parsed.data.tags, session.user.id);
  });
}

export async function createSegmentAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(segmentInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store } = await requireStore(handle, { customers: ["write"] });
    return createSegment(store, parsed.data);
  });
}

export async function updateSegmentAction(handle: string, segmentId: unknown, raw: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(segmentId);
  if (!id.success) return fail("Segment not found");
  const parsed = parseInput(segmentInputSchema.partial(), raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store } = await requireStore(handle, { customers: ["write"] });
    await updateSegment(store, id.data, parsed.data);
  });
}

export async function deleteSegmentAction(handle: string, segmentId: unknown): Promise<ActionResult<{ name: string }>> {
  const id = idSchema.safeParse(segmentId);
  if (!id.success) return fail("Segment not found");
  return customerAction(async () => {
    const { store } = await requireStore(handle, { customers: ["write"] });
    return deleteSegment(store.id, id.data);
  });
}
