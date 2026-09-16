"use server";

import * as z from "zod";
import { deleteRedirects, saveRedirect } from "@/server/modules/content";
import { redirectInputSchema } from "@/lib/schemas/content";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { contentAction, contentWriter } from "../_lib/content-action";

/** Online Store › Navigation › URL redirects. */

const idSchema = z.string().trim().min(1).max(64);
const idsSchema = z.array(idSchema).min(1, "Choose at least one redirect").max(200);

export async function saveRedirectAction(handle: string, redirectId: unknown, raw: unknown): Promise<ActionResult<{ id: string; path: string }>> {
  const id = redirectId === null || redirectId === undefined ? null : idSchema.safeParse(redirectId);
  if (id && !id.success) return fail("Redirect not found");
  const parsed = parseInput(redirectInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    const saved = await saveRedirect(store.id, id ? id.data : null, parsed.data, { id: session.user.id, name: session.user.name });
    return { id: saved.id, path: saved.path };
  });
}

export async function deleteRedirectsAction(handle: string, rawIds: unknown): Promise<ActionResult<{ count: number }>> {
  const ids = idsSchema.safeParse(rawIds);
  if (!ids.success) return fail(ids.error.issues[0]?.message ?? "Choose at least one redirect");
  return contentAction(async () => {
    const { store } = await contentWriter(handle);
    return deleteRedirects(store.id, ids.data);
  });
}
