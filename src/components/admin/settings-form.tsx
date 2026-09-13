"use client";

import { useRef } from "react";
import { toast } from "sonner";
import type { SettingDef } from "@/storefront/theme/types";
import { Field } from "@/components/admin/fields";
import { uploadFile } from "@/components/admin/media-uploader";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export type SettingsFormResources = {
  storeHandle: string;
  collections?: { id: string; title: string }[];
  menus?: { handle: string; title: string }[];
};

/** Renders theme/section settings from their schema. Values are plain JSON. */
export function SettingsForm({ settings, values, onChange, resources }: { settings: SettingDef[]; values: Record<string, unknown>; onChange: (id: string, value: unknown) => void; resources: SettingsFormResources }) {
  return (
    <div className="space-y-4">
      {settings.map((s) => (
        <SettingInput key={s.id} setting={s} value={values[s.id] ?? s.default ?? null} onChange={(v) => onChange(s.id, v)} resources={resources} />
      ))}
    </div>
  );
}

function SettingInput({ setting: s, value, onChange, resources }: { setting: SettingDef; value: unknown; onChange: (v: unknown) => void; resources: SettingsFormResources }) {
  const id = `setting-${s.id}`;
  const str = typeof value === "string" ? value : value == null ? "" : String(value);
  const selectClass = "h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm";
  switch (s.type) {
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-[13px]">
          <Checkbox checked={value === true} onCheckedChange={(c) => onChange(c === true)} /> {s.label}
        </label>
      );
    case "textarea":
    case "richtext":
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <Textarea id={id} rows={3} value={str} onChange={(e) => onChange(e.target.value)} />
        </Field>
      );
    case "color":
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <div className="flex items-center gap-2">
            <input type="color" aria-label={`${s.label} picker`} value={/^#[0-9a-f]{6}$/i.test(str) ? str : "#000000"} onChange={(e) => onChange(e.target.value)} className="h-9 w-12 cursor-pointer rounded-md border border-[var(--p-border-strong)] bg-white p-1" />
            <Input id={id} value={str} onChange={(e) => onChange(e.target.value)} className="font-mono" />
          </div>
        </Field>
      );
    case "range": {
      const n = typeof value === "number" ? value : Number(value ?? s.default ?? s.min ?? 0);
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <div className="flex items-center gap-3">
            <input id={id} type="range" min={s.min} max={s.max} step={s.step ?? 1} value={n} onChange={(e) => onChange(Number(e.target.value))} className="flex-1 accent-[var(--p-text)]" />
            <span className="w-16 text-right text-[13px] tabular-nums">
              {n}
              {s.unit ?? ""}
            </span>
          </div>
        </Field>
      );
    }
    case "select":
    case "font":
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <select id={id} className={selectClass} value={str} onChange={(e) => onChange(e.target.value)}>
            {(s.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      );
    case "collection":
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <select id={id} className={selectClass} value={str} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">None</option>
            {(resources.collections ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </Field>
      );
    case "menu":
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <select id={id} className={selectClass} value={str} onChange={(e) => onChange(e.target.value)}>
            {(resources.menus ?? []).map((m) => (
              <option key={m.handle} value={m.handle}>
                {m.title}
              </option>
            ))}
          </select>
        </Field>
      );
    case "image":
      return <ImageSetting label={s.label} value={str} onChange={onChange} storeHandle={resources.storeHandle} />;
    default:
      return (
        <Field label={s.label} htmlFor={id} help={s.info}>
          <Input id={id} value={str} placeholder={s.type === "url" ? "https:// or /collections/all" : undefined} onChange={(e) => onChange(e.target.value)} />
        </Field>
      );
  }
}

function ImageSetting({ label, value, onChange, storeHandle }: { label: string; value: string; onChange: (v: unknown) => void; storeHandle: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Field label={label}>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            const m = await uploadFile(storeHandle, file);
            onChange(m.url);
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Upload failed");
          }
        }}
      />
      {value ? (
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="" className="h-14 w-24 rounded-md border border-[var(--p-border)] object-contain" />
          <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()}>
            Change
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            Remove
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()}>
          Select image
        </Button>
      )}
    </Field>
  );
}
