"use server";

import * as z from "zod";
import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { invalidate, tags } from "@/server/cache";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { CUSTOMER_ACCOUNTS_OPTIONS } from "@/lib/schemas/checkout-settings";

const schema = z.object({ customerAccounts: z.enum(["DISABLED", "OPTIONAL", "REQUIRED"]) });

/** Save Settings › Customer accounts (the same Store column the checkout settings show). */
export async function saveCustomerAccountsAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(schema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    let ctx;
    try {
      ctx = await requireStore(handle, { settings: ["write"] });
    } catch (e) {
      if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
      throw e;
    }
    const { store, session } = ctx;
    if (store.customerAccounts === parsed.data.customerAccounts) return;
    const label = CUSTOMER_ACCOUNTS_OPTIONS.find((o) => o.value === parsed.data.customerAccounts)!.label.toLowerCase();
    await db.$transaction([
      db.store.update({ where: { id: store.id }, data: { customerAccounts: parsed.data.customerAccounts } }),
      db.event.create({
        data: { storeId: store.id, subjectType: "STORE", subjectId: store.id, action: "update", message: `${session.user.name} changed customer accounts to "${label}"`, userId: session.user.id, attributeToUser: true },
      }),
    ]);
    invalidate(tags.store(store.id));
  });
}
