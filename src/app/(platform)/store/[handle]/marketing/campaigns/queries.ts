import "server-only";
import { db } from "@/server/db";

/**
 * Page-local reads for the campaign screens — the shapes only these pages want, the way
 * discounts/queries.ts and the order view do it. Anything another surface would need lives in
 * src/server/modules/campaigns instead.
 */

export type SegmentChoice = { id: string; name: string };

/** The saved segments a campaign can be addressed to. */
export function listSegmentChoices(storeId: string): Promise<SegmentChoice[]> {
  return db.customerSegment.findMany({ where: { storeId }, orderBy: { name: "asc" }, take: 200, select: { id: true, name: true } });
}

/** A campaign's featured product or collection, as the editor's picker shows it. */
export async function blockChoice(storeId: string, block: string, productId: string | null, collectionId: string | null) {
  if (block === "PRODUCT" && productId) {
    const p = await db.product.findFirst({ where: { id: productId, storeId }, select: { id: true, title: true, status: true, publishedAt: true, featuredMedia: { select: { mediaFile: { select: { url: true } } } } } });
    return p ? { id: p.id, title: p.title, subtitle: p.status === "ACTIVE" && p.publishedAt ? null : "Not published", imageUrl: p.featuredMedia?.mediaFile.url ?? null } : null;
  }
  if (block === "COLLECTION" && collectionId) {
    const c = await db.collection.findFirst({ where: { id: collectionId, storeId }, select: { id: true, title: true, publishedAt: true, productsCount: true, image: { select: { url: true } } } });
    return c ? { id: c.id, title: c.title, subtitle: c.publishedAt ? `${c.productsCount} product${c.productsCount === 1 ? "" : "s"}` : "Not published", imageUrl: c.image?.url ?? null } : null;
  }
  return null;
}

/** Products a campaign may feature: the store's own, searched by title, published state shown. */
export async function searchCampaignProducts(storeId: string, q: string, take = 25) {
  const term = q.trim();
  const rows = await db.product.findMany({
    where: { storeId, ...(term ? { title: { contains: term, mode: "insensitive" } } : {}) },
    orderBy: { title: "asc" },
    take,
    select: { id: true, title: true, status: true, publishedAt: true, featuredMedia: { select: { mediaFile: { select: { url: true } } } } },
  });
  return rows.map((p) => ({
    id: p.id,
    title: p.title,
    subtitle: p.status === "ACTIVE" && p.publishedAt ? null : "Not published",
    imageUrl: p.featuredMedia?.mediaFile.url ?? null,
  }));
}

/** Collections a campaign may feature. */
export async function searchCampaignCollections(storeId: string, q: string, take = 25) {
  const term = q.trim();
  const rows = await db.collection.findMany({
    where: { storeId, ...(term ? { title: { contains: term, mode: "insensitive" } } : {}) },
    orderBy: { title: "asc" },
    take,
    select: { id: true, title: true, publishedAt: true, productsCount: true, image: { select: { url: true } } },
  });
  return rows.map((c) => ({
    id: c.id,
    title: c.title,
    subtitle: c.publishedAt ? `${c.productsCount} product${c.productsCount === 1 ? "" : "s"}` : "Not published",
    imageUrl: c.image?.url ?? null,
  }));
}

/** How many of the store's customers are subscribed at all — the empty state's one useful number. */
export function subscribedCustomerCount(storeId: string) {
  return db.customer.count({ where: { storeId, emailMarketingState: "SUBSCRIBED", email: { not: null } } });
}

/**
 * Does this store have a live market that prices differently from the primary one?
 *
 * A campaign's featured block prints the catalogue price in the store's own currency, because an
 * email is written once and sent to everybody, while every storefront surface the block's link lands
 * on prices the same card through the market the reader's country resolves to
 * (`applyMarketToCard`, `marketPrice`). On a single-market store the two agree and there is nothing
 * to say; on a store with an adjusted or re-denominated market they do not, and the editor says so
 * rather than letting a merchant find out from a customer. Appendix T records it as a known gap.
 */
export async function hasRepricingMarket(storeId: string): Promise<boolean> {
  const count = await db.market.count({
    where: { storeId, isPrimary: false, status: "ACTIVE", OR: [{ priceAdjustmentBps: { not: 0 } }, { currencyCode: { not: null } }] },
  });
  return count > 0;
}
