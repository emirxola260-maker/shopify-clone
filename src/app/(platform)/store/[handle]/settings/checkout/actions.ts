"use server";

import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { invalidate, tags } from "@/server/cache";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { checkoutSettingsFormSchema, LEGACY_CHECKOUT_SETTING_KEYS, type CheckoutSettings } from "./settings-schema";

/**
 * requireStore with settings write access. guarded() only turns errors named "AuthError" or
 * "UserError" into a failed result, and requireStore's AuthError is named "Error", so an ended
 * session or a removed permission would reach the client as a thrown server error. Re-throw it
 * as a UserError so the form can show the reason and keep the unsaved edits.
 */
async function requireSettingsWriter(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError) throw new UserError(e.code === "UNAUTHENTICATED" ? "Your session has ended. Log in again to save your changes." : e.message);
    throw e;
  }
}

/** Save Settings › Checkout: the checkoutSettings JSON plus the related Store columns. */
export async function saveCheckoutSettingsAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(checkoutSettingsFormSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireSettingsWriter(handle);
    const { abandonedCheckoutEmailEnabled, abandonedCheckoutDelayMinutes, customerAccounts, ...input } = parsed.data;

    const settings: CheckoutSettings = { ...input, marketingConsentPrechecked: input.marketingSignupEnabled && input.marketingConsentPrechecked };
    // keep keys other features may have stored in the same JSON, drop the superseded legacy flags
    const stored = store.checkoutSettings;
    const previous = stored !== null && typeof stored === "object" && !Array.isArray(stored) ? (stored as Prisma.JsonObject) : {};
    const kept = Object.fromEntries(Object.entries(previous).filter(([key]) => !(LEGACY_CHECKOUT_SETTING_KEYS as readonly string[]).includes(key)));
    const checkoutSettings: Prisma.InputJsonObject = { ...kept, ...settings };

    await db.$transaction([
      db.store.update({
        where: { id: store.id },
        data: { checkoutSettings, abandonedCheckoutEmailEnabled, abandonedCheckoutDelayMinutes, customerAccounts },
      }),
      db.event.create({
        data: {
          storeId: store.id,
          subjectType: "STORE",
          subjectId: store.id,
          action: "update",
          message: `${session.user.name} updated checkout settings`,
          userId: session.user.id,
          attributeToUser: true,
        },
      }),
    ]);
    invalidate(tags.store(store.id));
  });
}
