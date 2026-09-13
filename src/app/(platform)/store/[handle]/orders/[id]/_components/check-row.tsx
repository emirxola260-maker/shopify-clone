"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

/** Checkbox with its label and optional help text (Polaris choice layout). */
export function CheckRow({ id, label, help, checked, disabled, onChange }: { id: string; label: string; help?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" aria-describedby={help ? `${id}-help` : undefined} />
      <div className="grid gap-0.5">
        <Label htmlFor={id} className="text-[13px] font-normal">
          {label}
        </Label>
        {help && (
          <p id={`${id}-help`} className="text-xs text-[var(--p-text-subdued)]">
            {help}
          </p>
        )}
      </div>
    </div>
  );
}
