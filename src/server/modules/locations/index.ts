import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { syncDefaultProfileLocations } from "@/server/modules/shipping";

export const locationInputSchema = z.object({
  name: z.string().trim().min(1, "Name can't be blank").max(100),
  address1: z.string().trim().max(255).nullish().transform((v) => v || null),
  address2: z.string().trim().max(255).nullish().transform((v) => v || null),
  city: z.string().trim().max(100).nullish().transform((v) => v || null),
  provinceCode: z.string().trim().max(10).nullish().transform((v) => v || null),
  countryCode: z.string().trim().length(2, "Use a 2-letter country code").toUpperCase(),
  zip: z.string().trim().max(20).nullish().transform((v) => v || null),
  phone: z.string().trim().max(30).nullish().transform((v) => v || null),
  fulfillsOnlineOrders: z.boolean().default(true),
  localPickupEnabled: z.boolean().default(false),
  localPickupInstructions: z.string().trim().max(500).nullish().transform((v) => v || null),
});
export type LocationInput = z.infer<typeof locationInputSchema>;

export async function saveLocation(storeId: string, locationId: string | null, raw: unknown) {
  const input = locationInputSchema.parse(raw);
  const clash = await db.location.findFirst({ where: { storeId, name: input.name, ...(locationId ? { id: { not: locationId } } : {}) } });
  if (clash) throw new UserError("A location with this name already exists");
  const location = await db.$transaction(async (tx) => {
    if (locationId) return tx.location.update({ where: { id: locationId, storeId }, data: input });
    const count = await tx.location.count({ where: { storeId } });
    const location = await tx.location.create({ data: { storeId, ...input, isDefault: count === 0, fulfillmentPriority: count } });
    // stock every existing inventory item at the new location with 0 available
    const items = await tx.inventoryItem.findMany({ where: { storeId }, select: { id: true } });
    if (items.length) await tx.inventoryLevel.createMany({ data: items.map((i) => ({ storeId, inventoryItemId: i.id, locationId: location.id })), skipDuplicates: true });
    return location;
  });
  if (!locationId) await syncDefaultProfileLocations(storeId);
  invalidate(tags.products(storeId));
  return location;
}

export async function setDefaultLocation(storeId: string, locationId: string) {
  await db.$transaction([
    db.location.updateMany({ where: { storeId }, data: { isDefault: false } }),
    db.location.update({ where: { id: locationId, storeId }, data: { isDefault: true, isActive: true, deactivatedAt: null } }),
  ]);
}

export async function setLocationActive(storeId: string, locationId: string, active: boolean) {
  const location = await db.location.findFirst({ where: { id: locationId, storeId } });
  if (!location) throw new UserError("Location not found");
  if (!active && location.isDefault) throw new UserError("Choose another default location before deactivating this one");
  if (!active) {
    const stock = await db.inventoryLevel.aggregate({ where: { locationId, storeId }, _sum: { available: true, committed: true } });
    if ((stock._sum.committed ?? 0) > 0) throw new UserError("This location has unfulfilled orders. Fulfill or move them first.");
  }
  await db.location.update({ where: { id: locationId }, data: { isActive: active, deactivatedAt: active ? null : new Date() } });
  invalidate(tags.products(storeId));
}

export async function getLocation(storeId: string, locationId: string) {
  return db.location.findFirst({ where: { id: locationId, storeId } });
}
