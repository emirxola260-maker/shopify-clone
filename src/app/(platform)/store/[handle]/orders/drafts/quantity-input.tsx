"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Whole-number quantity field. The text can be cleared while typing; only values of at least 1 are
 * committed, and leaving the field restores the committed value.
 */
export function QuantityInput({ value, onChange, label, className, disabled }: { value: number; onChange: (n: number) => void; label: string; className?: string; disabled?: boolean }) {
  const [text, setText] = useState(String(value));
  const [synced, setSynced] = useState(value);
  if (synced !== value) {
    setSynced(value);
    setText(String(value));
  }
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={1}
      step={1}
      aria-label={label}
      disabled={disabled}
      className={cn("h-8 w-20 px-2 text-right tabular-nums", className)}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 100_000) onChange(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}
