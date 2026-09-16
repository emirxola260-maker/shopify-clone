"use server";

import * as z from "zod";
import { deleteArticle, deleteBlog, saveArticle, saveBlog } from "@/server/modules/content";
import { articleInputSchema, blogInputSchema } from "@/lib/schemas/content";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { contentAction, contentWriter } from "../_lib/content-action";

/** Online Store › Blog posts and the blogs they live in. Every action re-checks content:write. */

const idSchema = z.string().trim().min(1).max(64);

export async function saveArticleAction(handle: string, articleId: unknown, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const id = articleId === null || articleId === undefined ? null : idSchema.safeParse(articleId);
  if (id && !id.success) return fail("Blog post not found");
  const parsed = parseInput(articleInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    const article = await saveArticle(store.id, id ? id.data : null, parsed.data, { id: session.user.id, name: session.user.name });
    return { id: article.id, handle: article.handle };
  });
}

export async function deleteArticleAction(handle: string, articleId: unknown): Promise<ActionResult<{ title: string }>> {
  const id = idSchema.safeParse(articleId);
  if (!id.success) return fail("Blog post not found");
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    return deleteArticle(store.id, id.data, { id: session.user.id, name: session.user.name });
  });
}

export async function saveBlogAction(handle: string, blogId: unknown, raw: unknown): Promise<ActionResult<{ id: string; title: string }>> {
  const id = blogId === null || blogId === undefined ? null : idSchema.safeParse(blogId);
  if (id && !id.success) return fail("Blog not found");
  const parsed = parseInput(blogInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    const blog = await saveBlog(store.id, id ? id.data : null, parsed.data, { id: session.user.id, name: session.user.name });
    return { id: blog.id, title: blog.title };
  });
}

export async function deleteBlogAction(handle: string, blogId: unknown): Promise<ActionResult<{ title: string; articles: number }>> {
  const id = idSchema.safeParse(blogId);
  if (!id.success) return fail("Blog not found");
  return contentAction(async () => {
    const { store, session } = await contentWriter(handle);
    return deleteBlog(store.id, id.data, { id: session.user.id, name: session.user.name });
  });
}
