"use server";

import { savePreferences } from "@/server/modules/online-store";
import { preferencesInputSchema } from "@/lib/schemas/online-store";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { contentAction, contentWriter } from "../_lib/content-action";

/** Online Store › Preferences. */
export async function savePreferencesAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(preferencesInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    await savePreferences(store.id, parsed.data, { id: session.user.id, name: session.user.name });
  });
}
