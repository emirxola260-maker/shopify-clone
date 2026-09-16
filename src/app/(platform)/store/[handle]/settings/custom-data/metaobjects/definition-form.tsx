"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fieldKeyError, typeHandleError } from "@/lib/metafields/identifiers";
import { typeOptions } from "@/lib/metafields/types";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { deleteMetaobjectDefinitionAction, saveMetaobjectDefinitionAction } from "./actions";

type FieldRow = { key: string; name: string; description: string; type: string; required: boolean };
type Form = { type: string; name: string; description: string; displayNameKey: string; fields: FieldRow[] };

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

/**
 * A metaobject definition: the type's name and handle, and the fields its entries have. Fields
 * reuse the metafield types, so an entry is validated exactly like a metafield value.
 */
export function MetaobjectDefinitionForm({ handle, definitionId, initial, entryCount, canWrite }: { handle: string; definitionId: string | null; initial: Form; entryCount: number; canWrite: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(initial);
  const [saved, setSaved] = useState<Form>(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const [typeTouched, setTypeTouched] = useState(Boolean(definitionId));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameId = useId();
  const typeId = useId();
  const descriptionId = useId();
  const base = `/store/${handle}/settings/custom-data/metaobjects`;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const groups = typeOptions();

  const setField = (index: number, patch: Partial<FieldRow>) => setForm((f) => ({ ...f, fields: f.fields.map((row, i) => (i === index ? { ...row, ...patch } : row)) }));

  const save = () =>
    start(async () => {
      const next: Record<string, string[]> = {};
      const typeProblem = typeHandleError(form.type);
      if (typeProblem) next.type = [typeProblem];
      if (!form.name.trim()) next.name = ["Name is required"];
      if (form.fields.length === 0) next.fields = ["Add at least one field"];
      form.fields.forEach((row, i) => {
        const keyProblem = fieldKeyError(row.key);
        if (keyProblem) next[`fields.${i}.key`] = [keyProblem];
        if (!row.name.trim()) next[`fields.${i}.name`] = ["Field name is required"];
      });
      setErrors(next);
      if (Object.keys(next).length) return void toast.error(Object.values(next)[0][0]);

      const payload = {
        name: form.name,
        type: form.type,
        description: form.description,
        displayNameKey: form.displayNameKey || null,
        fields: form.fields.map((row) => ({ key: row.key, name: row.name, description: row.description, type: row.type, required: row.required, validations: [] })),
      };
      const res = await saveMetaobjectDefinitionAction(handle, definitionId, payload);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setSaved(form);
      toast.success(definitionId ? "Definition saved" : "Definition created");
      if (definitionId) router.refresh();
      else router.push(`${base}/${res.data.id}`);
    });

  const remove = () =>
    start(async () => {
      if (!definitionId) return;
      const res = await deleteMetaobjectDefinitionAction(handle, definitionId);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.entries > 0 ? `${res.data.name} and its ${res.data.entries} entr${res.data.entries === 1 ? "y" : "ies"} deleted` : `${res.data.name} deleted`);
      router.push(base);
    });

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={definitionId ? form.name || "Metaobject" : "Add a metaobject definition"}
        subtitle={definitionId ? `${entryCount} entr${entryCount === 1 ? "y" : "ies"}` : undefined}
        backHref={base}
        narrow
        actions={
          canWrite && definitionId ? (
            <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={saving} onClick={() => setConfirmDelete(true)}>
              Delete definition
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-4">
          <Card title="Definition">
            <div className="space-y-4">
              <Field label="Name" htmlFor={nameId} error={errors.name?.[0] ?? null} help="What staff see, like “Size chart” or “Ingredient”.">
                <Input
                  id={nameId}
                  value={form.name}
                  maxLength={255}
                  disabled={!canWrite || saving}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm((f) => ({ ...f, name, type: typeTouched ? f.type : slug(name) }));
                  }}
                />
              </Field>
              <Field label="Type" htmlFor={typeId} error={errors.type?.[0] ?? null} help="Used by themes and the API. Lower case, no spaces.">
                <Input
                  id={typeId}
                  value={form.type}
                  maxLength={64}
                  disabled={!canWrite || saving}
                  onChange={(e) => {
                    setTypeTouched(true);
                    setForm((f) => ({ ...f, type: e.target.value.toLowerCase() }));
                  }}
                />
              </Field>
              <Field label="Description" htmlFor={descriptionId} error={errors.description?.[0] ?? null}>
                <Textarea id={descriptionId} rows={2} value={form.description} maxLength={1000} disabled={!canWrite || saving} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
              </Field>
            </div>
          </Card>

          <Card
            title="Fields"
            actions={
              canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving || form.fields.length >= 40}
                  onClick={() => setForm((f) => ({ ...f, fields: [...f.fields, { key: "", name: "", description: "", type: "single_line_text_field", required: false }] }))}
                >
                  <Plus className="size-4" aria-hidden /> Add field
                </Button>
              ) : undefined
            }
          >
            {errors.fields?.[0] && <p className="mb-2 text-xs text-[var(--p-critical)]">{errors.fields[0]}</p>}
            <ul className="space-y-3">
              {form.fields.map((row, i) => (
                <li key={i} className="rounded-lg border border-[var(--p-border)] p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Field name" error={errors[`fields.${i}.name`]?.[0] ?? null}>
                      <Input
                        value={row.name}
                        maxLength={255}
                        aria-label={`Field ${i + 1} name`}
                        disabled={!canWrite || saving}
                        onChange={(e) => setField(i, { name: e.target.value, key: row.key || slug(e.target.value) })}
                      />
                    </Field>
                    <Field label="Key" error={errors[`fields.${i}.key`]?.[0] ?? null}>
                      <Input value={row.key} maxLength={64} aria-label={`Field ${i + 1} key`} disabled={!canWrite || saving} onChange={(e) => setField(i, { key: e.target.value.toLowerCase() })} />
                    </Field>
                    <Field label="Type" error={errors[`fields.${i}.type`]?.[0] ?? null}>
                      <select
                        className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] disabled:opacity-50"
                        value={row.type}
                        aria-label={`Field ${i + 1} type`}
                        disabled={!canWrite || saving}
                        onChange={(e) => setField(i, { type: e.target.value })}
                      >
                        {groups.map((g) => (
                          <optgroup key={g.category} label={g.label}>
                            {g.types.map((t) => (
                              <option key={t.base} value={t.base}>
                                {t.label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </Field>
                    <div className="flex items-end justify-between gap-2">
                      <label className="flex items-center gap-2 text-[13px]">
                        <Checkbox checked={row.required} disabled={!canWrite || saving} onCheckedChange={(c) => setField(i, { required: c === true })} />
                        Required
                      </label>
                      {canWrite && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove field ${i + 1}`}
                          disabled={saving || form.fields.length === 1}
                          onClick={() => setForm((f) => ({ ...f, fields: f.fields.filter((_, x) => x !== i), displayNameKey: f.displayNameKey === row.key ? "" : f.displayNameKey }))}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Entry name">
            <Field label="Field used as the name" error={errors.displayNameKey?.[0] ?? null} help="Shown in lists and when this entry is linked from somewhere else.">
              <select
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] disabled:opacity-50"
                value={form.displayNameKey}
                aria-label="Field used as the name"
                disabled={!canWrite || saving}
                onChange={(e) => setForm((f) => ({ ...f, displayNameKey: e.target.value }))}
              >
                <option value="">First field</option>
                {form.fields.filter((f) => f.key).map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.name || f.key}
                  </option>
                ))}
              </select>
            </Field>
          </Card>

          {canWrite && !definitionId && (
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
            <AlertDialogTitle>Delete {form.name || "this definition"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {entryCount > 0
                ? `Its ${entryCount} entr${entryCount === 1 ? "y is" : "ies are"} deleted too, and anything linking to them loses the link. This can't be undone.`
                : "This definition has no entries yet."}
            </AlertDialogDescription>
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
