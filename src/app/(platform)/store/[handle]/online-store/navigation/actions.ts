"use server";

import { requireStore } from "@/server/session";
import { deleteMenu, menuInputSchema, saveMenu } from "@/server/modules/menus";
import { db } from "@/server/db";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

export async function saveMenuAction(handle: string, menuId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(menuInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { content: ["write"] });
    const menu = await saveMenu(store.id, menuId, parsed.data);
    return { id: menu.id };
  });
}

export async function deleteMenuAction(handle: string, menuId: string): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { content: ["write"] });
    await deleteMenu(store.id, menuId);
  });
}

/** Link targets offered by the menu item picker. */
export async function linkTargetsAction(handle: string) {
  const { store } = await requireStore(handle, { content: ["read"] });
  const [collections, products] = await Promise.all([
    db.collection.findMany({ where: { storeId: store.id }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    db.product.findMany({ where: { storeId: store.id, status: { not: "ARCHIVED" } }, select: { id: true, title: true }, orderBy: { title: "asc" }, take: 500 }),
  ]);
  return { collections, products };
}
