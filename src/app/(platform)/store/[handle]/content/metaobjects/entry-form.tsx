"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { resolveType } from "@/lib/metafields/types";
import { deleteMetaobjectAction, saveMetaobjectAction } from "../../settings/custom-data/metaobjects/actions";

export type EntryField = { key: string; name: string; description: string | null; type: string; required: boolean };

type Form = { handle: string; publishStatus: "ACTIVE" | "DRAFT"; fields: Record<string, string> };

/** One metaobject entry: a typed input per field of its definition, with the same rules as metafields. */
export function MetaobjectEntryForm({
  handle,
  definition,
  entryId,
  initial,
  canWrite,
}: {
  handle: string;
  definition: { id: string; name: string; type: string; fields: EntryField[] };
  entryId: string | null;
  initial: Form;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(initial);
  const [saved, setSaved] = useState<Form>(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, start] = useTransition();
  const handleId = useId();
  const base = `/store/${handle}/content/metaobjects/${definition.id}`;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const setField = (key: string, value: string) => setForm((f) => ({ ...f, fields: { ...f.fields, [key]: value } }));

  const save = () =>
    start(async () => {
      const res = await saveMetaobjectAction(handle, definition.id, entryId, { handle: form.handle, publishStatus: form.publishStatus, fields: form.fields });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      setSaved(form);
      toast.success(entryId ? "Entry saved" : "Entry created");
      if (entryId) router.refresh();
      else router.push(`${base}/${res.data.id}`);
    });

  const remove = () =>
    start(async () => {
      if (!entryId) return;
      const res = await deleteMetaobjectAction(handle, entryId);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${res.data.displayName} deleted`);
      router.push(base);
    });

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={entryId ? `${definition.name} entry` : `New ${definition.name.toLowerCase()}`}
        subtitle={definition.type}
        backHref={base}
        narrow
        actions={
          canWrite && entryId ? (
            <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={saving} onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-4">
          <Card title="Fields">
            <div className="space-y-4">
              {definition.fields.map((f) => {
                const type = resolveType(f.type);
                const value = form.fields[f.key] ?? "";
                const error = errors[`fields.${f.key}`]?.[0] ?? null;
                const label = f.required ? `${f.name} (required)` : f.name;
                const editor = type?.spec.editor;
                return (
                  <Field key={f.key} label={label} help={f.description ?? undefined} error={error}>
                    {editor === "textarea" || editor === "richtext" || editor === "json" || type?.list ? (
                      <Textarea rows={3} value={value} aria-label={f.name} disabled={!canWrite || saving} onChange={(e) => setField(f.key, e.target.value)} />
                    ) : editor === "boolean" ? (
                      <label className="flex items-center gap-2 text-[13px]">
                        <Checkbox checked={value === "true"} disabled={!canWrite || saving} onCheckedChange={(c) => setField(f.key, c === true ? "true" : "false")} />
                        {f.name}
                      </label>
                    ) : (
                      <Input
                        type={editor === "date" ? "date" : editor === "datetime" ? "datetime-local" : editor === "color" ? "color" : "text"}
                        value={value}
                        aria-label={f.name}
                        disabled={!canWrite || saving}
                        onChange={(e) => setField(f.key, e.target.value)}
                      />
                    )}
                  </Field>
                );
              })}
            </div>
          </Card>

          <Card title="Entry">
            <div className="space-y-3">
              <Field label="Handle" htmlFor={handleId} error={errors.handle?.[0] ?? null} help="Used in links and by themes. Left empty, it follows the entry's name.">
                <Input id={handleId} value={form.handle} maxLength={255} disabled={!canWrite || saving} onChange={(e) => setForm((f) => ({ ...f, handle: e.target.value }))} />
              </Field>
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={form.publishStatus === "ACTIVE"} disabled={!canWrite || saving} onCheckedChange={(c) => setForm((f) => ({ ...f, publishStatus: c === true ? "ACTIVE" : "DRAFT" }))} />
                Visible to your online store
              </label>
            </div>
          </Card>

          {canWrite && !entryId && (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => router.push(base)}>
                Cancel
              </Button>
              <Button type="button" disabled={saving} onClick={save}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </div>
      </AdminPage>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !o && !saving && setConfirmDelete(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this entry?</AlertDialogTitle>
            <AlertDialogDescription>Anything linking to it — a product field, a page — loses the link. This can&apos;t be undone.</AlertDialogDescription>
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
