"use client";

import { useId, useState } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { minorUnitDigits, parseMoney, toMajorString } from "@/lib/money";
import { cn } from "@/lib/utils";

export function Field({ label, htmlFor, help, error, children, className }: { label?: React.ReactNode; htmlFor?: string; help?: React.ReactNode; error?: string | null; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      {label && (
        <Label htmlFor={htmlFor} className="text-[13px] font-normal text-[var(--p-text)]">
          {label}
        </Label>
      )}
      {children}
      {help && !error && <p className="text-xs text-[var(--p-text-subdued)]">{help}</p>}
      {error && <p className="text-xs text-[var(--p-critical)]">{error}</p>}
    </div>
  );
}

/** Money input in major units; emits integer minor units (or null when empty and allowed). */
export function MoneyInput({
  value,
  onChange,
  currency,
  id,
  allowEmpty,
  placeholder,
  ariaLabel,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  currency: string;
  id?: string;
  allowEmpty?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(value == null ? "" : toMajorString(value, currency));
  // re-sync the visible text when the value changes from outside (e.g. Discard)
  const [synced, setSynced] = useState({ value, currency });
  if (synced.value !== value || synced.currency !== currency) {
    setSynced({ value, currency });
    if (parseMoney(text, currency) !== value) setText(value == null ? "" : toMajorString(value, currency));
  }
  const symbol = new Intl.NumberFormat("en", { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-[var(--p-text-subdued)]">{symbol}</span>
      <Input
        id={id}
        aria-label={ariaLabel}
        inputMode="decimal"
        className="pl-8"
        value={text}
        placeholder={placeholder ?? (0).toFixed(minorUnitDigits(currency))}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parseMoney(e.target.value, currency);
          if (e.target.value.trim() === "") onChange(allowEmpty ? null : 0);
          else if (parsed != null && parsed >= 0) onChange(parsed);
        }}
        onBlur={() => setText(value == null ? "" : toMajorString(value, currency))}
      />
    </div>
  );
}

/** Tag input: Enter or comma adds, backspace removes the last, suggestions from existing tags. */
export function TagInput({ value, onChange, suggestions = [], placeholder = "Find or create tags", ariaLabel }: { value: string[]; onChange: (v: string[]) => void; suggestions?: string[]; placeholder?: string; ariaLabel?: string }) {
  const [draft, setDraft] = useState("");
  const listId = useId();
  const add = (raw: string) => {
    const parts = raw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const lower = new Set(value.map((v) => v.toLowerCase()));
    onChange([...value, ...parts.filter((p) => !lower.has(p.toLowerCase()))]);
    setDraft("");
  };
  return (
    <div className="space-y-2">
      <Input
        aria-label={ariaLabel ?? "Tags"}
        list={listId}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setDraft(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(draft);
          } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => add(draft)}
      />
      <datalist id={listId}>
        {suggestions.filter((s) => !value.includes(s)).map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((tag) => (
            <li key={tag} className="inline-flex items-center gap-1 rounded-md bg-[var(--p-surface-selected)] py-0.5 pl-2 pr-1 text-xs">
              {tag}
              <button type="button" aria-label={`Remove ${tag}`} className="rounded p-0.5 hover:bg-black/10" onClick={() => onChange(value.filter((t) => t !== tag))}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Text input with a datalist of suggestions (vendor, product type). */
export function SuggestInput({ value, onChange, suggestions, id, placeholder }: { value: string; onChange: (v: string) => void; suggestions: string[]; id?: string; placeholder?: string }) {
  const listId = useId();
  return (
    <>
      <Input id={id} list={listId} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </>
  );
}

const TONES = {
  success: "bg-[var(--p-success-bg)] text-[#0c5132]",
  info: "bg-[var(--p-info-bg)] text-[#00527c]",
  warning: "bg-[var(--p-warning-bg)] text-[#4f4700]",
  critical: "bg-[var(--p-critical-bg)] text-[#8e1f0b]",
  neutral: "bg-[var(--p-surface-selected)] text-[var(--p-text)]",
} as const;

export function StatusBadge({ tone = "neutral", children }: { tone?: keyof typeof TONES; children: React.ReactNode }) {
  return <span className={cn("inline-flex items-center rounded-lg px-2 py-0.5 text-xs font-medium", TONES[tone])}>{children}</span>;
}

export function productStatusBadge(status: "ACTIVE" | "DRAFT" | "ARCHIVED") {
  return status === "ACTIVE" ? <StatusBadge tone="success">Active</StatusBadge> : status === "DRAFT" ? <StatusBadge tone="info">Draft</StatusBadge> : <StatusBadge>Archived</StatusBadge>;
}
