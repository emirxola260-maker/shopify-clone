import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { tags } from "@/server/cache";
import { loadPublishedTheme } from "@/server/modules/theme";
import { resolveMenu } from "@/server/modules/menus";

/**
 * Products a shopper may see.
 *
 * `visible`, `cardInclude` and `toCard` are exported for one reason: a campaign's featured-product
 * block is built by a *job*, and every read in this file is "use cache" + cacheLife(), which throws
 * outside a Next request. Exporting the three pieces keeps one definition of "a published product"
 * and one shape of product card, instead of a second copy drifting in the campaigns module.
 */
export const visible = { status: "ACTIVE", publishedAt: { not: null } } satisfies Prisma.ProductWhereInput;

export const cardInclude = {
  media: { orderBy: { position: "asc" }, take: 2, include: { mediaFile: { select: { url: true, alt: true, width: true, height: true } } } },
  variants: {
    orderBy: { position: "asc" },
    select: {
      id: true,
      price: true,
      compareAtPrice: true,
      inventoryPolicy: true,
      inventoryItem: { select: { tracked: true, inventoryLevels: { select: { available: true } } } },
    },
  },
} satisfies Prisma.ProductInclude;

type CardRow = Prisma.ProductGetPayload<{ include: typeof cardInclude }>;

export type ProductCard = {
  id: string;
  title: string;
  handle: string;
  vendor: string;
  productType: string;
  createdAt: string;
  image: { url: string; alt: string | null } | null;
  secondImage: { url: string; alt: string | null } | null;
  price: number;
  compareAtPrice: number | null;
  priceVaries: boolean;
  available: boolean;
  firstVariantId: string | null;
  variantCount: number;
};

type VariantStock = { inventoryPolicy: string; inventoryItem: { tracked: boolean; inventoryLevels: { available: number }[] } };

export function variantAvailable(v: VariantStock) {
  if (!v.inventoryItem.tracked || v.inventoryPolicy === "CONTINUE") return true;
  return v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0) > 0;
}

export function toCard(p: CardRow): ProductCard {
  const cheapest = [...p.variants].sort((a, b) => a.price - b.price)[0];
  const prices = new Set(p.variants.map((v) => v.price));
  const img = (i: number) => (p.media[i] ? { url: p.media[i].mediaFile.url, alt: p.media[i].alt ?? p.media[i].mediaFile.alt } : null);
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    vendor: p.vendor,
    productType: p.productType,
    createdAt: p.createdAt.toISOString(),
    image: img(0),
    secondImage: img(1),
    price: cheapest?.price ?? 0,
    compareAtPrice: cheapest?.compareAtPrice && cheapest.compareAtPrice > cheapest.price ? cheapest.compareAtPrice : null,
    priceVaries: prices.size > 1,
    available: p.variants.some(variantAvailable),
    firstVariantId: p.variants.find(variantAvailable)?.id ?? p.variants[0]?.id ?? null,
    variantCount: p.variants.length,
  };
}

export async function getTheme(storeId: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.theme(storeId));
  return loadPublishedTheme(storeId);
}

export async function getMenu(storeId: string, handle: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.menus(storeId), tags.products(storeId), tags.collections(storeId));
  return resolveMenu(storeId, handle);
}

export async function getProductByHandle(storeId: string, handle: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.products(storeId));
  const p = await db.product.findFirst({
    where: { storeId, handle, ...visible },
    include: {
      options: { orderBy: { position: "asc" }, include: { optionValues: { orderBy: { position: "asc" } } } },
      variants: {
        orderBy: { position: "asc" },
        include: {
          optionValues: { include: { optionValue: { select: { name: true } } } },
          inventoryItem: { select: { tracked: true, requiresShipping: true, inventoryLevels: { select: { available: true } } } },
          media: { select: { mediaFileId: true } },
        },
      },
      media: { orderBy: { position: "asc" }, include: { mediaFile: { select: { id: true, url: true, alt: true, width: true, height: true, mimeType: true } } } },
    },
  });
  if (!p) return null;
  cacheTag(tags.product(p.id));
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    descriptionHtml: p.descriptionHtml,
    seoTitle: p.seoTitle,
    seoDescription: p.seoDescription,
    /** the product page offers the recipient fields for these, and only these */
    isGiftCard: p.isGiftCard,
    options: p.options.map((o) => ({ name: o.name, values: o.optionValues.map((v) => ({ name: v.name, swatchColor: v.swatchColor })) })),
    media: p.media.map((m) => ({ id: m.mediaFile.id, url: m.mediaFile.url, alt: m.alt ?? m.mediaFile.alt ?? p.title, mimeType: m.mediaFile.mimeType })),
    variants: p.variants.map((v) => {
      const byOption = new Map(v.optionValues.map((ov) => [ov.optionId, ov.optionValue.name]));
      const stock = v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0);
      return {
        id: v.id,
        title: v.title,
        sku: v.sku,
        price: v.price,
        compareAtPrice: v.compareAtPrice && v.compareAtPrice > v.price ? v.compareAtPrice : null,
        options: p.options.map((o) => byOption.get(o.id) ?? ""),
        available: variantAvailable({ inventoryPolicy: v.inventoryPolicy, inventoryItem: v.inventoryItem }),
        quantityAvailable: v.inventoryItem.tracked && v.inventoryPolicy === "DENY" ? stock : null,
        mediaId: v.media?.mediaFileId ?? null,
      };
    }),
  };
}
export type StorefrontProduct = NonNullable<Awaited<ReturnType<typeof getProductByHandle>>>;

export async function getCollectionByHandle(storeId: string, handle: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.collections(storeId));
  if (handle === "all") return { id: null, title: "Products", handle: "all", descriptionHtml: "", imageUrl: null, sortOrder: "BEST_SELLING" as const, seoTitle: null, seoDescription: null };
  const c = await db.collection.findFirst({ where: { storeId, handle, publishedAt: { not: null } }, include: { image: { select: { url: true } } } });
  if (!c) return null;
  cacheTag(tags.collection(c.id));
  return { id: c.id, title: c.title, handle: c.handle, descriptionHtml: c.descriptionHtml, imageUrl: c.image?.url ?? null, sortOrder: c.sortOrder, seoTitle: c.seoTitle, seoDescription: c.seoDescription };
}

export type SortKey = "manual" | "best-selling" | "title-ascending" | "title-descending" | "price-ascending" | "price-descending" | "created-ascending" | "created-descending";

export const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "manual", label: "Featured" },
  { value: "best-selling", label: "Best selling" },
  { value: "title-ascending", label: "Alphabetically, A-Z" },
  { value: "title-descending", label: "Alphabetically, Z-A" },
  { value: "price-ascending", label: "Price, low to high" },
  { value: "price-descending", label: "Price, high to low" },
  { value: "created-ascending", label: "Date, old to new" },
  { value: "created-descending", label: "Date, new to old" },
];

const SORT_FROM_COLLECTION: Record<string, SortKey> = {
  MANUAL: "manual",
  BEST_SELLING: "best-selling",
  ALPHA_ASC: "title-ascending",
  ALPHA_DESC: "title-descending",
  PRICE_ASC: "price-ascending",
  PRICE_DESC: "price-descending",
  CREATED: "created-ascending",
  CREATED_DESC: "created-descending",
};
export const defaultSortFor = (collectionSortOrder: string) => SORT_FROM_COLLECTION[collectionSortOrder] ?? "best-selling";

export type ProductFilters = { available?: "1" | "0"; priceMin?: number; priceMax?: number; types?: string[]; vendors?: string[] };

/** How far back a sale still counts as "best selling". A rolling window, so the list keeps moving. */
export const BEST_SELLING_WINDOW_DAYS = 90;

/**
 * Units sold per product in the window, for the "best selling" sort — the default a collection is
 * created with, and what the `all` pseudo-collection uses.
 *
 * Uncached and exported on its own, unlike everything around it: `"use cache"` helpers throw
 * outside a Next request, so a ranking hidden inside one would be unprovable without a browser.
 * It needs no cache of its own either — getCollectionProducts holds it inside an entry tagged
 * `tags.products(storeId)`, and committing an order invalidates that tag
 * (src/server/modules/orders/place.ts), so each sale expires the ranking it changed.
 *
 * "Which orders count" is copied, not invented: it is orderScope in
 * src/server/modules/analytics/queries.ts — this store, `test = false`, processed inside the range —
 * so the shopper's best-seller list and the admin's Top-products card never disagree about which
 * orders are sales. Only that clause is shared: the *measure* differs on purpose, net units here
 * against the card's net sales value, and they read different columns (`currentQuantity` against
 * `quantity` less RefundLineItem), so a cancelled order leaves this ranking and not that card. The units
 * are `currentQuantity`, the column refunds, removals and cancellations keep honest, so a refunded
 * unit stops counting with no second query. A product with no sales is absent from the map; every
 * reader treats a missing product as zero, which keeps it in the listing and puts it last.
 */
export async function bestSellerRank(storeId: string): Promise<Map<string, number>> {
  const since = new Date(Date.now() - BEST_SELLING_WINDOW_DAYS * 86_400_000);
  const rows = await db.lineItem.groupBy({
    by: ["productId"],
    where: { storeId, productId: { not: null }, order: { test: false, processedAt: { gte: since } } },
    _sum: { currentQuantity: true },
  });
  const rank = new Map<string, number>();
  for (const r of rows) if (r.productId) rank.set(r.productId, r._sum.currentQuantity ?? 0);
  return rank;
}

/** A row of the listing the sort switch orders: a card and its position in the collection. */
export type ListingRow = { card: Pick<ProductCard, "id" | "createdAt">; position: number };

/** Most units sold first, then the manual position, then newest — the same tie-break as the fallback. */
export const byBestSelling =
  (rank: ReadonlyMap<string, number>) =>
  (a: ListingRow, b: ListingRow) =>
    (rank.get(b.card.id) ?? 0) - (rank.get(a.card.id) ?? 0) || a.position - b.position || b.card.createdAt.localeCompare(a.card.createdAt);

/**
 * Products of a collection (or the whole catalog when collectionId is null), with
 * storefront filtering, sorting and pagination. Cached per argument set.
 */
export async function getCollectionProducts(
  storeId: string,
  collectionId: string | null,
  opts: { sort: SortKey; page: number; perPage: number; filters: ProductFilters },
) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.products(storeId), tags.collections(storeId));
  if (collectionId) cacheTag(tags.collection(collectionId));

  // the ranking is read by one arm of the sort below, so it is only fetched for that arm — and
  // fetched alongside the rows, not after them, because the two round trips are independent
  const [rows, rank] = await Promise.all([
    db.product.findMany({
      where: { storeId, ...visible, ...(collectionId ? { collections: { some: { collectionId } } } : {}) },
      include: { ...cardInclude, collections: collectionId ? { where: { collectionId }, select: { position: true } } : false },
    }),
    opts.sort === "best-selling" ? bestSellerRank(storeId) : new Map<string, number>(),
  ]);

  const facets = {
    types: [...new Set(rows.map((r) => r.productType).filter(Boolean))].sort(),
    vendors: [...new Set(rows.map((r) => r.vendor).filter(Boolean))].sort(),
    priceMax: Math.max(0, ...rows.flatMap((r) => r.variants.map((v) => v.price))),
  };

  let cards = rows.map((r) => ({ card: toCard(r), position: (r as unknown as { collections?: { position: number | null }[] }).collections?.[0]?.position ?? Number.MAX_SAFE_INTEGER }));
  const f = opts.filters;
  cards = cards.filter(({ card }) => {
    if (f.available === "1" && !card.available) return false;
    if (f.available === "0" && card.available) return false;
    if (f.priceMin != null && card.price < f.priceMin) return false;
    if (f.priceMax != null && card.price > f.priceMax) return false;
    if (f.types?.length && !f.types.includes(card.productType)) return false;
    if (f.vendors?.length && !f.vendors.includes(card.vendor)) return false;
    return true;
  });

  const by = (fn: (a: ProductCard, b: ProductCard) => number) => cards.sort((a, b) => fn(a.card, b.card));
  switch (opts.sort) {
    case "title-ascending":
      by((a, b) => a.title.localeCompare(b.title));
      break;
    case "title-descending":
      by((a, b) => b.title.localeCompare(a.title));
      break;
    case "price-ascending":
      by((a, b) => a.price - b.price);
      break;
    case "price-descending":
      by((a, b) => b.price - a.price);
      break;
    case "created-ascending":
      by((a, b) => a.createdAt.localeCompare(b.createdAt));
      break;
    case "created-descending":
      by((a, b) => b.createdAt.localeCompare(a.createdAt));
      break;
    case "manual":
      cards.sort((a, b) => a.position - b.position || a.card.title.localeCompare(b.card.title));
      break;
    case "best-selling":
      cards.sort(byBestSelling(rank));
      break;
    default:
      // an unmapped sort value: fall back to manual position, then newest
      cards.sort((a, b) => a.position - b.position || b.card.createdAt.localeCompare(a.card.createdAt));
  }

  const total = cards.length;
  const start = (opts.page - 1) * opts.perPage;
  return { total, page: opts.page, perPage: opts.perPage, products: cards.slice(start, start + opts.perPage).map((c) => c.card), facets };
}

export async function searchProducts(storeId: string, q: string, page: number, perPage: number) {
  "use cache";
  cacheLife("minutes");
  cacheTag(tags.products(storeId));
  const term = q.trim();
  if (!term) return { total: 0, products: [] as ProductCard[] };
  const where: Prisma.ProductWhereInput = {
    storeId,
    ...visible,
    OR: [
      { title: { contains: term, mode: "insensitive" } },
      { vendor: { contains: term, mode: "insensitive" } },
      { productType: { contains: term, mode: "insensitive" } },
      { tags: { has: term } },
      { descriptionHtml: { contains: term, mode: "insensitive" } },
      { variants: { some: { sku: { equals: term, mode: "insensitive" } } } },
    ],
  };
  const [total, rows] = await Promise.all([
    db.product.count({ where }),
    db.product.findMany({ where, include: cardInclude, orderBy: { title: "asc" }, skip: (page - 1) * perPage, take: perPage }),
  ]);
  return { total, products: rows.map(toCard) };
}

/** Predictive search for the header search box. */
export async function predictiveSearch(storeId: string, q: string) {
  "use cache";
  cacheLife("minutes");
  cacheTag(tags.products(storeId), tags.collections(storeId));
  const term = q.trim();
  if (term.length < 2) return { products: [] as ProductCard[], collections: [] as { title: string; handle: string }[] };
  const [products, collections] = await Promise.all([
    db.product.findMany({ where: { storeId, ...visible, title: { contains: term, mode: "insensitive" } }, include: cardInclude, take: 6, orderBy: { title: "asc" } }),
    db.collection.findMany({ where: { storeId, publishedAt: { not: null }, title: { contains: term, mode: "insensitive" } }, select: { title: true, handle: true }, take: 4 }),
  ]);
  return { products: products.map(toCard), collections };
}

export async function getProductCardsForCollection(storeId: string, collectionIdOrHandle: string | null, limit: number) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.products(storeId), tags.collections(storeId));
  let collectionId: string | null = null;
  if (collectionIdOrHandle) {
    const c = await db.collection.findFirst({ where: { storeId, OR: [{ id: collectionIdOrHandle }, { handle: collectionIdOrHandle }] }, select: { id: true } });
    collectionId = c?.id ?? null;
  }
  const rows = await db.product.findMany({
    where: { storeId, ...visible, ...(collectionId ? { collections: { some: { collectionId } } } : {}) },
    include: cardInclude,
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return rows.map(toCard);
}

export async function listStorefrontCollections(storeId: string, ids?: string[]) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.collections(storeId));
  const rows = await db.collection.findMany({
    where: { storeId, publishedAt: { not: null }, ...(ids?.length ? { id: { in: ids } } : {}) },
    include: {
      image: { select: { url: true, alt: true } },
      products: { take: 1, orderBy: { position: "asc" }, include: { product: { select: { media: { take: 1, orderBy: { position: "asc" }, include: { mediaFile: { select: { url: true } } } } } } } },
    },
    orderBy: { title: "asc" },
  });
  const list = rows.map((c) => ({
    id: c.id,
    title: c.title,
    handle: c.handle,
    productsCount: c.productsCount,
    imageUrl: c.image?.url ?? c.products[0]?.product.media[0]?.mediaFile.url ?? null,
  }));
  return ids?.length ? ids.map((id) => list.find((c) => c.id === id)).filter((c): c is (typeof list)[number] => Boolean(c)) : list;
}

export async function getRecommendations(storeId: string, productId: string, limit: number) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.products(storeId));
  const source = await db.product.findFirst({ where: { id: productId, storeId }, select: { productType: true, collections: { select: { collectionId: true } } } });
  if (!source) return [];
  const rows = await db.product.findMany({
    where: {
      storeId,
      ...visible,
      id: { not: productId },
      OR: [{ collections: { some: { collectionId: { in: source.collections.map((c) => c.collectionId) } } } }, ...(source.productType ? [{ productType: source.productType }] : [])],
    },
    include: cardInclude,
    take: limit,
    orderBy: { createdAt: "desc" },
  });
  if (rows.length >= limit) return rows.map(toCard);
  const filler = await db.product.findMany({ where: { storeId, ...visible, id: { notIn: [productId, ...rows.map((r) => r.id)] } }, include: cardInclude, take: limit - rows.length, orderBy: { createdAt: "desc" } });
  return [...rows, ...filler].map(toCard);
}

export async function getPolicy(storeId: string, type: string) {
  "use cache";
  cacheLife("days");
  cacheTag(tags.policies(storeId));
  return db.shopPolicy.findFirst({ where: { storeId, type: type as never }, select: { title: true, body: true, type: true } });
}

export async function listPolicies(storeId: string) {
  "use cache";
  cacheLife("days");
  cacheTag(tags.policies(storeId));
  return db.shopPolicy.findMany({ where: { storeId, body: { not: "" } }, select: { title: true, type: true }, orderBy: { type: "asc" } });
}

// ───────────────────────── pages, blogs and blog posts ─────────────────────────

/** A published page of this store, or null. Drafts are only visible in the admin. */
export async function getStorefrontPage(storeId: string, handle: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.pages(storeId));
  return db.page.findFirst({ where: { storeId, handle, isPublished: true }, select: { id: true, title: true, body: true, handle: true, seoTitle: true, seoDescription: true, templateSuffix: true, updatedAt: true } });
}

export type StorefrontArticleCard = {
  title: string;
  handle: string;
  summary: string | null;
  imageUrl: string | null;
  imageAlt: string | null;
  authorName: string;
  publishedAt: Date | null;
  tags: string[];
};

/** A blog with a page of its published posts, newest first. */
export async function getStorefrontBlog(storeId: string, handle: string, opts: { page?: number; tag?: string | null; pageSize?: number } = {}) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.blogs(storeId));
  const blog = await db.blog.findFirst({ where: { storeId, handle }, select: { id: true, title: true, handle: true, seoTitle: true, seoDescription: true, templateSuffix: true } });
  if (!blog) return null;
  const pageSize = Math.min(Math.max(opts.pageSize ?? 12, 1), 50);
  const page = Math.max(opts.page ?? 1, 1);
  const where = { blogId: blog.id, isPublished: true, ...(opts.tag ? { tags: { has: opts.tag } } : {}) };
  const [total, rows] = await Promise.all([
    db.article.count({ where }),
    db.article.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { title: true, handle: true, summary: true, authorName: true, publishedAt: true, tags: true, image: { select: { url: true, alt: true } } },
    }),
  ]);
  const articles: StorefrontArticleCard[] = rows.map((a) => ({
    title: a.title,
    handle: a.handle,
    summary: a.summary,
    imageUrl: a.image?.url ?? null,
    imageAlt: a.image?.alt ?? null,
    authorName: a.authorName,
    publishedAt: a.publishedAt,
    tags: a.tags,
  }));
  return { blog, articles, total, page, pageSize };
}

/** One published post of a blog, with the posts around it for "read next". */
export async function getStorefrontArticle(storeId: string, blogHandle: string, articleHandle: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.blogs(storeId));
  const article = await db.article.findFirst({
    where: { storeId, handle: articleHandle, isPublished: true, blog: { handle: blogHandle } },
    select: {
      id: true,
      title: true,
      handle: true,
      body: true,
      summary: true,
      authorName: true,
      publishedAt: true,
      tags: true,
      seoTitle: true,
      seoDescription: true,
      templateSuffix: true,
      image: { select: { url: true, alt: true } },
      blog: { select: { id: true, title: true, handle: true } },
    },
  });
  if (!article) return null;
  const more = await db.article.findMany({
    where: { blogId: article.blog.id, isPublished: true, id: { not: article.id } },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    take: 3,
    select: { title: true, handle: true, summary: true, authorName: true, publishedAt: true, tags: true, image: { select: { url: true, alt: true } } },
  });
  return {
    article,
    more: more.map((a) => ({ title: a.title, handle: a.handle, summary: a.summary, imageUrl: a.image?.url ?? null, imageAlt: a.image?.alt ?? null, authorName: a.authorName, publishedAt: a.publishedAt, tags: a.tags })),
  };
}

/** The store's social sharing image (Online Store › Preferences). */
export async function socialImageUrl(fileId: string | null) {
  "use cache";
  cacheLife("hours");
  if (!fileId) return null;
  const file = await db.mediaFile.findUnique({ where: { id: fileId }, select: { url: true, storeId: true } });
  if (!file) return null;
  cacheTag(tags.store(file.storeId));
  return file.url;
}

/** Where a path should redirect to, or null. Paths are stored lower case without a query. */
export async function getRedirect(storeId: string, path: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.redirects(storeId));
  const row = await db.urlRedirect.findFirst({ where: { storeId, path: path.toLowerCase() }, select: { target: true } });
  return row?.target ?? null;
}

export async function getSitemapEntries(storeId: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.products(storeId), tags.collections(storeId), tags.pages(storeId), tags.blogs(storeId));
  const [products, collections, pages, blogs, articles] = await Promise.all([
    db.product.findMany({ where: { storeId, ...visible }, select: { handle: true, updatedAt: true } }),
    db.collection.findMany({ where: { storeId, publishedAt: { not: null } }, select: { handle: true, updatedAt: true } }),
    db.page.findMany({ where: { storeId, isPublished: true }, select: { handle: true, updatedAt: true } }),
    db.blog.findMany({ where: { storeId }, select: { handle: true, updatedAt: true } }),
    db.article.findMany({ where: { storeId, isPublished: true }, select: { handle: true, updatedAt: true, blog: { select: { handle: true } } } }),
  ]);
  return { products, collections, pages, blogs, articles: articles.map((a) => ({ handle: `${a.blog.handle}/${a.handle}`, updatedAt: a.updatedAt })) };
}
