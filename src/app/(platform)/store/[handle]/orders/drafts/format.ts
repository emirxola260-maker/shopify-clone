import type { DraftAddressForm, DraftStatus } from "@/server/modules/draft-orders/types";

/** Shared display helpers for the drafts admin (client-safe). */

export const DRAFT_STATUS_LABEL: Record<DraftStatus, string> = { OPEN: "Open", INVOICE_SENT: "Invoice sent", COMPLETED: "Completed" };
export const DRAFT_STATUS_TONE = { OPEN: "info", INVOICE_SENT: "warning", COMPLETED: "success" } as const;

/** "Sep 13, 2026 at 3:04 PM" in the store's time zone. */
export function formatDraftDate(date: Date, timeZone: string) {
  const d = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(date);
  const t = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
  return `${d} at ${t}`;
}

const regionNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

export function countryName(code: string) {
  if (!code) return "";
  try {
    return regionNames?.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export function addressLines(a: DraftAddressForm | null): string[] {
  if (!a) return [];
  return [
    [a.firstName, a.lastName].filter(Boolean).join(" "),
    a.company,
    [a.address1, a.address2].filter(Boolean).join(", "),
    [a.city, a.provinceCode, a.zip].filter(Boolean).join(" "),
    countryName(a.countryCode),
    a.phone,
  ].filter((x) => x && x.trim());
}
