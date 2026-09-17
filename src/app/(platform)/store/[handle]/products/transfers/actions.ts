"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import {
  cancelTransfer,
  completeTransfer,
  createTransfer,
  receiveTransferItems,
  reopenTransfer,
  searchTransferItems,
  shipTransfer,
  submitTransfer,
  transferAvailability,
  updateTransfer,
} from "@/server/modules/inventory/transfers";
import {
  cancelTransferInputSchema,
  completeTransferInputSchema,
  createTransferInputSchema,
  receiveTransferInputSchema,
  updateTransferInputSchema,
} from "@/lib/schemas/transfers";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";
import type { DraftPickerProduct } from "@/server/modules/draft-orders/types";
import type { TransferStatus } from "@/lib/commerce/transfers";

/*
 * Products › Transfers mutations. Every action validates its input with zod before the service is
 * called (guarded() only converts UserError and AuthError, so a ZodError would reach the browser as
 * a crash), re-checks store membership and `products: ["write"]`, and hands the service the store
 * id so a transfer, a location or a variant of another store is never found.
 *
 * The two reads the picker needs run on `products: ["read"]` and return bare values, not
 * ActionResult: ProductPicker's `search` prop takes and returns a plain array, as the draft-order
 * and order-editor search actions already do.
 */

const idSchema = z.string().trim().min(1).max(64);
const querySchema = z.string().max(100).catch("");

/** The first field message reads better in a toast than the generic "fix the highlighted fields". */
const firstError = (fieldErrors: Record<string, string[]>, fallback: string) => Object.values(fieldErrors)[0]?.[0] ?? fallback;

export async function createTransferAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = parseInput(createTransferInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    const created = await createTransfer(store.id, parsed.data, session.user.id);
    return { id: created.id, name: created.name };
  });
}

export async function updateTransferAction(handle: string, transferId: unknown, raw: unknown): Promise<ActionResult<void>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  const parsed = parseInput(updateTransferInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    await updateTransfer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function submitTransferAction(handle: string, transferId: unknown): Promise<ActionResult<{ status: TransferStatus }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return submitTransfer(store.id, id.data, session.user.id);
  });
}

export async function reopenTransferAction(handle: string, transferId: unknown): Promise<ActionResult<{ status: TransferStatus }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return reopenTransfer(store.id, id.data, session.user.id);
  });
}

export async function shipTransferAction(handle: string, transferId: unknown): Promise<ActionResult<{ status: TransferStatus; units: number }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return shipTransfer(store.id, id.data, session.user.id);
  });
}

export async function receiveTransferItemsAction(
  handle: string,
  transferId: unknown,
  raw: unknown,
): Promise<ActionResult<{ status: TransferStatus; received: number; rejected: number; completed: boolean }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  const parsed = parseInput(receiveTransferInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return receiveTransferItems(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function completeTransferAction(handle: string, transferId: unknown, raw: unknown): Promise<ActionResult<{ status: TransferStatus; lost: number }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  const parsed = parseInput(completeTransferInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return completeTransfer(store.id, id.data, parsed.data, session.user.id);
  });
}

export async function cancelTransferAction(handle: string, transferId: unknown, raw: unknown): Promise<ActionResult<{ status: TransferStatus; returned: number }>> {
  const id = idSchema.safeParse(transferId);
  if (!id.success) return fail("Transfer not found");
  const parsed = parseInput(cancelTransferInputSchema, raw);
  if (!parsed.ok) return fail(firstError(parsed.fieldErrors, parsed.error), parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return cancelTransfer(store.id, id.data, parsed.data, session.user.id);
  });
}

/**
 * The product picker's search, scoped to the origin location: "Available" here is what that one
 * location holds, never a store-wide number. A bare array, because that is the shape the picker's
 * `search` prop takes — wrapping it in guarded() would not typecheck.
 */
export async function searchTransferItemsAction(handle: string, locationId: string, q: string): Promise<DraftPickerProduct[]> {
  const { store } = await requireStore(handle, { products: ["read"] });
  const id = idSchema.safeParse(locationId);
  if (!id.success) return [];
  return searchTransferItems(store.id, id.data, querySchema.parse(q));
}

/** What the chosen origin holds of the variants already on the draft, after the origin changes. */
export async function transferAvailabilityAction(handle: string, locationId: string, variantIds: string[]): Promise<Record<string, number>> {
  const { store } = await requireStore(handle, { products: ["read"] });
  const id = idSchema.safeParse(locationId);
  const ids = z.array(idSchema).max(100).safeParse(variantIds);
  if (!id.success || !ids.success) return {};
  return transferAvailability(store.id, id.data, ids.data);
}
