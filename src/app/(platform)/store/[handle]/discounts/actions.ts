"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteDiscounts, saveDiscount, setDiscountsActive } from "@/server/modules/discounts";
import { discountInputSchema } from "@/lib/schemas/discount";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";
import { searchCollectionsLite, searchCustomersLite, startScheduledDiscountsNow } from "./queries";

const ids = z.array(z.string().min(1)).min(1).max(500);
const query = z.string().catch("").transform((s) => s.slice(0, 100));

export async function saveDiscountAction(handle: string, discountId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(discountInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { discounts: ["write"] });
    const saved = await saveDiscount(store.id, discountId ? z.string().min(1).parse(discountId) : null, parsed.data, session.user.id);
    return { id: saved.id };
  });
}

export async function setDiscountsActiveAction(handle: string, discountIds: string[], active: boolean): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    const list = ids.parse(discountIds);
    const activate = z.boolean().parse(active);
    if (!activate) await startScheduledDiscountsNow(store.id, list);
    await setDiscountsActive(store.id, list, activate);
  });
}

export async function deleteDiscountsAction(handle: string, discountIds: string[]): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    await deleteDiscounts(store.id, ids.parse(discountIds));
  });
}

/** Collections for the "Applies to" / "Customer buys" pickers. */
export async function searchCollectionsAction(handle: string, q: string) {
  const { store } = await requireStore(handle, { discounts: ["write"] });
  return searchCollectionsLite(store.id, query.parse(q));
}

/** Customers for the "Specific customers" eligibility picker. */
export async function searchCustomersAction(handle: string, q: string) {
  const { store } = await requireStore(handle, { discounts: ["write"] });
  return searchCustomersLite(store.id, query.parse(q));
}
