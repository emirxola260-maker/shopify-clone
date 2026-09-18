"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import {
  addCustomerAddress,
  addCustomerComment,
  deleteCustomer,
  deleteCustomerAddress,
  redactCustomer,
  setDefaultCustomerAddress,
  updateCustomer,
  updateCustomerAddress,
  updateMarketingConsent,
} from "@/server/modules/customers";
import { COMMENT_MAX, customerUpdateSchema, marketingConsentSchema } from "@/lib/customers/schemas";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { customerAction } from "../_lib/customer-action";

/*
 * Customer page mutations. Every action validates its input with zod, re-checks store membership
 * and customers:write on the server (never trusting the client), and calls the customers service
 * with the store id and the acting staff member.
 */

const idSchema = z.string().trim().min(1).max(64);
const contactSchema = customerUpdateSchema.pick({ firstName: true, lastName: true, email: true, phone: true }).required();
const noteSchema = customerUpdateSchema.pick({ note: true }).required();
const tagsSchema = customerUpdateSchema.pick({ tags: true }).required();
const taxSchema = z.object({ taxExempt: z.boolean() });
const commentSchema = z.object({ message: z.string().trim().min(1, "Write a comment first").max(COMMENT_MAX, `Comments can be at most ${COMMENT_MAX} characters`) });

const firstError = (fieldErrors: Record<string, string[]>, fallback: string) => Object.values(fieldErrors)[0]?.[0] ?? fallback;
const notFound = <T,>(): ActionResult<T> => fail("Customer not found");

export async function updateContactAction(handle: string, customerId: string, raw: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(contactSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return updateCustomer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function updateNoteAction(handle: string, customerId: string, note: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(noteSchema, { note });
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return updateCustomer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function updateTagsAction(handle: string, customerId: string, tags: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(tagsSchema, { tags });
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return updateCustomer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function setTaxExemptAction(handle: string, customerId: string, taxExempt: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(taxSchema, { taxExempt });
  if (!parsed.ok) return fail("Choose whether to collect tax");
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return updateCustomer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function updateConsentAction(handle: string, customerId: string, raw: unknown): Promise<ActionResult<{ changed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(marketingConsentSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return updateMarketingConsent(store.id, id.data, parsed.data, session.user.id);
  });
}

/** Add (addressId null) or edit an address. The address itself is validated by the service (addressInputSchema). */
export async function saveAddressAction(handle: string, customerId: string, addressId: string | null, raw: unknown, setDefault: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const address = addressId === null ? null : idSchema.safeParse(addressId);
  if (address && !address.success) return fail("Address not found");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("Enter an address");
  const makeDefault = setDefault === true;
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    if (address?.success) await updateCustomerAddress(store.id, id.data, address.data, raw, makeDefault, session.user.id);
    else await addCustomerAddress(store.id, id.data, raw, makeDefault, session.user.id);
  });
}

export async function deleteAddressAction(handle: string, customerId: string, addressId: string): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(customerId);
  const address = idSchema.safeParse(addressId);
  if (!id.success) return notFound();
  if (!address.success) return fail("Address not found");
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    await deleteCustomerAddress(store.id, id.data, address.data, session.user.id);
  });
}

export async function setDefaultAddressAction(handle: string, customerId: string, addressId: string): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(customerId);
  const address = idSchema.safeParse(addressId);
  if (!id.success) return notFound();
  if (!address.success) return fail("Address not found");
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    await setDefaultCustomerAddress(store.id, id.data, address.data, session.user.id);
  });
}

export async function deleteCustomerAction(handle: string, customerId: string): Promise<ActionResult<{ name: string }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  return customerAction(async () => {
    const { store } = await requireStore(handle, { customers: ["write"] });
    return deleteCustomer(store.id, id.data);
  });
}

/**
 * Honour a deletion request. Separate from deleteCustomerAction because it is the path for the
 * customer that one refuses — anyone who has ordered — and because it is not a delete: the row
 * stays, emptied, so the orders that point at it still read.
 */
export async function redactCustomerAction(handle: string, customerId: string): Promise<ActionResult<{ name: string; reviews: number }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    return redactCustomer(store.id, id.data, session.user.id);
  });
}

export async function addCommentAction(handle: string, customerId: string, message: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return notFound();
  const parsed = parseInput(commentSchema, { message });
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    await addCustomerComment(store.id, id.data, parsed.data.message, session.user.id);
  });
}
