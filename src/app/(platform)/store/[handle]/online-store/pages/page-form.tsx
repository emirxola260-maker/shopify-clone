"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toHandle } from "@/lib/handle";
import { deletePageAction, savePageAction } from "./actions";

export type PageFormValues = { title: string; handle: string; body: string; isPublished: boolean; seoTitle: string; seoDescription: string };

/** Online Store › Pages: write a page, publish it, and see where it lives on the store. */
export function PageForm({ handle, pageId, initial, storefrontBase, canWrite }: { handle: string; pageId: string | null; initial: PageFormValues; storefrontBase: string; canWrite: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, start] = useTransition();
  const titleId = useId();
  const handleId = useId();
  const seoTitleId = useId();
  const seoDescriptionId = useId();
  const base = `/store/${handle}/online-store/pages`;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = <K extends keyof PageFormValues>(key: K, value: PageFormValues[K]) => setForm((f) => ({ ...f, [key]: value }));
  const url = `${storefrontBase}/pages/${saved.handle || toHandle(saved.title)}`;

  const save = () =>
    start(async () => {
      const res = await savePageAction(handle, pageId, { ...form, handle: form.handle || toHandle(form.title), templateSuffix: null });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      const next = { ...form, handle: res.data.handle };
      setForm(next);
      setSaved(next);
      toast.success(pageId ? "Page saved" : "Page created");
      if (pageId) router.refresh();
      else router.push(`${base}/${res.data.id}`);
    });

  const remove = () =>
    start(async () => {
      if (!pageId) return;
      const res = await deletePageAction(handle, pageId);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.title}” deleted`);
      router.push(base);
    });

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={pageId ? form.title || "Page" : "Add page"}
        backHref={base}
        actions={
          canWrite && pageId ? (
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
              </div>
            </Card>

            <Card title="Search engine listing">
              <div className="space-y-3">
                <p className="text-xs text-[var(--p-text-subdued)]">How this page looks in search results. Left empty, the title and the first words of the page are used.</p>
                <Field label="Page title" htmlFor={seoTitleId} error={errors.seoTitle?.[0] ?? null}>
                  <Input id={seoTitleId} value={form.seoTitle} maxLength={70} disabled={!canWrite || saving} onChange={(e) => set("seoTitle", e.target.value)} />
                </Field>
                <Field label="Description" htmlFor={seoDescriptionId} error={errors.seoDescription?.[0] ?? null}>
                  <Textarea id={seoDescriptionId} rows={2} value={form.seoDescription} maxLength={320} disabled={!canWrite || saving} onChange={(e) => set("seoDescription", e.target.value)} />
                </Field>
                <Field label="URL handle" htmlFor={handleId} error={errors.handle?.[0] ?? null} help={`${storefrontBase}/pages/${form.handle || toHandle(form.title) || "…"}`}>
                  <Input id={handleId} value={form.handle} maxLength={255} disabled={!canWrite || saving} onChange={(e) => set("handle", e.target.value.toLowerCase())} />
                </Field>
              </div>
            </Card>
          </div>

          <aside className="min-w-0 space-y-4 self-start" aria-label="Page settings">
            <Card title="Visibility">
              <fieldset className="space-y-2" disabled={!canWrite || saving}>
                <legend className="sr-only">Visibility</legend>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="page-visibility" className="size-4 accent-[var(--p-primary)]" checked={form.isPublished} onChange={() => set("isPublished", true)} />
                  Visible
                </label>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="page-visibility" className="size-4 accent-[var(--p-primary)]" checked={!form.isPublished} onChange={() => set("isPublished", false)} />
                  Hidden
                </label>
              </fieldset>
              {!form.isPublished && <p className="mt-2 text-xs text-[var(--p-text-subdued)]">Hidden pages are only visible to staff here in the admin.</p>}
            </Card>
            {pageId && saved.isPublished && (
              <Card title="On your store">
                <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-[var(--p-link)] hover:underline">
                  {url.replace(/^https?:\/\//, "")} <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Card>
            )}
            {!pageId && (
              <Card>
                <p className="text-[13px] text-[var(--p-text-subdued)]">
                  Add it to your navigation from{" "}
                  <Link href={`/store/${handle}/online-store/navigation`} className="text-[var(--p-link)] hover:underline">
                    Navigation
                  </Link>{" "}
                  once it is saved.
                </p>
              </Card>
            )}
            {canWrite && !pageId && (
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
            <AlertDialogDescription>Links to this page stop working. Add a URL redirect if it has been shared.</AlertDialogDescription>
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
