"use server";

import * as z from "zod";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/session";
import { createStore } from "@/server/modules/stores";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

const schema = z.object({
  name: z.string().trim().min(2, "Store name is too short").max(80),
  handle: z.string().trim().max(63).optional(),
  currencyCode: z.string().trim().length(3, "Use a 3-letter currency code").toUpperCase(),
  countryCode: z.string().trim().length(2, "Use a 2-letter country code").toUpperCase(),
  ianaTimezone: z.string().trim().min(1).max(64).optional(),
});

export async function createStoreAction(_prev: ActionResult<{ handle: string }> | null, formData: FormData): Promise<ActionResult<{ handle: string }>> {
  const parsed = parseInput(schema, Object.fromEntries(formData));
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);

  let session;
  try {
    session = await requireUser();
  } catch {
    redirect("/login?next=/stores/new");
  }

  const result = await guarded(() => createStore(parsed.data, { id: session.user.id, email: session.user.email, name: session.user.name }));
  if (!result.ok) return result;
  redirect(`/store/${result.data.handle}`);
}
