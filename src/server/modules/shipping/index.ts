import "server-only";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";

type Tx = Prisma.TransactionClient;

/**
 * Default delivery setup Shopify gives a new shop: one general profile shipping from
 * every active location, a domestic zone with a standard rate, and rest of world.
 */
export async function ensureDefaultDeliveryProfile(tx: Tx, storeId: string, opts: { countryCode: string | null; currency: string }) {
  const existing = await tx.deliveryProfile.findFirst({ where: { storeId, isDefault: true } });
  if (existing) return existing;
  const profile = await tx.deliveryProfile.create({ data: { storeId, name: "General profile", isDefault: true } });
  const group = await tx.deliveryLocationGroup.create({ data: { storeId, profileId: profile.id } });
  const locations = await tx.location.findMany({ where: { storeId, isActive: true } });
  if (locations.length) await tx.deliveryLocationGroupLocation.createMany({ data: locations.map((l) => ({ storeId, groupId: group.id, locationId: l.id, profileId: profile.id })) });
  if (opts.countryCode) {
    const domestic = await tx.deliveryZone.create({ data: { storeId, locationGroupId: group.id, name: "Domestic", position: 0 } });
    await tx.deliveryZoneCountry.create({ data: { storeId, zoneId: domestic.id, countryCode: opts.countryCode } });
    const standard = await tx.deliveryMethodDefinition.create({ data: { storeId, zoneId: domestic.id, name: "Standard", description: "3 to 5 business days", price: 500, position: 0 } });
    await tx.deliveryMethodDefinition.create({ data: { storeId, zoneId: domestic.id, name: "Free shipping", description: "Orders over 50", price: 0, position: 1 } }).then((free) =>
      tx.deliveryCondition.create({ data: { storeId, methodDefinitionId: free.id, field: "TOTAL_PRICE", operator: "GREATER_THAN_OR_EQUAL_TO", criteriaAmount: 5000 } }),
    );
    // the standard rate applies below the free-shipping threshold
    await tx.deliveryCondition.create({ data: { storeId, methodDefinitionId: standard.id, field: "TOTAL_PRICE", operator: "LESS_THAN_OR_EQUAL_TO", criteriaAmount: 4999 } });
  }
  const row = await tx.deliveryZone.create({ data: { storeId, locationGroupId: group.id, name: "Rest of world", position: 1 } });
  await tx.deliveryZoneCountry.create({ data: { storeId, zoneId: row.id, restOfWorld: true } });
  await tx.deliveryMethodDefinition.create({ data: { storeId, zoneId: row.id, name: "International", description: "7 to 20 business days", price: 2000, position: 0 } });
  return profile;
}

/** Keep every active location in the default profile's location group (new locations ship by default). */
export async function syncDefaultProfileLocations(storeId: string) {
  const profile = await db.deliveryProfile.findFirst({ where: { storeId, isDefault: true }, include: { locationGroups: { include: { locations: true } } } });
  if (!profile || !profile.locationGroups[0]) return;
  const group = profile.locationGroups[0];
  const assigned = new Set((await db.deliveryLocationGroupLocation.findMany({ where: { profileId: profile.id } })).map((l) => l.locationId));
  const locations = await db.location.findMany({ where: { storeId, isActive: true } });
  const missing = locations.filter((l) => !assigned.has(l.id));
  if (missing.length) await db.deliveryLocationGroupLocation.createMany({ data: missing.map((l) => ({ storeId, groupId: group.id, locationId: l.id, profileId: profile.id })), skipDuplicates: true });
}

export async function getShippingSettings(storeId: string) {
  const [profiles, locations] = await Promise.all([
    db.deliveryProfile.findMany({
      where: { storeId },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      include: {
        _count: { select: { variants: true } },
        locationGroups: {
          include: {
            locations: { include: { location: { select: { id: true, name: true, isActive: true } } } },
            zones: {
              orderBy: { position: "asc" },
              include: { countries: true, methodDefinitions: { orderBy: { position: "asc" }, include: { conditions: true } } },
            },
          },
        },
      },
    }),
    db.location.findMany({ where: { storeId }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
  ]);
  return { profiles, locations };
}

const countrySchema = z.object({
  countryCode: z.string().trim().length(2).toUpperCase().nullable(),
  restOfWorld: z.boolean().default(false),
  provinceCodes: z.array(z.string().trim().min(1).max(10).toUpperCase()).max(100).default([]),
});

export const zoneInputSchema = z.object({
  name: z.string().trim().min(1, "Zone name can't be blank").max(100),
  countries: z.array(countrySchema).min(1, "Add at least one country or region").max(250),
});

export async function saveZone(storeId: string, groupId: string, zoneId: string | null, raw: unknown) {
  const input = zoneInputSchema.parse(raw);
  const group = await db.deliveryLocationGroup.findFirst({ where: { id: groupId, storeId }, include: { zones: { include: { countries: true } } } });
  if (!group) throw new UserError("Shipping origin not found");
  // a country (or rest of world) may appear in only one zone of the same location group
  const others = group.zones.filter((z) => z.id !== zoneId).flatMap((z) => z.countries.map((c) => ({ zone: z.name, key: c.restOfWorld ? "ROW" : c.countryCode })));
  for (const c of input.countries) {
    const key = c.restOfWorld ? "ROW" : c.countryCode;
    const clash = others.find((o) => o.key === key);
    if (clash) throw new UserError(`${key === "ROW" ? "Rest of world" : key} is already in the "${clash.zone}" zone`);
  }
  return db.$transaction(async (tx) => {
    const zone = zoneId
      ? await tx.deliveryZone.update({ where: { id: zoneId, storeId }, data: { name: input.name } })
      : await tx.deliveryZone.create({ data: { storeId, locationGroupId: group.id, name: input.name, position: group.zones.length } });
    await tx.deliveryZoneCountry.deleteMany({ where: { zoneId: zone.id } });
    await tx.deliveryZoneCountry.createMany({
      data: input.countries.map((c) => ({ storeId, zoneId: zone.id, countryCode: c.restOfWorld ? null : c.countryCode, restOfWorld: c.restOfWorld, provinceCodes: c.provinceCodes })),
    });
    return zone;
  });
}

export async function deleteZone(storeId: string, zoneId: string) {
  await db.deliveryZone.deleteMany({ where: { id: zoneId, storeId } });
}

const conditionSchema = z.object({
  field: z.enum(["TOTAL_PRICE", "TOTAL_WEIGHT"]),
  operator: z.enum(["GREATER_THAN_OR_EQUAL_TO", "LESS_THAN_OR_EQUAL_TO"]),
  value: z.number().int().min(0),
});

export const rateInputSchema = z.object({
  name: z.string().trim().min(1, "Rate name can't be blank").max(100),
  description: z.string().trim().max(200).nullish().transform((v) => v || null),
  price: z.number().int().min(0),
  active: z.boolean().default(true),
  conditions: z.array(conditionSchema).max(4).default([]),
});

export async function saveRate(storeId: string, zoneId: string, rateId: string | null, raw: unknown) {
  const input = rateInputSchema.parse(raw);
  const zone = await db.deliveryZone.findFirst({ where: { id: zoneId, storeId }, include: { _count: { select: { methodDefinitions: true } } } });
  if (!zone) throw new UserError("Zone not found");
  return db.$transaction(async (tx) => {
    const data = { name: input.name, description: input.description, price: input.price, active: input.active };
    const rate = rateId
      ? await tx.deliveryMethodDefinition.update({ where: { id: rateId, storeId }, data })
      : await tx.deliveryMethodDefinition.create({ data: { storeId, zoneId, position: zone._count.methodDefinitions, ...data } });
    await tx.deliveryCondition.deleteMany({ where: { methodDefinitionId: rate.id } });
    if (input.conditions.length) {
      await tx.deliveryCondition.createMany({
        data: input.conditions.map((c) => ({
          storeId,
          methodDefinitionId: rate.id,
          field: c.field,
          operator: c.operator,
          criteriaAmount: c.field === "TOTAL_PRICE" ? c.value : null,
          criteriaWeightGrams: c.field === "TOTAL_WEIGHT" ? c.value : null,
        })),
      });
    }
    return rate;
  });
}

export async function deleteRate(storeId: string, rateId: string) {
  await db.deliveryMethodDefinition.deleteMany({ where: { id: rateId, storeId } });
}

/** Custom shipping profile (e.g. oversized items) shipping from the given locations. */
export async function createProfile(storeId: string, name: string, locationIds: string[]) {
  const clean = name.trim();
  if (!clean) throw new UserError("Profile name can't be blank");
  return db.$transaction(async (tx) => {
    const profile = await tx.deliveryProfile.create({ data: { storeId, name: clean } });
    const group = await tx.deliveryLocationGroup.create({ data: { storeId, profileId: profile.id } });
    const valid = await tx.location.findMany({ where: { storeId, id: { in: locationIds } }, select: { id: true } });
    if (valid.length) await tx.deliveryLocationGroupLocation.createMany({ data: valid.map((l) => ({ storeId, groupId: group.id, locationId: l.id, profileId: profile.id })) });
    return profile;
  });
}

export async function deleteProfile(storeId: string, profileId: string) {
  const profile = await db.deliveryProfile.findFirst({ where: { id: profileId, storeId } });
  if (!profile) return;
  if (profile.isDefault) throw new UserError("The general profile can't be deleted");
  // variants fall back to the general profile (deliveryProfileId = null)
  await db.deliveryProfile.delete({ where: { id: profileId } });
}

export async function setProfileVariants(storeId: string, profileId: string, variantIds: string[]) {
  const profile = await db.deliveryProfile.findFirst({ where: { id: profileId, storeId } });
  if (!profile) throw new UserError("Profile not found");
  await db.$transaction([
    db.productVariant.updateMany({ where: { storeId, deliveryProfileId: profileId, id: { notIn: variantIds } }, data: { deliveryProfileId: null } }),
    db.productVariant.updateMany({ where: { storeId, id: { in: variantIds } }, data: { deliveryProfileId: profile.isDefault ? null : profileId } }),
  ]);
}
