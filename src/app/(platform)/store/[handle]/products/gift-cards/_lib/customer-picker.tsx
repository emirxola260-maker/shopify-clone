"use client";

import { useEffect, useId, useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchGiftCardCustomersAction } from "../actions";
import type { PickerCustomer } from "./types";

type Results = { rows: PickerCustomer[]; error: null } | { rows: []; error: string };

/**
 * Attach a store customer to a gift card: the chosen customer with a remove button, or a search box
 * (name, email or phone) with a result list. Only customers of this store are ever returned.
 */
export function CustomerPicker({ handle, value, onChange, disabled, error }: { handle: string; value: PickerCustomer | null; onChange: (c: PickerCustomer | null) => void; disabled?: boolean; error?: string | null }) {
  if (value) {
    return (
      <div className="flex items-start justify-between gap-2 text-[13px]">
        <div className="min-w-0">
          <p className="truncate font-medium text-[var(--p-link)]">{value.name}</p>
          {value.email && value.email !== value.name && <p className="truncate text-[var(--p-text-subdued)]">{value.email}</p>}
        </div>
        {!disabled && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove customer" onClick={() => onChange(null)}>
            <X className="size-4" aria-hidden />
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <CustomerSearch handle={handle} onSelect={onChange} disabled={disabled} />
      {error && <p className="text-xs text-[var(--p-critical)]">{error}</p>}
    </div>
  );
}

function CustomerSearch({ handle, onSelect, disabled }: { handle: string; onSelect: (c: PickerCustomer) => void; disabled?: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Results | null>(null);
  const listId = useId();
  const term = q.trim();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = setTimeout(() => {
      searchGiftCardCustomersAction(handle, term)
        .then((res) => !cancelled && setResults(res.ok ? { rows: res.data, error: null } : { rows: [], error: res.error }))
        .catch(() => !cancelled && setResults({ rows: [], error: "Customers couldn't be loaded. Try again." }));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [handle, term, open]);

  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
      <Input
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label="Search customers"
        placeholder="Search customers"
        className="pl-8"
        value={q}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "Enter") e.preventDefault();
        }}
      />
      {open && (
        // mousedown would blur the input (closing the list) before the click lands
        <ul
          id={listId}
          role="listbox"
          aria-label="Customer search results"
          onMouseDown={(e) => e.preventDefault()}
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-lg border border-[var(--p-border)] bg-[var(--p-surface)] p-1 shadow-lg"
        >
          {results === null && <li className="px-2 py-3 text-center text-[13px] text-[var(--p-text-subdued)]">Loading…</li>}
          {results?.error && <li className="px-2 py-3 text-center text-[13px] text-[var(--p-critical)]">{results.error}</li>}
          {results?.rows.map((c) => (
            <li key={c.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-[var(--p-surface-hover)]"
                onClick={() => {
                  onSelect(c);
                  setQ("");
                  setOpen(false);
                }}
              >
                <span className="block font-medium">{c.name}</span>
                {c.email && c.email !== c.name && <span className="block text-xs text-[var(--p-text-subdued)]">{c.email}</span>}
              </button>
            </li>
          ))}
          {results && !results.error && results.rows.length === 0 && (
            <li className="px-2 py-3 text-center text-[13px] text-[var(--p-text-subdued)]">{term ? "No customers found" : "No customers yet"}</li>
          )}
        </ul>
      )}
    </div>
  );
}
