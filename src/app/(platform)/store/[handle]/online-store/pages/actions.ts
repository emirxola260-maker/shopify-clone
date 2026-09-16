"use server";

import * as z from "zod";
import { deletePage, savePage } from "@/server/modules/content";
import { pageInputSchema } from "@/lib/schemas/content";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { contentAction, contentWriter } from "../_lib/content-action";

/** Online Store › Pages. Every action re-checks content:write and works on the handle's store. */

const idSchema = z.string().trim().min(1).max(64);

export async function savePageAction(handle: string, pageId: unknown, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const id = pageId === null || pageId === undefined ? null : idSchema.safeParse(pageId);
  if (id && !id.success) return fail("Page not found");
  const parsed = parseInput(pageInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    const page = await savePage(store.id, id ? id.data : null, parsed.data, { id: session.user.id, name: session.user.name });
    return { id: page.id, handle: page.handle };
  });
}

export async function deletePageAction(handle: string, pageId: unknown): Promise<ActionResult<{ title: string }>> {
  const id = idSchema.safeParse(pageId);
  if (!id.success) return fail("Page not found");
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    return deletePage(store.id, id.data, { id: session.user.id, name: session.user.name });
  });
}
