import { describe, expect, it } from "vitest";
import { BLOG_COMMENT_POLICIES, articleInputSchema, blogInputSchema, pageInputSchema, redirectInputSchema } from "@/lib/schemas/content";

/** What the online-store content forms accept, and what they turn it into. */

const page = (over: Record<string, unknown> = {}) => pageInputSchema.safeParse({ title: "About us", handle: "", body: "<p>Hi</p>", ...over });
const redirect = (path: string, target: string) => redirectInputSchema.safeParse({ path, target });

describe("page input", () => {
  it("keeps an empty handle for the service to derive from the title", () => {
    const parsed = page();
    expect(parsed.success && parsed.data.handle).toBe("");
  });
  it("lower-cases a handle and rejects one with spaces", () => {
    const parsed = page({ handle: "About-Us" });
    expect(parsed.success && parsed.data.handle).toBe("about-us");
    expect(page({ handle: "about us" }).success).toBe(false);
  });
  it("needs a title", () => {
    expect(page({ title: "  " }).success).toBe(false);
  });
  it("turns empty SEO fields into null", () => {
    const parsed = page({ seoTitle: "   ", seoDescription: "" });
    expect(parsed.success && parsed.data.seoTitle).toBeNull();
    expect(parsed.success && parsed.data.seoDescription).toBeNull();
  });
  it("refuses an SEO title longer than search results show", () => {
    expect(page({ seoTitle: "x".repeat(71) }).success).toBe(false);
  });
});

describe("blog input", () => {
  it("defaults to comments being off", () => {
    const parsed = blogInputSchema.safeParse({ title: "News", handle: "" });
    expect(parsed.success && parsed.data.commentPolicy).toBe("CLOSED");
  });
  it("only takes the three comment policies", () => {
    expect(blogInputSchema.safeParse({ title: "News", handle: "", commentPolicy: "SOMETIMES" }).success).toBe(false);
  });

  /**
   * The form offers one policy and the schema takes three, on purpose: nothing on the storefront ever
   * shows a comment, so the admin may not offer "approved first" or "appear right away" — while a blog
   * whose row already holds one of them must still save without losing it.
   */
  it("offers comments off and nothing else, because no comment is ever shown", () => {
    expect(BLOG_COMMENT_POLICIES.map((c) => c.value)).toEqual(["CLOSED"]);
  });
  it("still parses a policy the form no longer offers, so a row written before round-trips", () => {
    const parsed = blogInputSchema.safeParse({ title: "News", handle: "", commentPolicy: "MODERATED" });
    expect(parsed.success && parsed.data.commentPolicy).toBe("MODERATED");
  });
});

describe("blog post input", () => {
  const article = (over: Record<string, unknown> = {}) =>
    articleInputSchema.safeParse({ blogId: "blog_1", title: "Hello", handle: "", body: "<p>Hi</p>", authorName: "Sam", ...over });

  it("defaults to hidden with no tags", () => {
    const parsed = article();
    expect(parsed.success && parsed.data.isPublished).toBe(false);
    expect(parsed.success && parsed.data.tags).toEqual([]);
  });
  it("needs a blog and an author", () => {
    expect(article({ blogId: "" }).success).toBe(false);
    expect(article({ authorName: " " }).success).toBe(false);
  });
  it("reads a publish date", () => {
    const parsed = article({ isPublished: true, publishedAt: "2026-03-04T10:00:00.000Z" });
    expect(parsed.success && parsed.data.publishedAt?.toISOString()).toBe("2026-03-04T10:00:00.000Z");
  });
  it("stops at 50 tags", () => {
    expect(article({ tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }).success).toBe(false);
  });
});

describe("redirect input", () => {
  it("normalises the old path: leading slash, lower case, no query", () => {
    const parsed = redirect("Old-Page?utm_source=mail", "/new-page");
    expect(parsed.success && parsed.data.path).toBe("/old-page");
  });
  it("takes a path or a full address as the target", () => {
    expect(redirect("/old", "/new").success).toBe(true);
    expect(redirect("/old", "https://example.com/new").success).toBe(true);
  });
  it("refuses a target that is neither", () => {
    expect(redirect("/old", "new-page").success).toBe(false);
    expect(redirect("/old", "//evil.example.com").success).toBe(false);
    expect(redirect("/old", "/new page").success).toBe(false);
  });
  it("refuses the home page and a redirect to itself", () => {
    expect(redirect("/", "/new").success).toBe(false);
    expect(redirect("/Loop", "/loop").success).toBe(false);
  });
});
