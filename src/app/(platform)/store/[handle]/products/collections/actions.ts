"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { COLLECTION_EDITOR_WINDOW, deleteCollections, saveCollection } from "@/server/modules/collections";
import { collectionInputSchema } from "@/lib/schemas/collection";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

export async function saveCollectionAction(handle: string, collectionId: string | null, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const parsed = parseInput(collectionInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    // the form holds the first COLLECTION_EDITOR_WINDOW products only; the rest are kept, not removed
    return saveCollection(store.id, collectionId, parsed.data, session.user.id, { seenWindow: COLLECTION_EDITOR_WINDOW });
  });
}

export async function deleteCollectionsAction(handle: string, ids: string[]): Promise<ActionResult<number>> {
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return deleteCollections(store.id, z.array(z.string().min(1)).min(1).max(500).parse(ids), session.user.id);
  });
}
