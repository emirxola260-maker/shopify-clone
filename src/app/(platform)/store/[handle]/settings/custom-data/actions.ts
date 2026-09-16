"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { createDefinition, deleteDefinition, setDefinitionPinned, updateDefinition } from "@/server/modules/metafields/definitions";
import { MetafieldFieldError } from "@/server/modules/metafields/errors";
import { definitionInputSchema } from "@/lib/metafields/schemas";
import { ownerBySlug } from "@/lib/metafields/owners";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/*
 * Settings › Custom data mutations. Definitions are store-wide settings: every action re-checks
 * membership and settings:write on the server, zod-parses its input, and works on the store found
 * from the handle, so a definition id from another store is never touched.
 */

async function writer(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

/** guarded(), plus the per-field errors of a refused definition. */
async function definitionAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  let fieldError: MetafieldFieldError | null = null;
  const result = await guarded(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof MetafieldFieldError) fieldError = e;
      throw e;
    }
  });
  const fe = fieldError as MetafieldFieldError | null;
  if (!result.ok && fe) return fail(fe.message, fe.fieldErrors);
  return result;
}

const idSchema = z.string().trim().min(1).max(64);

export async function createDefinitionAction(handle: string, ownerSlug: unknown, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const owner = ownerBySlug(z.string().max(64).catch("").parse(ownerSlug));
  if (!owner) return fail("Unknown resource");
  const parsed = parseInput(definitionInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return definitionAction(async () => {
    const { store, session } = await writer(handle);
    return createDefinition(store.id, owner.type, parsed.data, { id: session.user.id, name: session.user.name });
  });
}

export async function updateDefinitionAction(handle: string, id: unknown, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const definitionId = idSchema.safeParse(id);
  if (!definitionId.success) return fail("Definition not found");
  const parsed = parseInput(definitionInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return definitionAction(async () => {
    const { store, session } = await writer(handle);
    return updateDefinition(store.id, definitionId.data, parsed.data, { id: session.user.id, name: session.user.name });
  });
}

export async function deleteDefinitionAction(handle: string, id: unknown): Promise<ActionResult<{ deletedValues: number; name: string }>> {
  const definitionId = idSchema.safeParse(id);
  if (!definitionId.success) return fail("Definition not found");
  return definitionAction(async () => {
    const { store, session } = await writer(handle);
    return deleteDefinition(store.id, definitionId.data, { id: session.user.id, name: session.user.name });
  });
}

export async function setDefinitionPinnedAction(handle: string, id: unknown, pinned: unknown): Promise<ActionResult<{ pinned: boolean }>> {
  const definitionId = idSchema.safeParse(id);
  if (!definitionId.success) return fail("Definition not found");
  const flag = z.boolean().safeParse(pinned);
  if (!flag.success) return fail("Choose whether to pin this definition");
  return definitionAction(async () => {
    const { store } = await writer(handle);
    await setDefinitionPinned(store.id, definitionId.data, flag.data);
    return { pinned: flag.data };
  });
}
