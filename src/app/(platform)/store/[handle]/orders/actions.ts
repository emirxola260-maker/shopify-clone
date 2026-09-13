"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { setOrdersArchived } from "@/server/modules/orders/operations";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

const bulkArchiveSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1, "Select at least one order").max(250, "Select up to 250 orders at a time"),
  archived: z.boolean(),
});

/** Bulk archive / unarchive from the orders index. Returns how many orders were targeted. */
export async function setOrdersArchivedAction(handle: string, ids: string[], archived: boolean): Promise<ActionResult<number>> {
  const parsed = parseInput(bulkArchiveSchema, { ids, archived });
  if (!parsed.ok) return fail(parsed.fieldErrors.ids?.[0] ?? parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { orders: ["write"] });
    const unique = [...new Set(parsed.data.ids)];
    await setOrdersArchived(store.id, unique, parsed.data.archived);
    return unique.length;
  });
}
