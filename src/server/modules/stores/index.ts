import "server-only";
import { headers } from "next/headers";
import { cacheLife, cacheTag } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import { invalidate, tags } from "@/server/cache";
import { installDefaultTheme } from "@/server/modules/theme";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { ensurePrimaryMarket } from "@/server/modules/markets";
import { DEFAULT_MENUS, defaultPolicies } from "@/storefront/theme/defaults";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { isValidStoreHandle, toHandle } from "@/lib/handle";

export type CreateStoreInput = {
  name: string;
  handle?: string;
  currencyCode: string;
  countryCode: string;
  ianaTimezone?: string;
};

/** Stores the current user is a member of (for the store picker / switcher). */
export async function listStoresForUser(userId: string) {
  const members = await db.member.findMany({
    where: { userId },
    include: { organization: { include: { store: true } } },
    orderBy: { createdAt: "asc" },
  });
  return members
    .filter((m) => m.organization.store)
    .map((m) => ({ role: m.role, handle: m.organization.slug, store: m.organization.store! }));
}

export const storeTag = tags.store;

/**
 * Everything Shopify creates with a new shop: default location, primary market, published theme,
 * main + footer menus and starter policies. Idempotent per resource.
 */
export async function seedStoreDefaults(tx: Prisma.TransactionClient, store: { id: string; name: string; countryCode: string | null; currencyCode?: string }) {
  if (!(await tx.location.findFirst({ where: { storeId: store.id } }))) {
    await tx.location.create({ data: { storeId: store.id, name: "Shop location", countryCode: store.countryCode ?? "US", isDefault: true } });
  }
  await ensureDefaultDeliveryProfile(tx, store.id, { countryCode: store.countryCode, currency: store.currencyCode ?? "USD" });
  // the catch-all market: every country no other market claims, at the store's own prices
  await ensurePrimaryMarket(tx, store);
  if (!(await tx.theme.findFirst({ where: { storeId: store.id, role: "MAIN" } }))) {
    await installDefaultTheme(tx, store.id);
  }
  for (const menu of DEFAULT_MENUS) {
    if (await tx.menu.findFirst({ where: { storeId: store.id, handle: menu.handle } })) continue;
    const m = await tx.menu.create({ data: { storeId: store.id, handle: menu.handle, title: menu.title, isDefault: true } });
    await tx.menuItem.createMany({
      data: menu.items.map((item, position) => ({ storeId: store.id, menuId: m.id, title: item.title, type: item.type, url: "url" in item ? item.url : null, position })),
    });
  }
  for (const policy of defaultPolicies(store.name)) {
    await tx.shopPolicy.upsert({
      where: { storeId_type: { storeId: store.id, type: policy.type } },
      create: { storeId: store.id, ...policy },
      update: {},
    });
  }
}

/** Storefront-facing store lookup by handle, cached and tagged. */
export async function getStoreByHandle(handle: string) {
  "use cache";
  cacheLife("hours");
  const organization = await db.organization.findUnique({ where: { slug: handle }, include: { store: true } });
  if (!organization?.store) return null;
  cacheTag(storeTag(organization.id));
  return organization.store;
}

/** Storefront lookup by custom domain (verified only). */
export async function getStoreByDomain(host: string) {
  "use cache";
  cacheLife("hours");
  const domain = await db.domain.findUnique({ where: { host: host.toLowerCase() }, include: { store: { include: { organization: true } } } });
  if (!domain || domain.verificationStatus !== "VERIFIED") return null;
  cacheTag(storeTag(domain.storeId));
  return { store: domain.store, handle: domain.store.organization.slug };
}

/**
 * Create a store: Better Auth organization (owner membership) + Store row sharing the id,
 * plus the defaults Shopify seeds on a new shop (location, staff profile).
 */
export async function createStore(input: CreateStoreInput, user: { id: string; email: string; name: string }) {
  const handle = toHandle(input.handle?.trim() || input.name);
  if (!isValidStoreHandle(handle)) throw new UserError("Choose a different store handle (letters, numbers and hyphens).");
  const existing = await db.organization.findUnique({ where: { slug: handle } });
  if (existing) throw new UserError("That store handle is already taken.");

  const organization = await auth.api.createOrganization({
    headers: await headers(),
    body: { name: input.name.trim(), slug: handle },
  });
  if (!organization) throw new UserError("Could not create the store.");

  const store = await db.$transaction(
    async (tx) => {
    const store = await tx.store.create({
      data: {
        id: organization.id,
        name: input.name.trim(),
        email: user.email,
        shopOwnerName: user.name,
        currencyCode: input.currencyCode.toUpperCase(),
        countryCode: input.countryCode.toUpperCase(),
        ianaTimezone: input.ianaTimezone ?? "UTC",
      },
    });
    await seedStoreDefaults(tx, store);
    const member = await tx.member.findFirst({ where: { organizationId: organization.id, userId: user.id } });
    if (member) {
      await tx.staffMemberProfile.create({ data: { storeId: store.id, memberId: member.id, isShopOwner: true } });
    }
    await tx.event.create({
      data: { storeId: store.id, subjectType: "STORE", subjectId: store.id, action: "create", message: `${user.name} created the store`, userId: user.id, attributeToUser: true },
    });
    return store;
    },
    { timeout: 30_000 },
  );

  await auth.api.setActiveOrganization({ headers: await headers(), body: { organizationId: organization.id } });
  return { store, handle };
}

export async function updateStoreSettings(storeId: string, data: Partial<Pick<CreateStoreInput, "name" | "currencyCode" | "countryCode" | "ianaTimezone">> & Record<string, unknown>) {
  const store = await db.store.update({ where: { id: storeId }, data });
  if (data.name) await db.organization.update({ where: { id: storeId }, data: { name: data.name } });
  invalidate(tags.store(storeId));
  return store;
}
