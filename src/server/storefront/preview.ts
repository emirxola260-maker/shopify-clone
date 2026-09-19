import "server-only";
import { db } from "@/server/db";
import { financialStatusLabel, fulfillmentStatusLabel } from "@/lib/commerce/order-status";
import type { CustomerOrderRow } from "@/server/modules/customer-accounts";
import {
  defaultSortFor,
  getCollectionByHandle,
  getProductByHandle,
  getStorefrontArticle,
  getStorefrontBlog,
  getStorefrontPage,
} from "@/server/storefront/queries";
import type { RenderContext } from "@/storefront/sections/types";
import type { TemplateKind } from "@/storefront/theme/types";

/**
 * Sample content for the theme editor's preview: a product template needs a product to draw, a
 * blog template needs a blog. We take the store's own newest published one so the merchant sees
 * their store, and say so when there is nothing yet.
 */
export type PreviewPage = { page: RenderContext["page"]; missing: string | null };

const newest = { orderBy: { createdAt: "desc" as const } };

/**
 * The order history the account template is previewed against: invented, never a real customer's.
 *
 * The tokens are plainly not tokens (`sample-…`), so nothing in the preview's markup is a working
 * link to an order-status page, and the dates are relative to now so the preview never looks stale.
 */
function sampleAccount(currencyCode: string): NonNullable<RenderContext["page"]["account"]> {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  const orders: CustomerOrderRow[] = [
    {
      id: "sample-1",
      name: "#1003",
      processedAt: daysAgo(2),
      statusPageToken: "sample-order-1",
      financialStatus: "PAID",
      financialStatusLabel: financialStatusLabel("PAID"),
      fulfillmentStatus: "UNFULFILLED",
      fulfillmentStatusLabel: fulfillmentStatusLabel("UNFULFILLED"),
      cancelled: false,
      itemCount: 2,
      totalPrice: 8400,
      currencyCode,
    },
    {
      id: "sample-2",
      name: "#1002",
      processedAt: daysAgo(18),
      statusPageToken: "sample-order-2",
      financialStatus: "PAID",
      financialStatusLabel: financialStatusLabel("PAID"),
      fulfillmentStatus: "FULFILLED",
      fulfillmentStatusLabel: fulfillmentStatusLabel("FULFILLED"),
      cancelled: false,
      itemCount: 1,
      totalPrice: 2600,
      currencyCode,
    },
    {
      id: "sample-3",
      name: "#1001",
      processedAt: daysAgo(46),
      statusPageToken: "sample-order-3",
      financialStatus: "REFUNDED",
      financialStatusLabel: financialStatusLabel("REFUNDED"),
      fulfillmentStatus: "UNFULFILLED",
      fulfillmentStatusLabel: fulfillmentStatusLabel("UNFULFILLED"),
      cancelled: true,
      itemCount: 3,
      totalPrice: 15900,
      currencyCode,
    },
  ];
  return { orders, page: 1, pageCount: 1, total: orders.length };
}

export async function previewPageData(storeId: string, kind: TemplateKind): Promise<PreviewPage> {
  switch (kind) {
    case "PRODUCT": {
      const row = await db.product.findFirst({ where: { storeId, status: "ACTIVE" }, select: { handle: true }, ...newest });
      const product = row ? await getProductByHandle(storeId, row.handle) : null;
      return product ? { page: { product }, missing: null } : { page: {}, missing: "Add a product to preview this template." };
    }
    case "COLLECTION": {
      const row = await db.collection.findFirst({ where: { storeId }, select: { handle: true }, ...newest });
      const collection = row ? await getCollectionByHandle(storeId, row.handle) : null;
      return collection
        ? { page: { collection, listing: { sort: defaultSortFor(collection.sortOrder), page: 1, filters: {} } }, missing: null }
        : { page: {}, missing: "Add a collection to preview this template." };
    }
    case "PAGE": {
      const row = await db.page.findFirst({ where: { storeId, isPublished: true }, select: { handle: true }, ...newest });
      const page = row ? await getStorefrontPage(storeId, row.handle) : null;
      return page ? { page: { html: { title: page.title, body: page.body } }, missing: null } : { page: {}, missing: "Add a page to preview this template." };
    }
    case "BLOG": {
      const row = await db.blog.findFirst({ where: { storeId }, select: { handle: true }, ...newest });
      const blog = row ? await getStorefrontBlog(storeId, row.handle) : null;
      return blog ? { page: { blog: { ...blog, tag: null } }, missing: null } : { page: {}, missing: "Add a blog to preview this template." };
    }
    case "ARTICLE": {
      const row = await db.article.findFirst({ where: { storeId, isPublished: true }, select: { handle: true, blog: { select: { handle: true } } }, ...newest });
      const data = row ? await getStorefrontArticle(storeId, row.blog.handle, row.handle) : null;
      if (!data) return { page: {}, missing: "Publish a blog post to preview this template." };
      const { article, more } = data;
      return {
        page: {
          article: {
            article: {
              title: article.title,
              handle: article.handle,
              body: article.body,
              summary: article.summary,
              authorName: article.authorName,
              publishedAt: article.publishedAt,
              tags: article.tags,
              imageUrl: article.image?.url ?? null,
              imageAlt: article.image?.alt ?? null,
              blog: article.blog,
            },
            more,
          },
        },
        missing: null,
      };
    }
    case "SEARCH":
      return { page: { search: { q: "", page: 1 } }, missing: null };
    case "CUSTOMERS_ACCOUNT": {
      // Made-up orders, and the only arm here that draws no real row on purpose. Every other kind
      // previews the merchant's own published content; an account page's content is one customer's
      // order history, which is nobody's to lay out against — this editor is gated on
      // `content: ["read"]` alone, so a staff member with no orders and no customers permission
      // reaches it, and `statusPageToken` is a bearer credential for the session-less order-status
      // page, which would sit in the preview's own hrefs. Three invented rows exercise the same
      // layout (paid/unfulfilled, fulfilled, cancelled) without any of that.
      //
      // Also the one kind that never answers `missing`: there is nothing a merchant could add to
      // make this template previewable, so a sentence asking them to would be a dead end.
      const store = await db.store.findUnique({ where: { id: storeId }, select: { currencyCode: true } });
      return { page: { account: sampleAccount(store?.currencyCode ?? "USD") }, missing: null };
    }
    default:
      return { page: {}, missing: null };
  }
}
