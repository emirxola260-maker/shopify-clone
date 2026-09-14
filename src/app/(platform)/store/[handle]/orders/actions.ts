"use server";

import * as z from "zod";
import { db } from "@/server/db";
import { requireStore } from "@/server/session";
import { setOrdersArchived } from "@/server/modules/orders/operations";
import { fail, parseInput, UserError, type ActionResult } from "@/lib/action";
import { orderAction } from "./_lib/order-action";

const bulkArchiveSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1, "Select at least one order").max(250, "Select up to 250 orders at a time"),
  archived: z.boolean(),
});

/**
 * Archive / unarchive orders (bulk from the orders index, single from the order page). Only
 * orders of this store are touched; returns how many of the selected orders were found (and
 * updated), and fails when none of them exist.
 */
export async function setOrdersArchivedAction(handle: string, ids: string[], archived: boolean): Promise<ActionResult<number>> {
  const parsed = parseInput(bulkArchiveSchema, { ids, archived });
  if (!parsed.ok) return fail(parsed.fieldErrors.ids?.[0] ?? parsed.error, parsed.fieldErrors);
  return orderAction(async () => {
    const { store, session } = await requireStore(handle, { orders: ["write"] });
    const unique = [...new Set(parsed.data.ids)];
    const found = await db.order.findMany({ where: { storeId: store.id, id: { in: unique } }, select: { id: true } });
    if (found.length === 0) throw new UserError(unique.length === 1 ? "Order not found" : "The selected orders no longer exist");
    await setOrdersArchived(
      store.id,
      found.map((o) => o.id),
      parsed.data.archived,
      session.user.id,
    );
    return found.length;
  });
}
