import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The online-store CMS against a real database: handles that don't collide, a post that keeps the
 * day it was first published, and what each store can reach. The storefront's own "use cache"
 * queries are only callable from Next, so what a shopper sees is checked in the E2E suite
 * (tests/e2e/online-store-content.spec.ts); here we read the rows those queries read.
 */

import { db } from "@/server/db";
import { deleteArticle, deleteBlog, deleteRedirects, listArticles, listRedirects, saveArticle, saveBlog, savePage, saveRedirect } from "@/server/modules/content";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
// no staff row in the test store: the service logs these events as "Someone"
const ACTOR = null;

/** The rows the storefront serves: published only, a post found through its blog's handle. */
const livePage = (handle: string) => db.page.findFirst({ where: { storeId: storeId(), handle, isPublished: true } });
const liveArticle = (blogHandle: string, handle: string) =>
  db.article.findFirst({ where: { storeId: storeId(), handle, isPublished: true, blog: { handle: blogHandle } } });

beforeAll(async () => {
  ctx = await createTestStore("Content");
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("pages", () => {
  it("derives a handle from the title and keeps handles unique", async () => {
    const first = await savePage(storeId(), null, { title: "About us", handle: "", body: "<p>Hello</p>", isPublished: true });
    const second = await savePage(storeId(), null, { title: "About Us", handle: "", body: "<p>Again</p>", isPublished: true });
    expect(first.handle).toBe("about-us");
    // the same suffix scheme products use (handle-2, handle-3, …)
    expect(second.handle).toBe("about-us-2");
  });

  it("strips scripts out of the body", async () => {
    const page = await savePage(storeId(), null, { title: "Risky", handle: "", body: `<p>Fine</p><script>alert(1)</script>`, isPublished: true });
    expect(page.body).toContain("Fine");
    expect(page.body).not.toContain("script");
  });

  it("keeps an unpublished page off the storefront", async () => {
    const page = await savePage(storeId(), null, { title: "Draft page", handle: "draft-page", body: "<p>Soon</p>", isPublished: false });
    expect(await livePage("draft-page")).toBeNull();
    await savePage(storeId(), page.id, { title: "Draft page", handle: "draft-page", body: "<p>Soon</p>", isPublished: true });
    expect((await livePage("draft-page"))?.title).toBe("Draft page");
  });
});

describe("blogs and posts", () => {
  it("keeps the first publish date when a post is edited again", async () => {
    const blog = await saveBlog(storeId(), null, { title: "News", handle: "" }, ACTOR);
    const published = await saveArticle(
      storeId(),
      null,
      { blogId: blog.id, title: "Launch day", handle: "", body: "<p>We are open</p>", authorName: "Sam", isPublished: true, tags: ["news"] },
      ACTOR,
    );
    expect(published.publishedAt).not.toBeNull();
    const first = published.publishedAt!;

    const edited = await saveArticle(
      storeId(),
      published.id,
      { blogId: blog.id, title: "Launch day", handle: published.handle, body: "<p>We are open!</p>", authorName: "Sam", isPublished: true, tags: ["news"] },
      ACTOR,
    );
    expect(edited.publishedAt?.toISOString()).toBe(first.toISOString());
  });

  it("scopes post handles to their blog, so two blogs can both have /hello", async () => {
    const a = await saveBlog(storeId(), null, { title: "Guides", handle: "" });
    const b = await saveBlog(storeId(), null, { title: "Studio", handle: "" });
    const first = await saveArticle(storeId(), null, { blogId: a.id, title: "Hello", handle: "", body: "<p>1</p>", authorName: "Sam", isPublished: true, tags: [] });
    const second = await saveArticle(storeId(), null, { blogId: b.id, title: "Hello", handle: "", body: "<p>2</p>", authorName: "Sam", isPublished: true, tags: [] });
    expect(first.handle).toBe("hello");
    expect(second.handle).toBe("hello");
    expect((await liveArticle("guides", "hello"))?.body).toContain("1");
    expect((await liveArticle("studio", "hello"))?.body).toContain("2");
  });

  it("lists a blog's posts by visibility and by tag", async () => {
    const blog = await saveBlog(storeId(), null, { title: "Journal", handle: "journal" });
    await saveArticle(storeId(), null, { blogId: blog.id, title: "Spring", handle: "", body: "<p>s</p>", authorName: "Sam", isPublished: true, tags: ["seasonal", "studio"] });
    await saveArticle(storeId(), null, { blogId: blog.id, title: "Autumn", handle: "", body: "<p>a</p>", authorName: "Sam", isPublished: true, tags: ["seasonal"] });
    await saveArticle(storeId(), null, { blogId: blog.id, title: "Unfinished", handle: "", body: "<p>u</p>", authorName: "Sam", isPublished: false, tags: [] });

    const live = await listArticles(storeId(), { blogId: blog.id, status: "published" });
    expect(live.rows.map((r) => r.title).sort()).toEqual(["Autumn", "Spring"]);

    const drafts = await listArticles(storeId(), { blogId: blog.id, status: "draft" });
    expect(drafts.rows.map((r) => r.title)).toEqual(["Unfinished"]);

    const tagged = await listArticles(storeId(), { blogId: blog.id, q: "studio" });
    expect(tagged.rows.map((r) => r.title)).toEqual(["Spring"]);
  });

  it("drops duplicate tags", async () => {
    const blog = await saveBlog(storeId(), null, { title: "Tags", handle: "tags" });
    const post = await saveArticle(storeId(), null, { blogId: blog.id, title: "Tagged", handle: "", body: "<p>t</p>", authorName: "Sam", isPublished: true, tags: ["news", " news ", "studio"] });
    expect(post.tags).toEqual(["news", "studio"]);
  });

  it("deletes a blog with its posts", async () => {
    const blog = await saveBlog(storeId(), null, { title: "Temporary", handle: "temporary" });
    const article = await saveArticle(storeId(), null, { blogId: blog.id, title: "Bye", handle: "", body: "<p>b</p>", authorName: "Sam", isPublished: true, tags: [] });
    expect(await deleteBlog(storeId(), blog.id, ACTOR)).toEqual({ title: "Temporary", articles: 1 });
    expect(await db.article.findUnique({ where: { id: article.id } })).toBeNull();
  });

  it("deletes one post", async () => {
    const blog = await saveBlog(storeId(), null, { title: "Shortlived", handle: "shortlived" });
    const article = await saveArticle(storeId(), null, { blogId: blog.id, title: "Now you see me", handle: "", body: "<p>x</p>", authorName: "Sam", isPublished: true, tags: [] });
    expect(await liveArticle("shortlived", article.handle)).not.toBeNull();
    expect(await deleteArticle(storeId(), article.id, ACTOR)).toEqual({ title: "Now you see me" });
    expect(await liveArticle("shortlived", article.handle)).toBeNull();
  });

  it("refuses to put a post in another store's blog", async () => {
    const other = await createTestStore("Other");
    const theirBlog = await saveBlog(other.store.id, null, { title: "Theirs", handle: "" });
    await expect(
      saveArticle(storeId(), null, { blogId: theirBlog.id, title: "Sneaky", handle: "", body: "<p>x</p>", authorName: "Sam", isPublished: true, tags: [] }),
    ).rejects.toThrow(/this store's blogs/);
    await other.cleanup();
  });
});

describe("redirects", () => {
  it("stores the path lower case without its query", async () => {
    const saved = await saveRedirect(storeId(), null, { path: "/Old-Mug?ref=mail", target: "/products/mug" }, ACTOR);
    expect(saved.path).toBe("/old-mug");
    expect(saved.target).toBe("/products/mug");
  });

  it("refuses a second redirect for the same path", async () => {
    await saveRedirect(storeId(), null, { path: "/twice", target: "/a" });
    await expect(saveRedirect(storeId(), null, { path: "/twice", target: "/b" })).rejects.toThrow(/already exists/);
  });

  it("deletes the ones it is given, and nothing from another store", async () => {
    const other = await createTestStore("Other redirects");
    const theirs = await saveRedirect(other.store.id, null, { path: "/theirs", target: "/home" });
    const gone = await saveRedirect(storeId(), null, { path: "/gone", target: "/home" });
    expect(await deleteRedirects(storeId(), [gone.id, theirs.id])).toEqual({ count: 1 });
    expect((await listRedirects(storeId())).rows.some((r) => r.path === "/gone")).toBe(false);
    expect(await db.urlRedirect.findUnique({ where: { id: theirs.id } })).not.toBeNull();
    await other.cleanup();
  });
});
