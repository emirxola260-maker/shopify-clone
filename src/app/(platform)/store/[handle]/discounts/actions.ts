"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteDiscounts, saveDiscount, setDiscountsActive } from "@/server/modules/discounts";
import { discountInputSchema } from "@/lib/schemas/discount";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { discountExists, discountsToToggle, searchCollectionsLite, searchCustomersLite, startScheduledDiscountsNow } from "./queries";

const idsSchema = z.array(z.string().min(1)).min(1, "Select at least one discount").max(500);
const toggleSchema = z.object({ ids: idsSchema, active: z.boolean() });
const query = z.string().catch("").transform((s) => s.slice(0, 100));
const GONE = "This discount no longer exists. It may have been deleted.";

export async function saveDiscountAction(handle: string, discountId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(discountInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  const id = parseInput(z.string().min(1).nullable(), discountId);
  if (!id.ok) return fail(GONE);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { discounts: ["write"] });
    // updating a discount deleted in another tab would otherwise fail as a server error
    if (id.data && !(await discountExists(store.id, id.data))) throw new UserError(GONE);
    const saved = await saveDiscount(store.id, id.data, parsed.data, session.user.id);
    return { id: saved.id };
  });
}

export async function setDiscountsActiveAction(handle: string, discountIds: string[], active: boolean): Promise<ActionResult<void>> {
  const parsed = parseInput(toggleSchema, { ids: discountIds, active });
  if (!parsed.ok) return fail(parsed.fieldErrors.ids?.[0] ?? parsed.error);
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    const targets = await discountsToToggle(store.id, parsed.data.ids, parsed.data.active);
    if (targets.length === 0) return;
    if (!parsed.data.active) await startScheduledDiscountsNow(store.id, targets);
    await setDiscountsActive(store.id, targets, parsed.data.active);
  });
}

export async function deleteDiscountsAction(handle: string, discountIds: string[]): Promise<ActionResult<void>> {
  const parsed = parseInput(idsSchema, discountIds);
  if (!parsed.ok) return fail(parsed.fieldErrors._?.[0] ?? parsed.error);
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    await deleteDiscounts(store.id, parsed.data);
  });
}

type PickerRow = { id: string; title: string; subtitle: string | null; imageUrl: string | null };

/** Collections for the "Applies to" / "Customer buys" pickers. */
export async function searchCollectionsAction(handle: string, q: string): Promise<ActionResult<PickerRow[]>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    return searchCollectionsLite(store.id, query.parse(q));
  });
}

/** Customers for the "Specific customers" eligibility picker. */
export async function searchCustomersAction(handle: string, q: string): Promise<ActionResult<PickerRow[]>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { discounts: ["write"] });
    return searchCustomersLite(store.id, query.parse(q));
  });
}
