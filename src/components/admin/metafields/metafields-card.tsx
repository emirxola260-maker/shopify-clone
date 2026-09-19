"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Search, X } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { displayValue } from "@/lib/metafields/display";
import { MEASUREMENT_UNITS, isEmptyValue, listItems, resolveType, typeLabel, validateValue, type ReferenceTarget } from "@/lib/metafields/types";
import { toValidationMap, type ValidationEntry } from "@/lib/metafields/validations";
import type { OwnerType } from "@/lib/metafields/owners";
import { saveMetafieldValuesAction, searchReferencesAction } from "./actions";

export type MetafieldFieldView = {
  namespace: string;
  key: string;
  type: string;
  value: string | null;
  definition: { id: string; name: string; description: string | null; validations: ValidationEntry[]; pinned: boolean } | null;
  /** labels for the ids a reference value holds, so saved links read as names */
  referenceLabels?: Record<string, string>;
};

type Draft = Record<string, string>;

const idOf = (f: { namespace: string; key: string }) => `${f.namespace}.${f.key}`;

/**
 * The custom data of one product, collection, customer or order: a typed input per definition,
 * checked with the same rules the server enforces, saved on its own Save button. Values without a
 * definition are shown read-only, so nothing a theme or the API wrote is silently lost.
 */
export function MetafieldsCard({
  handle,
  ownerType,
  ownerId,
  fields,
  currency,
  canWrite,
  settingsHref,
}: {
  handle: string;
  ownerType: OwnerType;
  ownerId: string;
  fields: MetafieldFieldView[];
  currency: string;
  canWrite: boolean;
  /** Settings › Custom data page for this owner type */
  settingsHref: string;
}) {
  const router = useRouter();
  const defined = fields.filter((f) => f.definition);
  const orphans = fields.filter((f) => !f.definition);
  const initial: Draft = Object.fromEntries(defined.map((f) => [idOf(f), f.value ?? ""]));
  const [draft, setDraft] = useState<Draft>(initial);
  const [saved, setSaved] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const set = (id: string, value: string) => setDraft((d) => ({ ...d, [id]: value }));

  const save = () =>
    start(async () => {
      const next: Record<string, string> = {};
      for (const f of defined) {
        const id = idOf(f);
        const raw = draft[id] ?? "";
        if (isEmptyValue(f.type, raw)) continue;
        const error = validateValue(f.type, raw, toValidationMap(f.definition?.validations ?? []), { currency });
        if (error) next[id] = error;
      }
      setErrors(next);
      if (Object.keys(next).length) return void toast.error(Object.values(next)[0]);

      const values = defined.filter((f) => (draft[idOf(f)] ?? "") !== (saved[idOf(f)] ?? "")).map((f) => ({ namespace: f.namespace, key: f.key, value: draft[idOf(f)] ?? "" }));
      if (!values.length) return;
      const res = await saveMetafieldValuesAction(handle, ownerType, ownerId, values);
      if (!res.ok) {
        setErrors(Object.fromEntries(Object.entries(res.fieldErrors ?? {}).map(([k, v]) => [k, v[0]])));
        return void toast.error(res.error);
      }
      const after = { ...draft };
      for (const [id, value] of Object.entries(res.data.values)) after[id] = value ?? "";
      setDraft(after);
      setSaved(after);
      setErrors({});
      toast.success("Custom data saved");
      router.refresh();
    });

  if (defined.length === 0 && orphans.length === 0) {
    return (
      <Card title="Custom data">
        <p className="text-[13px] text-[var(--p-text-subdued)]">
          No fields yet.{" "}
          <Link href={settingsHref} className="text-[var(--p-link)] hover:underline">
            Add a definition
          </Link>{" "}
          {/* the shop is the one owner type there is exactly one of, so it is not "every one of these" */}
          {ownerType === "SHOP" ? "to keep your own fields on the store itself." : "to give every one of these the same extra field."}
        </p>
      </Card>
    );
  }

  return (
    <Card
      title="Custom data"
      actions={
        canWrite && dirty ? (
          <span className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setDraft(saved)}>
              Discard
            </Button>
            <Button type="button" size="sm" disabled={pending} onClick={save}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </span>
        ) : (
          <Link href={settingsHref} className="text-xs text-[var(--p-link)] hover:underline">
            Edit definitions
          </Link>
        )
      }
    >
      <div className="space-y-4">
        {defined.map((f) => {
          const id = idOf(f);
          return (
            <MetafieldInput
              key={id}
              handle={handle}
              ownerType={ownerType}
              field={f}
              value={draft[id] ?? ""}
              error={errors[id] ?? null}
              currency={currency}
              disabled={!canWrite || pending}
              onChange={(v) => set(id, v)}
            />
          );
        })}

        {orphans.length > 0 && (
          <div className="border-t border-[var(--p-border)] pt-3">
            <p className="mb-2 text-xs text-[var(--p-text-subdued)]">Saved without a definition. Add a definition with the same namespace and key to edit them here.</p>
            <dl className="space-y-1.5">
              {orphans.map((f) => (
                <div key={idOf(f)} className="flex items-baseline justify-between gap-3 text-[13px]">
                  <dt className="font-mono text-xs text-[var(--p-text-subdued)]">{idOf(f)}</dt>
                  <dd className="min-w-0 truncate text-right">{displayValue(f.type, f.value ?? "", f.referenceLabels ?? {})}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </Card>
  );
}

function MetafieldInput({
  handle,
  ownerType,
  field,
  value,
  error,
  currency,
  disabled,
  onChange,
}: {
  handle: string;
  ownerType: OwnerType;
  field: MetafieldFieldView;
  value: string;
  error: string | null;
  currency: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const inputId = useId();
  const type = resolveType(field.type);
  const label = field.definition?.name ?? idOf(field);
  const help = field.definition?.description ?? undefined;
  const validations = toValidationMap(field.definition?.validations ?? []);
  if (!type) return null;

  const common = { id: inputId, disabled, "aria-invalid": error ? true : undefined, "aria-label": label } as const;
  const wrap = (children: React.ReactNode) => (
    <Field label={label} htmlFor={inputId} help={help} error={error}>
      {children}
    </Field>
  );

  if (type.spec.reference) {
    return (
      <Field label={label} help={help} error={error}>
        <ReferencePicker
          handle={handle}
          ownerType={ownerType}
          target={type.spec.reference}
          list={type.list}
          value={value}
          labels={field.referenceLabels ?? {}}
          disabled={disabled}
          metaobjectDefinitionId={validations.metaobjectDefinitionId ?? null}
          fileTypes={validations.fileTypes ? (JSON.parse(validations.fileTypes) as string[]) : null}
          onChange={onChange}
        />
      </Field>
    );
  }

  if (type.list) {
    const items = listItems(value || "[]") ?? [];
    return (
      <Field label={label} htmlFor={inputId} help={help ?? `One per line · ${typeLabel(field.type).toLowerCase()}`} error={error}>
        <Textarea
          {...common}
          rows={3}
          value={items.join("\n")}
          onChange={(e) => {
            const list = e.target.value
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean);
            onChange(list.length ? JSON.stringify(list) : "");
          }}
        />
      </Field>
    );
  }

  switch (type.spec.editor) {
    case "boolean":
      return (
        <label className="flex items-start gap-2 text-[13px]">
          <Checkbox className="mt-0.5" checked={value === "true"} disabled={disabled} onCheckedChange={(c) => onChange(c === true ? "true" : "false")} />
          <span>
            {label}
            {help && <span className="block text-xs text-[var(--p-text-subdued)]">{help}</span>}
            {error && <span className="block text-xs text-[var(--p-critical)]">{error}</span>}
          </span>
        </label>
      );
    case "textarea":
    case "richtext":
    case "json":
      return wrap(<Textarea {...common} rows={type.spec.editor === "json" ? 4 : 3} value={value} onChange={(e) => onChange(e.target.value)} className={type.spec.editor === "json" ? "font-mono text-xs" : undefined} />);
    case "date":
      return wrap(<Input {...common} type="date" value={value} onChange={(e) => onChange(e.target.value)} />);
    case "datetime":
      return wrap(<Input {...common} type="datetime-local" value={value.replace(/Z$/, "").slice(0, 16)} onChange={(e) => onChange(e.target.value)} />);
    case "color":
      return wrap(
        <span className="flex items-center gap-2">
          <Input {...common} type="color" className="h-8 w-12 p-1" value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} />
          <Input value={value} disabled={disabled} aria-label={`${label} hex`} placeholder="#1a1a1a" onChange={(e) => onChange(e.target.value)} />
        </span>,
      );
    case "integer":
    case "decimal":
      return wrap(<Input {...common} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />);
    case "money":
      return wrap(
        <span className="flex items-center gap-2">
          <Input {...common} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
          <span className="text-xs text-[var(--p-text-subdued)]">{currency}</span>
        </span>,
      );
    case "measurement": {
      const kind = type.spec.measurement!;
      const units = MEASUREMENT_UNITS[kind];
      const [amount = "", unit = units[0].value] = value.split(" ");
      return wrap(
        <span className="flex items-center gap-2">
          <Input {...common} inputMode="decimal" value={amount} onChange={(e) => onChange(`${e.target.value} ${unit}`.trim())} />
          <select
            className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px] disabled:opacity-50"
            value={unit}
            disabled={disabled}
            aria-label={`${label} unit`}
            onChange={(e) => onChange(`${amount} ${e.target.value}`.trim())}
          >
            {units.map((u) => (
              <option key={u.value} value={u.value}>
                {u.label}
              </option>
            ))}
          </select>
        </span>,
      );
    }
    default:
      return wrap(<Input {...common} value={value} onChange={(e) => onChange(e.target.value)} />);
  }
}

type Found = { id: string; label: string; detail: string | null; imageUrl: string | null };

/** Pick one item (or several, for a list) of the store to link to. */
function ReferencePicker({
  handle,
  ownerType,
  target,
  list,
  value,
  labels,
  disabled,
  metaobjectDefinitionId,
  fileTypes,
  onChange,
}: {
  handle: string;
  ownerType: OwnerType;
  target: ReferenceTarget;
  list: boolean;
  value: string;
  labels: Record<string, string>;
  disabled: boolean;
  metaobjectDefinitionId: string | null;
  fileTypes: string[] | null;
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Found[]>([]);
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<Record<string, string>>(labels);
  const [pending, start] = useTransition();
  const ids = list ? (listItems(value || "[]") ?? []) : value ? [value] : [];

  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => {
      start(async () => {
        const res = await searchReferencesAction(handle, ownerType, target, query, { metaobjectDefinitionId, fileTypes });
        setResults(res.ok ? res.data : []);
      });
    }, 250);
    return () => clearTimeout(id);
  }, [open, query, handle, ownerType, target, metaobjectDefinitionId, fileTypes]);

  const add = (item: Found) => {
    setNames((n) => ({ ...n, [item.id]: item.label }));
    onChange(list ? JSON.stringify([...ids.filter((i) => i !== item.id), item.id]) : item.id);
    setQuery("");
    setOpen(false);
  };
  const remove = (id: string) => onChange(list ? JSON.stringify(ids.filter((i) => i !== id)) : "");

  return (
    <div className="space-y-2">
      {ids.length > 0 && (
        <ul className="space-y-1">
          {ids.map((id) => (
            <li key={id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--p-border)] px-2 py-1 text-[13px]">
              <span className="min-w-0 truncate">{names[id] ?? id}</span>
              {!disabled && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${names[id] ?? id}`} onClick={() => remove(id)}>
                  <X className="size-4" aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (list || ids.length === 0) && (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
          <Input
            value={query}
            placeholder={`Search ${target === "variant" ? "variants" : `${target}s`}`}
            aria-label={`Search ${target}s`}
            className="pl-8"
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
          />
          {open && (
            <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-[var(--p-border)] bg-[var(--p-surface)] shadow-[var(--p-shadow-card)]">
              {pending && results.length === 0 && <li className="px-3 py-2 text-[13px] text-[var(--p-text-subdued)]">Searching…</li>}
              {!pending && results.length === 0 && <li className="px-3 py-2 text-[13px] text-[var(--p-text-subdued)]">Nothing found</li>}
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-[var(--p-surface-hover)]" onClick={() => add(r)}>
                    <span className="min-w-0">
                      <span className="block truncate">{r.label}</span>
                      {r.detail && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{r.detail}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
