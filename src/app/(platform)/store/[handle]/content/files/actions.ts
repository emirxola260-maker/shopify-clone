"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteFiles, updateFileAlt } from "@/server/modules/files";
import { guarded, type ActionResult } from "@/lib/action";

export async function updateFileAltAction(handle: string, fileId: string, alt: string): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { content: ["write"] });
    await updateFileAlt(store.id, z.string().min(1).parse(fileId), z.string().max(512).parse(alt));
  });
}

export async function deleteFilesAction(handle: string, ids: string[]): Promise<ActionResult<number>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { content: ["write"] });
    return deleteFiles(store.id, z.array(z.string().min(1)).min(1).max(500).parse(ids));
  });
}
