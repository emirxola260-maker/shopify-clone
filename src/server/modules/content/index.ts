import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { sanitizeRichText } from "@/server/sanitize";
import { toHandle } from "@/lib/handle";
import { actorEventColumns, actorLabel, actorUserId, type ActorInput } from "@/server/modules/staff/actor";
import { articleInputSchema, blogInputSchema, pageInputSchema, redirectInputSchema, type ArticleInput, type BlogInput, type PageInput, type RedirectInput } from "@/lib/schemas/content";

/**
 * Online store content: pages, blogs, blog posts and URL redirects (docs/PLAN.md A.17).
 * Bodies are merchant-written HTML, sanitized here before they are stored, and every query is
 * scoped by storeId. Handles are unique per store (per blog for posts) and are derived from the
 * title when the merchant leaves them empty.
 */

type Tx = Prisma.TransactionClient;

const PAGE_SIZE = 25;

async function uniqueHandle(tx: Tx, base: string, excludeId: string | null, exists: (handle: string, excludeId: string | null) => Promise<boolean>) {
  const start = base || "untitled";
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? start : `${start}-${n}`;
    if (!(await exists(candidate, excludeId))) return candidate;
  }
}

function logContentEvent(tx: Tx, storeId: string, action: string, message: string, actor: ActorInput) {
  return tx.event.create({ data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, ...actorEventColumns(actor) } });
}

// ───────────────────────── pages ─────────────────────────

export async function listPages(storeId: string, opts: { q?: string; page?: number } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const q = opts.q?.trim();
  const where: Prisma.PageWhereInput = { storeId, ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { handle: { contains: q, mode: "insensitive" } }] } : {}) };
  const [total, rows] = await Promise.all([
    db.page.count({ where }),
    db.page.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: { id: true, title: true, handle: true, isPublished: true, updatedAt: true } }),
  ]);
  return { total, page, pageSize: PAGE_SIZE, rows };
}

export const getPage = (storeId: string, id: string) => db.page.findFirst({ where: { id, storeId } });

export async function savePage(storeId: string, pageId: string | null, raw: PageInput | unknown, actor: ActorInput = null) {
  const input = pageInputSchema.parse(raw);
  const saved = await db.$transaction(async (tx) => {
    if (pageId && !(await tx.page.findFirst({ where: { id: pageId, storeId }, select: { id: true } }))) throw new UserError("Page not found");
    const handle = await uniqueHandle(tx, toHandle(input.handle || input.title), pageId, async (candidate, exclude) =>
      Boolean(await tx.page.findFirst({ where: { storeId, handle: candidate, ...(exclude ? { id: { not: exclude } } : {}) }, select: { id: true } })),
    );
    const data = {
      title: input.title,
      handle,
      body: sanitizeRichText(input.body),
      isPublished: input.isPublished,
      publishedAt: input.isPublished ? new Date() : null,
      templateSuffix: input.templateSuffix,
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
    };
    const page = pageId
      ? await tx.page.update({ where: { id: pageId }, data: { ...data, publishedAt: input.isPublished ? ((await tx.page.findUniqueOrThrow({ where: { id: pageId }, select: { publishedAt: true } })).publishedAt ?? new Date()) : null } })
      : await tx.page.create({ data: { storeId, ...data } });
    await logContentEvent(tx, storeId, pageId ? "page_updated" : "page_created", `${actorLabel(actor) ?? "Someone"} ${pageId ? "updated" : "created"} the page “${page.title}”`, actor);
    return page;
  });
  invalidate(tags.pages(storeId), tags.menus(storeId));
  return saved;
}

export async function deletePage(storeId: string, id: string, actor: ActorInput = null) {
  const page = await db.page.findFirst({ where: { id, storeId }, select: { id: true, title: true } });
  if (!page) throw new UserError("Page not found");
  await db.$transaction(async (tx) => {
    await tx.page.delete({ where: { id } });
    await logContentEvent(tx, storeId, "page_deleted", `${actorLabel(actor) ?? "Someone"} deleted the page “${page.title}”`, actor);
  });
  invalidate(tags.pages(storeId), tags.menus(storeId));
  return { title: page.title };
}

// ───────────────────────── blogs ─────────────────────────

export async function listBlogs(storeId: string) {
  const blogs = await db.blog.findMany({ where: { storeId }, orderBy: { title: "asc" }, include: { _count: { select: { articles: true } } } });
  return blogs.map((b) => ({ id: b.id, title: b.title, handle: b.handle, commentPolicy: b.commentPolicy, articles: b._count.articles, updatedAt: b.updatedAt }));
}

export const getBlog = (storeId: string, id: string) => db.blog.findFirst({ where: { id, storeId } });

export async function saveBlog(storeId: string, blogId: string | null, raw: BlogInput | unknown, actor: ActorInput = null) {
  const input = blogInputSchema.parse(raw);
  const saved = await db.$transaction(async (tx) => {
    if (blogId && !(await tx.blog.findFirst({ where: { id: blogId, storeId }, select: { id: true } }))) throw new UserError("Blog not found");
    const handle = await uniqueHandle(tx, toHandle(input.handle || input.title), blogId, async (candidate, exclude) =>
      Boolean(await tx.blog.findFirst({ where: { storeId, handle: candidate, ...(exclude ? { id: { not: exclude } } : {}) }, select: { id: true } })),
    );
    const data = { title: input.title, handle, commentPolicy: input.commentPolicy, seoTitle: input.seoTitle, seoDescription: input.seoDescription };
    const blog = blogId ? await tx.blog.update({ where: { id: blogId }, data }) : await tx.blog.create({ data: { storeId, ...data } });
    await logContentEvent(tx, storeId, blogId ? "blog_updated" : "blog_created", `${actorLabel(actor) ?? "Someone"} ${blogId ? "updated" : "created"} the blog “${blog.title}”`, actor);
    return blog;
  });
  invalidate(tags.blogs(storeId), tags.menus(storeId));
  return saved;
}

/** Delete a blog. Its posts go with it, so the caller confirms with the number first. */
export async function deleteBlog(storeId: string, id: string, actor: ActorInput = null) {
  const blog = await db.blog.findFirst({ where: { id, storeId }, select: { id: true, title: true, _count: { select: { articles: true } } } });
  if (!blog) throw new UserError("Blog not found");
  await db.$transaction(async (tx) => {
    await tx.blog.delete({ where: { id } });
    await logContentEvent(tx, storeId, "blog_deleted", `${actorLabel(actor) ?? "Someone"} deleted the blog “${blog.title}” and its ${blog._count.articles} post(s)`, actor);
  });
  invalidate(tags.blogs(storeId), tags.menus(storeId));
  return { title: blog.title, articles: blog._count.articles };
}

// ───────────────────────── blog posts ─────────────────────────

export async function listArticles(storeId: string, opts: { q?: string; blogId?: string; page?: number; status?: "all" | "published" | "draft" } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const q = opts.q?.trim();
  const where: Prisma.ArticleWhereInput = {
    storeId,
    ...(opts.blogId ? { blogId: opts.blogId } : {}),
    ...(opts.status === "published" ? { isPublished: true } : opts.status === "draft" ? { isPublished: false } : {}),
    ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { handle: { contains: q, mode: "insensitive" } }, { tags: { has: q } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.article.count({ where }),
    db.article.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { id: true, title: true, handle: true, isPublished: true, publishedAt: true, authorName: true, updatedAt: true, blog: { select: { id: true, title: true, handle: true } } },
    }),
  ]);
  return { total, page, pageSize: PAGE_SIZE, rows };
}

export const getArticle = (storeId: string, id: string) => db.article.findFirst({ where: { id, storeId }, include: { image: { select: { id: true, url: true, alt: true } } } });

export async function saveArticle(storeId: string, articleId: string | null, raw: ArticleInput | unknown, actor: ActorInput = null) {
  const input = articleInputSchema.parse(raw);
  const saved = await db.$transaction(async (tx) => {
    const blog = await tx.blog.findFirst({ where: { id: input.blogId, storeId }, select: { id: true } });
    if (!blog) throw new UserError("Choose one of this store's blogs");
    if (articleId && !(await tx.article.findFirst({ where: { id: articleId, storeId }, select: { id: true } }))) throw new UserError("Blog post not found");
    const handle = await uniqueHandle(tx, toHandle(input.handle || input.title), articleId, async (candidate, exclude) =>
      Boolean(await tx.article.findFirst({ where: { blogId: blog.id, handle: candidate, ...(exclude ? { id: { not: exclude } } : {}) }, select: { id: true } })),
    );
    const image = input.imageFileId ? await tx.mediaFile.findFirst({ where: { id: input.imageFileId, storeId }, select: { id: true } }) : null;
    const before = articleId ? await tx.article.findUniqueOrThrow({ where: { id: articleId }, select: { publishedAt: true } }) : null;
    const data = {
      blogId: blog.id,
      title: input.title,
      handle,
      body: sanitizeRichText(input.body),
      summary: input.summary,
      authorName: input.authorName,
      authorUserId: actorUserId(actor),
      imageFileId: image?.id ?? null,
      isPublished: input.isPublished,
      // a post keeps the date it was first published, or the one the merchant picked
      publishedAt: input.isPublished ? (input.publishedAt ?? before?.publishedAt ?? new Date()) : (input.publishedAt ?? null),
      tags: [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))],
      templateSuffix: input.templateSuffix,
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
    };
    const article = articleId ? await tx.article.update({ where: { id: articleId }, data }) : await tx.article.create({ data: { storeId, ...data } });
    await logContentEvent(tx, storeId, articleId ? "article_updated" : "article_created", `${actorLabel(actor) ?? "Someone"} ${articleId ? "updated" : "created"} the blog post “${article.title}”`, actor);
    return article;
  });
  invalidate(tags.blogs(storeId), tags.menus(storeId));
  return saved;
}

export async function deleteArticle(storeId: string, id: string, actor: ActorInput = null) {
  const article = await db.article.findFirst({ where: { id, storeId }, select: { id: true, title: true } });
  if (!article) throw new UserError("Blog post not found");
  await db.$transaction(async (tx) => {
    await tx.article.delete({ where: { id } });
    await logContentEvent(tx, storeId, "article_deleted", `${actorLabel(actor) ?? "Someone"} deleted the blog post “${article.title}”`, actor);
  });
  invalidate(tags.blogs(storeId), tags.menus(storeId));
  return { title: article.title };
}

/** Tags used by this store's posts, for the tag input's suggestions. */
export async function articleTagSuggestions(storeId: string) {
  const rows = await db.article.findMany({ where: { storeId }, select: { tags: true }, take: 500 });
  return [...new Set(rows.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b)).slice(0, 100);
}

// ───────────────────────── URL redirects ─────────────────────────

export async function listRedirects(storeId: string, opts: { q?: string; page?: number } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const q = opts.q?.trim();
  const where: Prisma.UrlRedirectWhereInput = { storeId, ...(q ? { OR: [{ path: { contains: q, mode: "insensitive" } }, { target: { contains: q, mode: "insensitive" } }] } : {}) };
  const [total, rows] = await Promise.all([
    db.urlRedirect.count({ where }),
    db.urlRedirect.findMany({ where, orderBy: [{ path: "asc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
  ]);
  return { total, page, pageSize: PAGE_SIZE, rows };
}

export async function saveRedirect(storeId: string, redirectId: string | null, raw: RedirectInput | unknown, actor: ActorInput = null) {
  const input = redirectInputSchema.parse(raw);
  const clash = await db.urlRedirect.findFirst({ where: { storeId, path: input.path, ...(redirectId ? { id: { not: redirectId } } : {}) }, select: { id: true } });
  if (clash) throw new UserError(`A redirect for ${input.path} already exists`);
  const saved = redirectId
    ? await db.urlRedirect.update({ where: { id: redirectId }, data: { path: input.path, target: input.target } })
    : await db.urlRedirect.create({ data: { storeId, path: input.path, target: input.target } });
  await db.event.create({
    data: { storeId, subjectType: "STORE", subjectId: storeId, action: "redirect_saved", message: `${actorLabel(actor) ?? "Someone"} pointed ${input.path} at ${input.target}`, ...actorEventColumns(actor) },
  });
  invalidate(tags.redirects(storeId));
  return saved;
}

export async function deleteRedirects(storeId: string, ids: string[]) {
  const { count } = await db.urlRedirect.deleteMany({ where: { storeId, id: { in: ids.slice(0, 200) } } });
  if (count) invalidate(tags.redirects(storeId));
  return { count };
}
