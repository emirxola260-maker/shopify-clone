import * as z from "zod";

/** Input shapes of the online-store content actions (pages, blogs, blog posts, redirects). */

const handleField = z
  .string()
  .trim()
  .max(255)
  .transform((v) => v.toLowerCase())
  .refine((v) => v === "" || /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(v), "Use lower-case letters, numbers and hyphens");

const seo = {
  seoTitle: z
    .string()
    .trim()
    .max(70, "Search engine titles are cut off after about 70 characters")
    .nullish()
    .transform((v) => v || null),
  seoDescription: z
    .string()
    .trim()
    .max(320, "Search engine descriptions are cut off after about 320 characters")
    .nullish()
    .transform((v) => v || null),
};

export const pageInputSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(255, "Use 255 characters or fewer"),
  handle: handleField,
  body: z.string().max(500_000, "This page is too long"),
  isPublished: z.boolean().default(true),
  templateSuffix: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => v || null),
  ...seo,
});
export type PageInput = z.infer<typeof pageInputSchema>;

export const blogInputSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(255, "Use 255 characters or fewer"),
  handle: handleField,
  commentPolicy: z.enum(["CLOSED", "MODERATED", "AUTO_PUBLISHED"]).default("CLOSED"),
  ...seo,
});
export type BlogInput = z.infer<typeof blogInputSchema>;

/** What `Blog.commentPolicy` can hold. The column and this enum keep all three values; see below. */
export type BlogCommentPolicy = BlogInput["commentPolicy"];

/**
 * What the blogs screen offers, and the only value it can write.
 *
 * Comments are not built: no post shows a comment form, nothing is ever submitted, stored, moderated
 * or published. So the screen may not offer "approved first" or "appear right away" — a merchant who
 * picked one got silence and no way to tell that from a working setting.
 *
 * The schema above still takes all three, deliberately, and that is why this is a list and not a
 * boolean: a blog whose row already holds MODERATED saves unchanged (the form sends back whatever it
 * was given), and the day comments are built this list grows its other two entries back.
 */
export const BLOG_COMMENT_POLICIES: readonly { value: BlogCommentPolicy; label: string }[] = [{ value: "CLOSED", label: "Comments are off" }];

export const articleInputSchema = z.object({
  blogId: z.string().trim().min(1, "Choose a blog").max(64),
  title: z.string().trim().min(1, "Title is required").max(255, "Use 255 characters or fewer"),
  handle: handleField,
  body: z.string().max(500_000, "This blog post is too long"),
  summary: z
    .string()
    .trim()
    .max(1000, "Use 1000 characters or fewer")
    .nullish()
    .transform((v) => v || null),
  authorName: z.string().trim().min(1, "Author is required").max(255),
  imageFileId: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => v || null),
  isPublished: z.boolean().default(false),
  publishedAt: z.coerce.date().nullish(),
  tags: z.array(z.string().trim().max(64)).max(50).default([]),
  templateSuffix: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => v || null),
  ...seo,
});
export type ArticleInput = z.infer<typeof articleInputSchema>;

/** A path on this store ("/old-page"), stored lower case without its query or fragment. */
export const redirectPathSchema = z
  .string()
  .trim()
  .min(1, "Enter the old path")
  .max(512)
  .transform((v) => {
    const path = v.split(/[?#]/)[0].toLowerCase();
    return path.startsWith("/") ? path : `/${path}`;
  })
  .refine((v) => /^\/\S*$/.test(v) && !v.startsWith("//") && v !== "/", "Enter a path like /old-page");

/** Where a redirect goes: a path on this store, or an http(s) address somewhere else. */
export const redirectTargetSchema = z
  .string()
  .trim()
  .min(1, "Enter where it should go")
  .max(2048)
  .refine((v) => (v.startsWith("/") ? /^\/(?!\/)\S*$/.test(v) : /^https?:\/\/\S+$/i.test(v)), "Enter a path like /new-page or a full https:// address");

export const redirectInputSchema = z.object({ path: redirectPathSchema, target: redirectTargetSchema }).refine((v) => v.path !== v.target.toLowerCase(), {
  message: "A redirect can't point at itself",
  path: ["target"],
});
export type RedirectInput = z.infer<typeof redirectInputSchema>;
