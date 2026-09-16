import "server-only";
import { db } from "@/server/db";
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
    default:
      return { page: {}, missing: null };
  }
}
