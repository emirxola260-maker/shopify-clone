"use server";

import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { invalidate, tags } from "@/server/cache";
import { sanitizeRichText } from "@/server/sanitize";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { POLICY_INFO, policiesFormSchema } from "./policy-types";

async function requireSettingsWriter(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

/** Save Settings › Policies. Bodies are sanitized; an empty body unpublishes that policy from the store. */
export async function savePoliciesAction(handle: string, raw: unknown): Promise<ActionResult<{ bodies: Record<string, string> }>> {
  const parsed = parseInput(policiesFormSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireSettingsWriter(handle);
    const existing = await db.shopPolicy.findMany({ where: { storeId: store.id } });
    const bodies: Record<string, string> = {};
    const changed: string[] = [];
    await db.$transaction(async (tx) => {
      for (const p of parsed.data.policies) {
        const body = p.body.trim() ? sanitizeRichText(p.body) : "";
        bodies[p.type] = body;
        const before = existing.find((e) => e.type === p.type);
        if (before && before.body === body && before.title === p.title) continue;
        if (!before && !body) continue;
        await tx.shopPolicy.upsert({
          where: { storeId_type: { storeId: store.id, type: p.type } },
          create: { storeId: store.id, type: p.type, title: p.title, body },
          update: { title: p.title, body },
        });
        changed.push(POLICY_INFO[p.type].title.toLowerCase());
      }
      if (changed.length) {
        await tx.event.create({
          data: { storeId: store.id, subjectType: "STORE", subjectId: store.id, action: "update", message: `${session.user.name} updated the ${changed.join(", ")}`, userId: session.user.id, attributeToUser: true },
        });
      }
    });
    invalidate(tags.policies(store.id));
    return { bodies };
  });
}
