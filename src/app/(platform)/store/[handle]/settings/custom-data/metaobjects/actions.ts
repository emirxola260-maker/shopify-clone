"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { createMetaobjectDefinition, deleteMetaobject, deleteMetaobjectDefinition, saveMetaobject, updateMetaobjectDefinition } from "@/server/modules/metaobjects";
import { MetafieldFieldError } from "@/server/modules/metafields/errors";
import { metaobjectDefinitionInputSchema, metaobjectEntryInputSchema } from "@/lib/metafields/schemas";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/*
 * Metaobjects: definitions are store settings (settings:write), entries are content
 * (content:write). Every action re-checks its permission on the server and works on the store
 * found from the handle.
 */

const idSchema = z.string().trim().min(1).max(64);

async function requirePermission(handle: string, permission: Parameters<typeof requireStore>[1]) {
  try {
    return await requireStore(handle, permission);
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

async function metaobjectAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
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

export async function saveMetaobjectDefinitionAction(handle: string, definitionId: unknown, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const id = definitionId === null || definitionId === undefined ? null : idSchema.safeParse(definitionId);
  if (id && !id.success) return fail("Definition not found");
  const parsed = parseInput(metaobjectDefinitionInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return metaobjectAction(async () => {
    const { store, session } = await requirePermission(handle, { settings: ["write"] });
    const actor = { id: session.user.id, name: session.user.name };
    return id ? updateMetaobjectDefinition(store.id, id.data, parsed.data, actor) : createMetaobjectDefinition(store.id, parsed.data, actor);
  });
}

export async function deleteMetaobjectDefinitionAction(handle: string, definitionId: unknown): Promise<ActionResult<{ name: string; entries: number }>> {
  const id = idSchema.safeParse(definitionId);
  if (!id.success) return fail("Definition not found");
  return metaobjectAction(async () => {
    const { store } = await requirePermission(handle, { settings: ["write"] });
    return deleteMetaobjectDefinition(store.id, id.data);
  });
}

export async function saveMetaobjectAction(handle: string, definitionId: unknown, entryId: unknown, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const definition = idSchema.safeParse(definitionId);
  if (!definition.success) return fail("Definition not found");
  const entry = entryId === null || entryId === undefined ? null : idSchema.safeParse(entryId);
  if (entry && !entry.success) return fail("Entry not found");
  const parsed = parseInput(metaobjectEntryInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return metaobjectAction(async () => {
    const { store, session } = await requirePermission(handle, { content: ["write"] });
    return saveMetaobject(store.id, definition.data, entry ? entry.data : null, parsed.data, { id: session.user.id, name: session.user.name });
  });
}

export async function deleteMetaobjectAction(handle: string, entryId: unknown): Promise<ActionResult<{ displayName: string }>> {
  const id = idSchema.safeParse(entryId);
  if (!id.success) return fail("Entry not found");
  return metaobjectAction(async () => {
    const { store } = await requirePermission(handle, { content: ["write"] });
    return deleteMetaobject(store.id, id.data);
  });
}
