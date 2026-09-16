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
import { DEFAULT_NAMESPACE, keyError, namespaceError } from "@/lib/metafields/identifiers";
import { FILE_TYPE_OPTIONS, regexError, type ValidationEntry, type ValidationName } from "@/lib/metafields/validations";
import { allowedValidations, resolveType, typeLabel, typeOptions } from "@/lib/metafields/types";
import { createDefinitionAction, updateDefinitionAction } from "../actions";

type Form = {
  name: string;
  namespace: string;
  key: string;
  description: string;
  base: string;
  list: boolean;
  storefrontAccess: boolean;
  pinned: boolean;
  validations: Partial<Record<ValidationName, string>>;
};

export type DefinitionFormValues = Omit<Form, "validations"> & { validations: ValidationEntry[] };

/** name → key suggestion: "Care guide" → "care-guide". */
function keyFrom(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const VALIDATION_LABELS: Record<ValidationName, { label: string; help?: string; kind: "number" | "text" | "choices" | "files" }> = {
  min: { label: "Minimum", kind: "number" },
  max: { label: "Maximum", kind: "number" },
  regex: { label: "Must match a pattern", help: "A regular expression the whole value has to match.", kind: "text" },
  choices: { label: "Allowed values", help: "One per line. Only these can be entered.", kind: "choices" },
  maxPrecision: { label: "Decimal places", kind: "number" },
  fileTypes: { label: "File types", kind: "files" },
  metaobjectDefinitionId: { label: "Metaobject definition", help: "The definition entries must belong to.", kind: "text" },
  listMin: { label: "Fewest items", kind: "number" },
  listMax: { label: "Most items", kind: "number" },
  scaleMin: { label: "Scale from", kind: "number" },
  scaleMax: { label: "Scale to", kind: "number" },
};

/**
 * Add or edit one metafield definition. The type (and whether it is a list) is fixed once values
 * exist, because changing it would make those values unreadable.
 */
export function DefinitionForm({
  handle,
  ownerSlug,
  ownerLabel,
  definitionId,
  initial,
  valueCount,
  canWrite,
}: {
  handle: string;
  ownerSlug: string;
  ownerLabel: string;
  definitionId: string | null;
  initial: DefinitionFormValues;
  valueCount: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Form>({ ...initial, validations: Object.fromEntries(initial.validations.map((v) => [v.name, v.value])) });
  const [saved, setSaved] = useState<Form>(form);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [keyTouched, setKeyTouched] = useState(Boolean(definitionId));
  const [saving, start] = useTransition();
  const nameId = useId();
  const namespaceId = useId();
  const keyId = useId();
  const descriptionId = useId();
  const typeId = useId();
  const base = `/store/${handle}/settings/custom-data/${ownerSlug}`;
  const typeName = form.list ? `list.${form.base}` : form.base;
  const spec = resolveType(typeName);
  const lockedType = valueCount > 0;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setValidation = (name: ValidationName, value: string) => setForm((f) => ({ ...f, validations: { ...f.validations, [name]: value } }));

  const save = () =>
    start(async () => {
      const next: Record<string, string[]> = {};
      const nsError = namespaceError(form.namespace || DEFAULT_NAMESPACE);
      if (nsError) next.namespace = [nsError];
      const kError = keyError(form.key);
      if (kError) next.key = [kError];
      if (!form.name.trim()) next.name = ["Name is required"];
      const pattern = form.validations.regex;
      if (pattern) {
        const problem = regexError(pattern);
        if (problem) next["validations.regex"] = [problem];
      }
      setErrors(next);
      if (Object.keys(next).length) return void toast.error(Object.values(next)[0][0]);

      const payload = {
        name: form.name,
        namespace: form.namespace || DEFAULT_NAMESPACE,
        key: form.key,
        description: form.description,
        type: typeName,
        storefrontAccess: form.storefrontAccess,
        pinned: form.pinned,
        validations: Object.entries(form.validations)
          .filter(([name, value]) => value?.trim() && allowed.includes(name as ValidationName))
          .map(([name, value]) => ({ name, value: value as string })),
      };
      const res = definitionId ? await updateDefinitionAction(handle, definitionId, payload) : await createDefinitionAction(handle, ownerSlug, payload);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setSaved(form);
      toast.success(definitionId ? "Definition saved" : "Definition created");
      if (definitionId) router.refresh();
      else router.push(base);
    });

  const allowed = allowedValidations(typeName);
  const groups = typeOptions();

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={definitionId ? form.name || "Definition" : `Add a ${ownerLabel.toLowerCase().replace(/s$/, "")} definition`}
        subtitle={definitionId ? `${form.namespace}.${form.key}` : undefined}
        backHref={base}
        narrow
      >
        <div className="space-y-4">
          <Card title="Field">
            <div className="space-y-4">
              <Field label="Name" htmlFor={nameId} error={errors.name?.[0] ?? null} help="What staff see above the field.">
                <Input
                  id={nameId}
                  value={form.name}
                  maxLength={255}
                  disabled={!canWrite || saving}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm((f) => ({ ...f, name, key: keyTouched ? f.key : keyFrom(name) }));
                  }}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Namespace" htmlFor={namespaceId} error={errors.namespace?.[0] ?? null} help="Groups your fields. Leave as “custom” unless you have a reason.">
                  <Input id={namespaceId} value={form.namespace} maxLength={64} disabled={!canWrite || saving || Boolean(definitionId)} onChange={(e) => set("namespace", e.target.value.toLowerCase())} />
                </Field>
                <Field label="Key" htmlFor={keyId} error={errors.key?.[0] ?? null} help="Used by themes and the API.">
                  <Input
                    id={keyId}
                    value={form.key}
                    maxLength={64}
                    disabled={!canWrite || saving || Boolean(definitionId)}
                    onChange={(e) => {
                      setKeyTouched(true);
                      set("key", e.target.value.toLowerCase());
                    }}
                  />
                </Field>
              </div>
              <Field label="Description" htmlFor={descriptionId} error={errors.description?.[0] ?? null} help="Optional help text shown under the field.">
                <Textarea id={descriptionId} rows={2} value={form.description} maxLength={1000} disabled={!canWrite || saving} onChange={(e) => set("description", e.target.value)} />
              </Field>
            </div>
          </Card>

          <Card title="Type">
            <div className="space-y-3">
              <Field label="Type" htmlFor={typeId} error={errors.type?.[0] ?? null} help={lockedType ? "The type can't change once values have been saved." : spec?.spec.description}>
                <select
                  id={typeId}
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] disabled:opacity-50"
                  value={form.base}
                  disabled={!canWrite || saving || lockedType}
                  onChange={(e) => setForm((f) => ({ ...f, base: e.target.value, validations: {} }))}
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
              {resolveType(form.base)?.spec.listable && (
                <label className="flex items-center gap-2 text-[13px]">
                  <Checkbox checked={form.list} disabled={!canWrite || saving || lockedType} onCheckedChange={(c) => set("list", c === true)} />
                  Accept a list of values
                </label>
              )}
              <p className="text-xs text-[var(--p-text-subdued)]">Stored as {typeLabel(typeName).toLowerCase()}.</p>
            </div>
          </Card>

          {allowed.length > 0 && (
            <Card title="Rules">
              <div className="grid gap-3 sm:grid-cols-2">
                {allowed.map((name) => {
                  const meta = VALIDATION_LABELS[name];
                  const error = errors[`validations.${name}`]?.[0] ?? null;
                  const value = form.validations[name] ?? "";
                  if (meta.kind === "files") {
                    const selected = value ? (JSON.parse(value) as string[]) : [];
                    return (
                      <Field key={name} label={meta.label} help={meta.help} error={error} className="sm:col-span-2">
                        <span className="flex flex-wrap gap-3">
                          {FILE_TYPE_OPTIONS.map((o) => (
                            <label key={o.value} className="flex items-center gap-2 text-[13px]">
                              <Checkbox
                                checked={selected.includes(o.value)}
                                disabled={!canWrite || saving}
                                onCheckedChange={(c) => {
                                  const next = c === true ? [...selected, o.value] : selected.filter((v) => v !== o.value);
                                  setValidation(name, next.length ? JSON.stringify(next) : "");
                                }}
                              />
                              {o.label}
                            </label>
                          ))}
                        </span>
                      </Field>
                    );
                  }
                  if (meta.kind === "choices") {
                    const lines = value ? (JSON.parse(value) as string[]).join("\n") : "";
                    return (
                      <Field key={name} label={meta.label} help={meta.help} error={error} className="sm:col-span-2">
                        <Textarea
                          rows={3}
                          defaultValue={lines}
                          disabled={!canWrite || saving}
                          aria-label={meta.label}
                          onChange={(e) => {
                            const list = e.target.value
                              .split("\n")
                              .map((l) => l.trim())
                              .filter(Boolean);
                            setValidation(name, list.length ? JSON.stringify(list) : "");
                          }}
                        />
                      </Field>
                    );
                  }
                  return (
                    <Field key={name} label={meta.label} help={meta.help} error={error}>
                      <Input
                        value={value}
                        aria-label={meta.label}
                        inputMode={meta.kind === "number" ? "decimal" : undefined}
                        disabled={!canWrite || saving}
                        onChange={(e) => setValidation(name, e.target.value)}
                      />
                    </Field>
                  );
                })}
              </div>
            </Card>
          )}

          <Card title="Where it appears">
            <div className="space-y-2">
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={form.pinned} disabled={!canWrite || saving} onCheckedChange={(c) => set("pinned", c === true)} />
                <span>
                  Pin to the top
                  <span className="block text-xs text-[var(--p-text-subdued)]">Pinned fields are shown first in the editor.</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={form.storefrontAccess} disabled={!canWrite || saving} onCheckedChange={(c) => set("storefrontAccess", c === true)} />
                <span>
                  Available to your online store
                  <span className="block text-xs text-[var(--p-text-subdued)]">Themes can read this field. Turn it off for notes only staff should see.</span>
                </span>
              </label>
            </div>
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
    </>
  );
}
