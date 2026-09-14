import "server-only";
import { db } from "@/server/db";
import { discountStatus } from "@/lib/schemas/discount";

/**
 * Small read helpers for the discounts admin that the discounts service does not
 * provide. Every query is scoped to the store.
 */

export async function countDiscounts(storeId: string) {
  return db.discount.count({ where: { storeId } });
}

export async function discountExists(storeId: string, discountId: string) {
  return (await db.discount.count({ where: { storeId, id: discountId } })) > 0;
}

/**
 * The discounts an activate/deactivate would actually change. setDiscountsActive rewrites the
 * dates of every id it gets, so activating an already active discount would move its start to
 * now, and deactivating an expired one would move its end date.
 */
export async function discountsToToggle(storeId: string, discountIds: string[], activate: boolean) {
  const now = new Date();
  const rows = await db.discount.findMany({ where: { storeId, id: { in: discountIds } }, select: { id: true, startsAt: true, endsAt: true } });
  return rows.filter((d) => discountStatus(d, now) !== (activate ? "ACTIVE" : "EXPIRED")).map((d) => d.id);
}

/** Number of entitled/prerequisite products and collections per discount (for list summaries). */
export async function discountItemCounts(storeId: string, discountIds: string[]) {
  const counts: Record<string, { gets: { products: number; collections: number }; buys: { products: number; collections: number } }> = {};
  if (discountIds.length === 0) return counts;
  const items = await db.discountItem.findMany({
    where: { storeId, discountId: { in: discountIds } },
    select: { discountId: true, role: true, productId: true, collectionId: true },
  });
  for (const i of items) {
    const c = (counts[i.discountId] ??= { gets: { products: 0, collections: 0 }, buys: { products: 0, collections: 0 } });
    const side = i.role === "CUSTOMER_BUYS" ? c.buys : c.gets;
    if (i.productId) side.products += 1;
    if (i.collectionId) side.collections += 1;
  }
  return counts;
}

/** Number of specifically eligible customers per discount. */
export async function discountCustomerCounts(storeId: string, discountIds: string[]) {
  if (discountIds.length === 0) return {} as Record<string, number>;
  const rows = await db.discountCustomer.groupBy({ by: ["discountId"], where: { storeId, discountId: { in: discountIds } }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.discountId, r._count._all])) as Record<string, number>;
}

/**
 * Deactivating a discount sets its end date to now (setDiscountsActive). For a discount that
 * hasn't started yet that yields an end before the start: it stays badged "Scheduled", shows up
 * under both Scheduled and Expired, and the editor refuses to save it ("End date must be after
 * the start date"). Moving the start of those discounts to just before now first means they end
 * up Expired with a valid date range. Call right before setDiscountsActive(..., false).
 */
export async function startScheduledDiscountsNow(storeId: string, discountIds: string[]) {
  const now = new Date();
  await db.discount.updateMany({ where: { storeId, id: { in: discountIds }, startsAt: { gt: now } }, data: { startsAt: new Date(now.getTime() - 1000) } });
}

export async function searchCollectionsLite(storeId: string, q: string, take = 30) {
  const term = q.trim();
  const rows = await db.collection.findMany({
    where: { storeId, ...(term ? { title: { contains: term, mode: "insensitive" } } : {}) },
    orderBy: { title: "asc" },
    take,
    select: { id: true, title: true, productsCount: true, image: { select: { url: true } } },
  });
  return rows.map((c) => ({ id: c.id, title: c.title, subtitle: `${c.productsCount} product${c.productsCount === 1 ? "" : "s"}`, imageUrl: c.image?.url ?? null }));
}

export async function searchCustomersLite(storeId: string, q: string, take = 30) {
  // every word has to match the email or a name, so "Ada Lovelace" finds Ada Lovelace
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const rows = await db.customer.findMany({
    where: {
      storeId,
      AND: words.map((word) => ({
        OR: [
          { email: { contains: word, mode: "insensitive" as const } },
          { firstName: { contains: word, mode: "insensitive" as const } },
          { lastName: { contains: word, mode: "insensitive" as const } },
        ],
      })),
    },
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, email: true, firstName: true, lastName: true },
  });
  return rows.map((c) => {
    const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
    return { id: c.id, title: name || c.email || "Customer", subtitle: name && c.email ? c.email : null, imageUrl: null };
  });
}
