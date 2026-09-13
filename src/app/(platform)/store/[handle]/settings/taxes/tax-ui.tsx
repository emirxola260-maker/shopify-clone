"use client";

import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { countryCodeProblem, isCountryCode } from "./countries";

/** A rate row as the client sees it: the server converts ppm to a percent number. */
export type TaxRateRow = { id: string; countryCode: string; countryName: string; provinceCode: string | null; title: string; percent: number };
export type TaxOverrideRow = { id: string; isShipping: boolean; collectionId: string | null; collectionTitle: string | null; countryCode: string; countryName: string; provinceCode: string | null; percent: number };

export const PERCENT_ERROR = "Enter a rate from 0 to 100 with up to 4 decimals";

/** Parse a rate typed by the merchant ("7.25", "7,25", "7.25 %", ".5"); null unless 0–100 with at most 4 decimals. */
export function parsePercent(text: string): number | null {
  // a lone comma is a decimal separator ("7,5" where VAT is written that way); no thousands in a percent
  const s = text.trim().replace(/\s*%$/, "").replace(/^(\d*),(\d+)$/, "$1.$2");
  if (!/^(?:\d{1,3}(?:\.\d{0,4})?|\.\d{1,4})$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

const percentFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });
export const formatPercent = (percent: number) => `${percentFormat.format(percent)}%`;

/** The percent as the edit field shows it: plain digits, no grouping ("8.875"). */
export const percentInputValue = (percent: number) => String(percent);

/** English country name for an ISO country code, for live hints while typing (null when not a country). */
export function countryHint(code: string): string | null {
  const c = code.trim().toUpperCase();
  // ISO list first: Intl also names aliases like "UK", which addresses never use
  if (!isCountryCode(c) || typeof Intl.DisplayNames !== "function") return null;
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(c);
    return name && name !== c ? name : null;
  } catch {
    return null;
  }
}

/** Help under a country code field: the country's name, what's wrong with a 2-letter code, or the format. */
export function countryHelp(code: string): string {
  const c = code.trim().toUpperCase();
  return countryHint(c) ?? (c.length === 2 ? countryCodeProblem(c) : null) ?? "2-letter code, e.g. US, DE, AU";
}

export const regionLabel = (provinceCode: string | null) => provinceCode ?? "All regions";

/** Percent field with a trailing % adornment. */
export function PercentInput({ id, value, onChange, invalid, describedBy }: { id: string; value: string; onChange: (v: string) => void; invalid?: boolean; describedBy?: string }) {
  return (
    <div className="relative">
      <Input id={id} inputMode="decimal" autoComplete="off" className="pr-8" placeholder="0" aria-invalid={invalid || undefined} aria-describedby={describedBy} value={value} onChange={(e) => onChange(e.target.value)} />
      <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--p-text-subdued)]">
        %
      </span>
    </div>
  );
}

/** Uppercase code field (country / region); keeps what the merchant typed, minus spaces. */
export function CodeInput({ id, value, onChange, maxLength, placeholder, invalid, describedBy }: { id: string; value: string; onChange: (v: string) => void; maxLength: number; placeholder?: string; invalid?: boolean; describedBy?: string }) {
  return (
    <Input
      id={id}
      autoComplete="off"
      spellCheck={false}
      maxLength={maxLength}
      className="uppercase placeholder:normal-case"
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      value={value}
      onChange={(e) => onChange(e.target.value.toUpperCase().replace(/\s+/g, ""))}
    />
  );
}

/** Destructive confirmation; `open` is separate from the subject so the text stays put while it animates out. */
export function ConfirmDelete({ open, onOpenChange, title, description, onConfirm, pending }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description: React.ReactNode; onConfirm: () => void; pending: boolean }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          {/* preventDefault keeps the dialog open while the delete runs; the caller closes it on success */}
          <AlertDialogAction
            // `!`: Button's asChild Slot concatenates classes without tailwind-merge, so bg-primary would otherwise win
            className="bg-[var(--p-critical)]! text-white! hover:bg-[var(--p-critical)]/90!"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
          >
            {pending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
