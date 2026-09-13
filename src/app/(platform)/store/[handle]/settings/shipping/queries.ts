import "server-only";
import { db } from "@/server/db";
import { ensureDefaultDeliveryProfile, getShippingSettings } from "@/server/modules/shipping";
import { countryName, type GroupView, type LocationView, type ProfileProduct, type RateCondition } from "./format";

/**
 * Shipping settings reads/writes the shipping service doesn't cover yet. Every query is
 * scoped by storeId; callers re-check permissions (requireStore) before using these.
 */

type Settings = Awaited<ReturnType<typeof getShippingSettings>>;
type Profile = Settings["profiles"][number];
type Location = Settings["locations"][number];

export function locationAddress(l: Pick<Location, "address1" | "city" | "provinceCode" | "zip" | "countryCode">) {
  return [l.address1, l.city, [l.provinceCode, l.zip].filter(Boolean).join(" "), l.countryCode && countryName(l.countryCode)].filter(Boolean).join(", ");
}

/** Plain, client-safe shape of a profile's location groups, zones and rates. */
export function toGroupViews(profile: Profile, locations: Location[]): GroupView[] {
  const byId = new Map(locations.map((l) => [l.id, l]));
  return profile.locationGroups.map((g) => ({
    id: g.id,
    locations: g.locations.map((gl): LocationView => {
      const full = byId.get(gl.location.id);
      return { id: gl.location.id, name: gl.location.name, isActive: gl.location.isActive, address: full ? locationAddress(full) : "" };
    }),
    zones: g.zones.map((z) => ({
      id: z.id,
      name: z.name,
      countries: z.countries
        .map((c) => ({ countryCode: c.countryCode, restOfWorld: c.restOfWorld, provinceCodes: c.provinceCodes }))
        .sort((a, b) => Number(a.restOfWorld) - Number(b.restOfWorld) || (a.countryCode ?? "").localeCompare(b.countryCode ?? "")),
      rates: z.methodDefinitions.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        price: m.price,
        active: m.active,
        conditions: m.conditions.map(
          (c): RateCondition => ({ field: c.field, operator: c.operator, value: (c.field === "TOTAL_PRICE" ? c.criteriaAmount : c.criteriaWeightGrams) ?? 0 }),
        ),
      })),
    })),
  }));
}

/** Distinct products per custom profile (a product counts once however many of its variants are assigned). */
export async function productCountsByProfile(storeId: string) {
  const rows = await db.productVariant.groupBy({ by: ["deliveryProfileId", "productId"], where: { storeId, deliveryProfileId: { not: null } } });
  const counts = new Map<string, number>();
  for (const r of rows) if (r.deliveryProfileId) counts.set(r.deliveryProfileId, (counts.get(r.deliveryProfileId) ?? 0) + 1);
  return counts;
}

const productSelect = {
  id: true,
  title: true,
  featuredMedia: { select: { mediaFile: { select: { url: true } } } },
  variants: { select: { id: true, deliveryProfileId: true, deliveryProfile: { select: { name: true } } }, orderBy: { position: "asc" as const } },
};

/** Products with at least one variant in the given custom profile. */
export async function listProfileProducts(storeId: string, profileId: string): Promise<ProfileProduct[]> {
  const rows = await db.product.findMany({
    where: { storeId, variants: { some: { deliveryProfileId: profileId } } },
    orderBy: { title: "asc" },
    take: 250,
    select: productSelect,
  });
  return rows.map((p) => ({
    id: p.id,
    title: p.title,
    imageUrl: p.featuredMedia?.mediaFile.url ?? null,
    variantIds: p.variants.map((v) => v.id),
    assigned: p.variants.filter((v) => v.deliveryProfileId === profileId).length,
    total: p.variants.length,
    profileName: null,
  }));
}

/** Product search for the "Add products" picker; shows which custom profile a product is currently in. */
export async function searchProfileProducts(storeId: string, q: string): Promise<ProfileProduct[]> {
  const term = q.trim().slice(0, 100);
  const rows = await db.product.findMany({
    where: { storeId, ...(term ? { title: { contains: term, mode: "insensitive" as const } } : {}) },
    orderBy: { title: "asc" },
    take: 30,
    select: productSelect,
  });
  return rows.map((p) => ({
    id: p.id,
    title: p.title,
    imageUrl: p.featuredMedia?.mediaFile.url ?? null,
    variantIds: p.variants.map((v) => v.id),
    assigned: p.variants.filter((v) => v.deliveryProfileId).length,
    total: p.variants.length,
    profileName: p.variants.find((v) => v.deliveryProfile)?.deliveryProfile?.name ?? null,
  }));
}

/** Every variant id of the given products (store-scoped). */
export async function variantIdsForProducts(storeId: string, productIds: string[]) {
  if (!productIds.length) return [];
  const rows = await db.productVariant.findMany({ where: { storeId, productId: { in: productIds } }, select: { id: true } });
  return rows.map((r) => r.id);
}

export async function findProfile(storeId: string, profileId: string) {
  return db.deliveryProfile.findFirst({ where: { id: profileId, storeId }, include: { locationGroups: { select: { id: true }, orderBy: { createdAt: "asc" } } } });
}

export async function profileNameTaken(storeId: string, name: string, exceptId?: string) {
  const clash = await db.deliveryProfile.findFirst({ where: { storeId, name: { equals: name.trim(), mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  return Boolean(clash);
}

/** Rename a custom profile and replace the locations it ships from. */
export async function updateCustomProfile(storeId: string, profileId: string, name: string, locationIds: string[]) {
  const profile = await findProfile(storeId, profileId);
  if (!profile) return null;
  const valid = await db.location.findMany({ where: { storeId, id: { in: locationIds } }, select: { id: true } });
  return db.$transaction(async (tx) => {
    const updated = profile.isDefault ? profile : await tx.deliveryProfile.update({ where: { id: profile.id }, data: { name: name.trim() } });
    const groupId = profile.locationGroups[0]?.id ?? (await tx.deliveryLocationGroup.create({ data: { storeId, profileId: profile.id } })).id;
    await tx.deliveryLocationGroupLocation.deleteMany({ where: { storeId, profileId: profile.id, locationId: { notIn: valid.map((l) => l.id) } } });
    if (valid.length) {
      await tx.deliveryLocationGroupLocation.createMany({ data: valid.map((l) => ({ storeId, groupId, locationId: l.id, profileId: profile.id })), skipDuplicates: true });
    }
    return updated;
  });
}

/** Stores created before shipping existed have no general profile; create Shopify's default setup. */
export async function setupGeneralProfile(storeId: string) {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { countryCode: true, currencyCode: true } });
  return db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, storeId, { countryCode: store.countryCode, currency: store.currencyCode }), { timeout: 20_000 });
}

export async function zoneExists(storeId: string, zoneId: string, groupId?: string) {
  return Boolean(await db.deliveryZone.findFirst({ where: { id: zoneId, storeId, ...(groupId ? { locationGroupId: groupId } : {}) }, select: { id: true } }));
}

export async function rateExists(storeId: string, rateId: string, zoneId: string) {
  return Boolean(await db.deliveryMethodDefinition.findFirst({ where: { id: rateId, storeId, zoneId }, select: { id: true } }));
}
