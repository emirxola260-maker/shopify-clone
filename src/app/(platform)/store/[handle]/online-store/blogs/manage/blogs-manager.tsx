"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card, EmptyState } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toHandle } from "@/lib/handle";
import { BLOG_COMMENT_POLICIES, type BlogCommentPolicy } from "@/lib/schemas/content";
import { deleteBlogAction, saveBlogAction } from "../actions";

export type BlogRow = { id: string; title: string; handle: string; commentPolicy: BlogCommentPolicy; articles: number; seoTitle: string; seoDescription: string };

/** Comments are not built, so this store's answer is "off" whatever the row holds — say that, don't guess a label. */
const commentLabel = (policy: BlogCommentPolicy) => BLOG_COMMENT_POLICIES.find((c) => c.value === policy)?.label ?? "Comments are off";

/** The select needs a value it actually offers; the policy in state is left alone, so a save keeps it. */
const offeredPolicy = (policy: BlogCommentPolicy): BlogCommentPolicy => (BLOG_COMMENT_POLICIES.some((c) => c.value === policy) ? policy : "CLOSED");

const COMMENTS_NOT_AVAILABLE = "Comments aren’t available yet: a post never shows a comment form, so nothing is collected, moderated or published.";

const blank = (): BlogRow => ({ id: "", title: "", handle: "", commentPolicy: "CLOSED", articles: 0, seoTitle: "", seoDescription: "" });

/** The blogs a store writes in: create them, rename them, choose what happens to comments. */
export function BlogsManager({ handle, blogs, storefrontBase, canWrite, openNew }: { handle: string; blogs: BlogRow[]; storefrontBase: string; canWrite: boolean; openNew: boolean }) {
  const router = useRouter();
  // ?new=1 (from "Add blog post" with no blog yet) opens the create dialog straight away
  const [editing, setEditing] = useState<BlogRow | null>(openNew && canWrite ? blank() : null);
  const [removing, setRemoving] = useState<BlogRow | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, start] = useTransition();
  const base = `/store/${handle}/online-store/blogs`;

  const close = () => {
    if (busy) return;
    setEditing(null);
    setErrors({});
  };

  const save = () => {
    if (!editing) return;
    start(async () => {
      const res = await saveBlogAction(handle, editing.id || null, {
        title: editing.title,
        handle: editing.handle || toHandle(editing.title),
        commentPolicy: editing.commentPolicy,
        seoTitle: editing.seoTitle,
        seoDescription: editing.seoDescription,
      });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      toast.success(editing.id ? "Blog saved" : `Blog “${res.data.title}” created`);
      setEditing(null);
      setErrors({});
      router.refresh();
    });
  };

  const remove = () => {
    if (!removing) return;
    start(async () => {
      const res = await deleteBlogAction(handle, removing.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.title}” deleted`);
      setRemoving(null);
      router.refresh();
    });
  };

  return (
    <>
      {blogs.length === 0 ? (
        <Card padded={false}>
          <EmptyState heading="No blogs yet" action={canWrite ? <Button onClick={() => setEditing(blank())}>Create blog</Button> : undefined}>
            A blog holds your posts. Most stores need one — call it News, Journal, or whatever suits your store.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          <table className="w-full text-[13px]" aria-label="Blogs">
            <thead className="text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="px-4 py-2 font-medium">Title</th>
                <th className="px-4 py-2 font-medium">Comments</th>
                <th className="px-4 py-2 font-medium">Posts</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {blogs.map((blog) => (
                <tr key={blog.id} className="border-t border-[var(--p-border)]">
                  <td className="px-4 py-2">
                    <span className="font-medium">{blog.title}</span>
                    <span className="block text-xs text-[var(--p-text-subdued)]">
                      {storefrontBase.replace(/^https?:\/\//, "")}/blogs/{blog.handle}
                    </span>
                  </td>
                  <td className="px-4 py-2">{commentLabel(blog.commentPolicy)}</td>
                  <td className="px-4 py-2">
                    <Link href={`${base}?blog=${blog.id}`} className="text-[var(--p-link)] hover:underline">
                      {blog.articles}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {canWrite && (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => setEditing(blog)}>
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" onClick={() => setRemoving(blog)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-[var(--p-border)] px-4 py-2 text-xs text-[var(--p-text-subdued)]">{COMMENTS_NOT_AVAILABLE}</p>
        </Card>
      )}

      <Dialog open={editing !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit blog" : "Create blog"}</DialogTitle>
            <DialogDescription>Posts in this blog share its address.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <Field label="Title" error={errors.title?.[0] ?? null}>
                <Input
                  value={editing.title}
                  aria-label="Title"
                  maxLength={255}
                  disabled={busy}
                  autoFocus
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                />
              </Field>
              <Field label="URL handle" error={errors.handle?.[0] ?? null} help={`${storefrontBase}/blogs/${editing.handle || toHandle(editing.title) || "…"}`}>
                <Input value={editing.handle} aria-label="URL handle" maxLength={255} disabled={busy} onChange={(e) => setEditing({ ...editing, handle: e.target.value.toLowerCase() })} />
              </Field>
              <Field label="Comments" help={COMMENTS_NOT_AVAILABLE}>
                <select
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px]"
                  aria-label="Comments"
                  value={offeredPolicy(editing.commentPolicy)}
                  disabled={busy}
                  onChange={(e) => setEditing({ ...editing, commentPolicy: e.target.value as BlogCommentPolicy })}
                >
                  {BLOG_COMMENT_POLICIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Search engine title" error={errors.seoTitle?.[0] ?? null}>
                <Input value={editing.seoTitle} aria-label="Search engine title" maxLength={70} disabled={busy} onChange={(e) => setEditing({ ...editing, seoTitle: e.target.value })} />
              </Field>
              <Field label="Search engine description" error={errors.seoDescription?.[0] ?? null}>
                <Textarea rows={2} value={editing.seoDescription} aria-label="Search engine description" maxLength={320} disabled={busy} onChange={(e) => setEditing({ ...editing, seoDescription: e.target.value })} />
              </Field>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{removing?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.articles
                ? `Its ${removing.articles} post${removing.articles === 1 ? "" : "s"} will be deleted too. This can't be undone.`
                : "This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {canWrite && blogs.length > 0 && (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setEditing(blank())}>
            Create blog
          </Button>
        </div>
      )}
    </>
  );
}
