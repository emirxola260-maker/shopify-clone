"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, TagInput } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { uploadFile } from "@/components/admin/media-uploader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toHandle } from "@/lib/handle";
import { deleteArticleAction, saveArticleAction } from "./actions";

export type ArticleFormValues = {
  blogId: string;
  title: string;
  handle: string;
  body: string;
  summary: string;
  authorName: string;
  imageFileId: string | null;
  isPublished: boolean;
  tags: string[];
  seoTitle: string;
  seoDescription: string;
};

/** Write a blog post: content, its blog, a featured image, tags and when it goes live. */
export function ArticleForm({
  handle,
  articleId,
  initial,
  initialImageUrl,
  blogs,
  tagSuggestions,
  storefrontBase,
  canWrite,
}: {
  handle: string;
  articleId: string | null;
  initial: ArticleFormValues;
  initialImageUrl: string | null;
  blogs: { id: string; title: string; handle: string }[];
  tagSuggestions: string[];
  storefrontBase: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [imageUrl, setImageUrl] = useState(initialImageUrl);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, start] = useTransition();
  const imageInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const summaryId = useId();
  const authorId = useId();
  const handleId = useId();
  const blogId = useId();
  const base = `/store/${handle}/online-store/blogs`;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = <K extends keyof ArticleFormValues>(key: K, value: ArticleFormValues[K]) => setForm((f) => ({ ...f, [key]: value }));
  const blog = blogs.find((b) => b.id === saved.blogId) ?? blogs[0];
  const url = blog ? `${storefrontBase}/blogs/${blog.handle}/${saved.handle || toHandle(saved.title)}` : storefrontBase;

  const save = () =>
    start(async () => {
      const res = await saveArticleAction(handle, articleId, { ...form, handle: form.handle || toHandle(form.title), publishedAt: null, templateSuffix: null });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      const next = { ...form, handle: res.data.handle };
      setForm(next);
      setSaved(next);
      toast.success(articleId ? "Blog post saved" : "Blog post created");
      if (articleId) router.refresh();
      else router.push(`${base}/${res.data.id}`);
    });

  const remove = () =>
    start(async () => {
      if (!articleId) return;
      const res = await deleteArticleAction(handle, articleId);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.title}” deleted`);
      router.push(base);
    });

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={articleId ? form.title || "Blog post" : "Add blog post"}
        backHref={base}
        actions={
          canWrite && articleId ? (
            <>
              {saved.isPublished && (
                <Button asChild variant="outline">
                  <a href={url} target="_blank" rel="noreferrer">
                    View <ExternalLink className="size-4" aria-hidden />
                  </a>
                </Button>
              )}
              <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={saving} onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-4">
            <Card>
              <div className="space-y-4">
                <Field label="Title" htmlFor={titleId} error={errors.title?.[0] ?? null}>
                  <Input id={titleId} value={form.title} maxLength={255} disabled={!canWrite || saving} onChange={(e) => set("title", e.target.value)} />
                </Field>
                <Field label="Content" error={errors.body?.[0] ?? null}>
                  <div className="rounded-lg border border-[var(--p-border)]">
                    <RichTextEditor value={form.body} onChange={(html) => set("body", html)} ariaLabel="Content" minHeight={320} />
                  </div>
                </Field>
                <Field label="Excerpt" htmlFor={summaryId} help="Shown in the blog list. Left empty, the start of the post is used." error={errors.summary?.[0] ?? null}>
                  <Textarea id={summaryId} rows={2} value={form.summary} maxLength={1000} disabled={!canWrite || saving} onChange={(e) => set("summary", e.target.value)} />
                </Field>
              </div>
            </Card>

            <Card title="Search engine listing">
              <div className="space-y-3">
                <Field label="Page title" error={errors.seoTitle?.[0] ?? null}>
                  <Input value={form.seoTitle} maxLength={70} aria-label="Page title" disabled={!canWrite || saving} onChange={(e) => set("seoTitle", e.target.value)} />
                </Field>
                <Field label="Description" error={errors.seoDescription?.[0] ?? null}>
                  <Textarea rows={2} value={form.seoDescription} maxLength={320} aria-label="Description" disabled={!canWrite || saving} onChange={(e) => set("seoDescription", e.target.value)} />
                </Field>
                <Field label="URL handle" htmlFor={handleId} error={errors.handle?.[0] ?? null} help={blog ? `${storefrontBase}/blogs/${blog.handle}/${form.handle || toHandle(form.title) || "…"}` : undefined}>
                  <Input id={handleId} value={form.handle} maxLength={255} disabled={!canWrite || saving} onChange={(e) => set("handle", e.target.value.toLowerCase())} />
                </Field>
              </div>
            </Card>
          </div>

          <aside className="min-w-0 space-y-4 self-start" aria-label="Blog post settings">
            <Card title="Visibility">
              <fieldset className="space-y-2" disabled={!canWrite || saving}>
                <legend className="sr-only">Visibility</legend>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="article-visibility" className="size-4 accent-[var(--p-primary)]" checked={form.isPublished} onChange={() => set("isPublished", true)} />
                  Visible
                </label>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="article-visibility" className="size-4 accent-[var(--p-primary)]" checked={!form.isPublished} onChange={() => set("isPublished", false)} />
                  Hidden
                </label>
              </fieldset>
            </Card>

            <Card title="Blog">
              <Field htmlFor={blogId} error={errors.blogId?.[0] ?? null}>
                <select
                  id={blogId}
                  aria-label="Blog"
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] disabled:opacity-50"
                  value={form.blogId}
                  disabled={!canWrite || saving}
                  onChange={(e) => set("blogId", e.target.value)}
                >
                  {blogs.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>
              </Field>
            </Card>

            <Card title="Featured image">
              <input
                ref={imageInput}
                type="file"
                accept="image/*"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try {
                    const media = await uploadFile(handle, file);
                    set("imageFileId", media.id);
                    setImageUrl(media.url);
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Upload failed");
                  }
                }}
              />
              {imageUrl && form.imageFileId ? (
                <div className="space-y-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={imageUrl} alt="" className="aspect-video w-full rounded-lg object-cover" />
                  {canWrite && (
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => imageInput.current?.click()}>
                        Change
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => set("imageFileId", null)}>
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                canWrite && (
                  <button type="button" onClick={() => imageInput.current?.click()} className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-[var(--p-border-strong)] py-6 text-[13px] hover:bg-[var(--p-surface-hover)]">
                    <span className="rounded-md border border-[var(--p-border-strong)] bg-white px-3 py-1 font-medium">Add image</span>
                  </button>
                )
              )}
            </Card>

            <Card title="Author">
              <Field htmlFor={authorId} error={errors.authorName?.[0] ?? null}>
                <Input id={authorId} aria-label="Author" value={form.authorName} maxLength={255} disabled={!canWrite || saving} onChange={(e) => set("authorName", e.target.value)} />
              </Field>
            </Card>

            <Card title="Tags">
              <TagInput value={form.tags} onChange={(tags) => set("tags", tags)} suggestions={tagSuggestions} ariaLabel="Tags" />
            </Card>

            {canWrite && !articleId && (
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => router.push(base)}>
                  Cancel
                </Button>
                <Button type="button" disabled={saving} onClick={save}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              </div>
            )}
          </aside>
        </div>
      </AdminPage>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !o && !saving && setConfirmDelete(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{form.title}”?</AlertDialogTitle>
            <AlertDialogDescription>The post is removed from your store. This can&apos;t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={saving}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {saving ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
