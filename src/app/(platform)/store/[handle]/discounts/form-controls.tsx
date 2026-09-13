"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Two-or-more option segmented control (Polaris "ButtonGroup variant=segmented"). */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-md px-3 py-1 text-[13px] font-medium transition-colors",
            value === o.value ? "bg-[var(--p-surface)] text-[var(--p-text)] shadow-[0_1px_2px_rgba(0,0,0,0.12)]" : "text-[var(--p-text-subdued)] hover:text-[var(--p-text)]",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Native radio with a label and optional help / nested content shown when selected. */
export function RadioOption({ name, checked, onSelect, label, help, children }: { name: string; checked: boolean; onSelect: () => void; label: string; help?: React.ReactNode; children?: React.ReactNode }) {
  const id = useId();
  return (
    <div className="text-[13px]">
      <div className="flex items-start gap-2">
        <input id={id} type="radio" name={name} checked={checked} onChange={onSelect} className="mt-0.5 size-4 accent-[var(--p-primary)]" />
        <label htmlFor={id} className="cursor-pointer">
          {label}
          {help && <span className="block text-xs text-[var(--p-text-subdued)]">{help}</span>}
        </label>
      </div>
      {checked && children && <div className="mt-2 ml-6">{children}</div>}
    </div>
  );
}

/** Checkbox + label row. */
export function CheckRow({ label, checked, onChange, help, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; help?: React.ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-[13px]">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(c) => onChange(c === true)} className="mt-0.5" />
      <label htmlFor={id} className={cn("cursor-pointer", disabled && "cursor-not-allowed text-[var(--p-text-disabled)]")}>
        {label}
        {help && <span className="block text-xs text-[var(--p-text-subdued)]">{help}</span>}
      </label>
    </div>
  );
}

const percentText = (bps: number | null) => (bps == null ? "" : String(Number((bps / 100).toFixed(2))));

function parsePercent(text: string): number | null {
  const cleaned = text.replace(/[%\s]/g, "").replace(",", ".");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** Percentage input: shows a percent number, emits basis points (10000 = 100%). */
export function PercentInput({ bps, onChange, id, ariaLabel, invalid }: { bps: number | null; onChange: (bps: number | null) => void; id?: string; ariaLabel?: string; invalid?: boolean }) {
  const [text, setText] = useState(percentText(bps));
  // re-sync when the value changes from outside (e.g. Discard)
  const [synced, setSynced] = useState(bps);
  if (synced !== bps) {
    setSynced(bps);
    if (parsePercent(text) !== bps) setText(percentText(bps));
  }
  return (
    <div className="relative">
      <Input
        id={id}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        inputMode="decimal"
        className="pr-8"
        value={text}
        placeholder="0"
        onChange={(e) => {
          setText(e.target.value);
          onChange(parsePercent(e.target.value));
        }}
        onBlur={() => setText(percentText(bps))}
      />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--p-text-subdued)]">%</span>
    </div>
  );
}

/** Whole-number input that emits null when empty. */
export function IntInput({ value, onChange, id, ariaLabel, className, invalid, placeholder }: { value: number | null; onChange: (v: number | null) => void; id?: string; ariaLabel?: string; className?: string; invalid?: boolean; placeholder?: string }) {
  return (
    <Input
      id={id}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      type="number"
      min={1}
      step={1}
      inputMode="numeric"
      className={className}
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(e) => {
        const n = Math.floor(Number(e.target.value));
        onChange(e.target.value === "" || !Number.isFinite(n) ? null : Math.max(0, n));
      }}
    />
  );
}

/** Selected resources (products, collections, customers, countries) with remove buttons. */
export function SelectedList({ items, onRemove, empty }: { items: { id: string; title: string; subtitle?: string | null }[]; onRemove: (id: string) => void; empty?: string }) {
  if (items.length === 0) return empty ? <p className="text-xs text-[var(--p-text-subdued)]">{empty}</p> : null;
  return (
    <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1">
            <span className="block truncate">{item.title}</span>
            {item.subtitle && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{item.subtitle}</span>}
          </span>
          <button type="button" aria-label={`Remove ${item.title}`} onClick={() => onRemove(item.id)} className="grid size-7 place-items-center rounded-md text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)] hover:text-[var(--p-text)]">
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

const noopSubscribe = () => () => {};
const getToday = () => new Date().toDateString();
const getTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const getNothing = () => null;

/**
 * Browser-only values (today's date, the viewer's time zone). They are null during SSR and
 * hydration so server and client markup match, then fill in on the client.
 */
export function useBrowserClock() {
  const today = useSyncExternalStore(noopSubscribe, getToday, getNothing);
  const timeZone = useSyncExternalStore(noopSubscribe, getTimeZone, getNothing);
  return { today, timeZone };
}
