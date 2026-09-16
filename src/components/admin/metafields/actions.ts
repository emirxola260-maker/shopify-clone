"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { setOwnerMetafields } from "@/server/modules/metafields/values";
import { searchReferences } from "@/server/modules/metafields/references";
import { MetafieldFieldError } from "@/server/modules/metafields/errors";
import { metafieldValuesSchema } from "@/lib/metafields/schemas";
import { OWNER_TYPES, ownerResource, type OwnerType } from "@/lib/metafields/owners";
import { REFERENCE_TARGETS, type ReferenceTarget } from "@/lib/metafields/types";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/*
 * Metafield values on a product, collection, customer or order. The owner's own resource decides
 * who may write them (products:write for a product, customers:write for a customer, …), checked
 * again here; the values themselves are validated by the service against their definitions.
 */

const ownerTypeSchema = z.enum(OWNER_TYPES);
const idSchema = z.string().trim().min(1).max(64);

async function ownerWriter(handle: string, ownerType: OwnerType) {
  const resource = ownerResource(ownerType);
  try {
    return await requireStore(handle, { [resource]: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

export async function saveMetafieldValuesAction(handle: string, ownerType: unknown, ownerId: unknown, raw: unknown): Promise<ActionResult<{ values: Record<string, string | null> }>> {
  const type = ownerTypeSchema.safeParse(ownerType);
  const id = idSchema.safeParse(ownerId);
  if (!type.success || !id.success) return fail("This item no longer exists");
  const parsed = parseInput(metafieldValuesSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);

  let fieldError: MetafieldFieldError | null = null;
  const result = await guarded(async () => {
    const { store } = await ownerWriter(handle, type.data);
    try {
      const saved = await setOwnerMetafields(store.id, type.data, id.data, parsed.data);
      return { values: saved.values };
    } catch (e) {
      if (e instanceof MetafieldFieldError) fieldError = e;
      throw e;
    }
  });
  const fe = fieldError as MetafieldFieldError | null;
  if (!result.ok && fe) return fail(fe.message, fe.fieldErrors);
  return result;
}

/** Search the store's products, collections, customers, pages, files or metaobject entries to link to. */
export async function searchReferencesAction(
  handle: string,
  ownerType: unknown,
  target: unknown,
  query: unknown,
  opts?: { metaobjectDefinitionId?: string | null; fileTypes?: string[] | null },
): Promise<ActionResult<{ id: string; label: string; detail: string | null; imageUrl: string | null }[]>> {
  const type = ownerTypeSchema.safeParse(ownerType);
  const which = z.enum(REFERENCE_TARGETS).safeParse(target);
  if (!type.success || !which.success) return fail("Nothing to search");
  const q = z.string().max(200).catch("").parse(query);
  return guarded(async () => {
    // reading a reference list is part of editing the owner
    const { store } = await ownerWriter(handle, type.data);
    return searchReferences(store.id, which.data as ReferenceTarget, q, {
      metaobjectDefinitionId: opts?.metaobjectDefinitionId ?? null,
      fileTypes: Array.isArray(opts?.fileTypes) ? opts.fileTypes.slice(0, 10).map(String) : null,
    });
  });
}
