"use server";

import * as z from "zod";
import { db } from "@/server/db";
import { requireStore } from "@/server/session";
import { setAvailable } from "@/server/modules/inventory";
import { invalidate, tags } from "@/server/cache";
import { guarded, type ActionResult } from "@/lib/action";

const input = z.object({ inventoryItemId: z.string().min(1), locationId: z.string().min(1), available: z.number().int().min(-1_000_000).max(1_000_000_000) });

export async function setAvailableAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    const { inventoryItemId, locationId, available } = input.parse(raw);
    const [item, location] = await Promise.all([
      db.inventoryItem.findFirst({ where: { id: inventoryItemId, storeId: store.id }, select: { id: true, variant: { select: { productId: true } } } }),
      db.location.findFirst({ where: { id: locationId, storeId: store.id }, select: { id: true } }),
    ]);
    if (!item || !location) throw Object.assign(new Error("Inventory item not found"), { name: "UserError" });
    await db.$transaction((tx) => setAvailable(tx, { storeId: store.id, inventoryItemId, locationId, available, reason: "CORRECTION", userId: session.user.id }));
    invalidate(tags.products(store.id), ...(item.variant ? [tags.product(item.variant.productId)] : []));
  });
}
