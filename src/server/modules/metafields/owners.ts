import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import type { OwnerType } from "@/lib/metafields/owners";

type Client = Prisma.TransactionClient | typeof db;

/**
 * Whether the owner of a metafield exists in this store. Owners are polymorphic (no FK), so every
 * write checks the owner here, always scoped to the store. Pages, blogs, blog posts and markets
 * have no records in the app yet, so nothing can be set on them.
 */
export async function ownerExists(client: Client, storeId: string, ownerType: OwnerType, ownerId: string): Promise<boolean> {
  const where = { id: ownerId, storeId };
  const select = { id: true } as const;
  switch (ownerType) {
    case "PRODUCT":
      return Boolean(await client.product.findFirst({ where, select }));
    case "PRODUCTVARIANT":
      return Boolean(await client.productVariant.findFirst({ where, select }));
    case "COLLECTION":
      return Boolean(await client.collection.findFirst({ where, select }));
    case "CUSTOMER":
      return Boolean(await client.customer.findFirst({ where, select }));
    case "ORDER":
      return Boolean(await client.order.findFirst({ where, select }));
    case "DRAFTORDER":
      return Boolean(await client.draftOrder.findFirst({ where, select }));
    case "LOCATION":
      return Boolean(await client.location.findFirst({ where, select }));
    case "DISCOUNT":
      return Boolean(await client.discount.findFirst({ where, select }));
    case "SHOP":
      return ownerId === storeId;
    case "PAGE":
    case "BLOG":
    case "ARTICLE":
    case "MARKET":
      return false;
  }
}

/**
 * Remove the metafields of deleted owners. Owner services call this in the same transaction that
 * deletes the owner (there is no foreign key to cascade).
 */
export async function deleteOwnerMetafields(client: Client, storeId: string, ownerType: OwnerType, ownerIds: string[]) {
  if (!ownerIds.length) return 0;
  const { count } = await client.metafield.deleteMany({ where: { storeId, ownerType, ownerId: { in: ownerIds } } });
  return count;
}
