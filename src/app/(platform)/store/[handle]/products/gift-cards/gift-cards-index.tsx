"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { GiftCardStatusBadge } from "./_lib/status-badge";
import type { GiftCardRow } from "./_lib/types";

export type GiftCardsTab = "all" | "active" | "deactivated" | "expired" | "empty";

const TABS: { key: GiftCardsTab; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "deactivated", label: "Deactivated" },
  { key: "expired", label: "Expired" },
  { key: "empty", label: "Empty" },
];

/** Gift cards index table: status tabs, search, the cards of this page and pagination (all in the URL). */
export function GiftCardsIndex(props: { handle: string; rows: GiftCardRow[]; total: number; page: number; pageSize: number; q: string; tab: GiftCardsTab }) {
  const { handle, rows, total, page, pageSize, tab } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startNav] = useTransition();

  // the search box follows the URL when it changes from outside (tabs, back/forward)
  const [q, setQ] = useState(props.q);
  const [syncedQ, setSyncedQ] = useState(props.q);
  if (syncedQ !== props.q) {
    setSyncedQ(props.q);
    setQ(props.q);
  }

  const navigate = (changes: Record<string, string | null>) => {
    const merged: Record<string, string | null> = { status: tab === "all" ? null : tab, q: props.q || null, page: null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    startNav(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const openRow = (e: MouseEvent<HTMLTableRowElement>, id: string) => {
    if ((e.target as HTMLElement).closest("a, button, input")) return;
    if (e.metaKey || e.ctrlKey) window.open(`/store/${handle}/products/gift-cards/${id}`, "_blank");
    else router.push(`/store/${handle}/products/gift-cards/${id}`);
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = rows.length ? (page - 1) * pageSize + 1 : 0;
  const to = rows.length ? from + rows.length - 1 : 0;
  const filtered = Boolean(props.q) || tab !== "all";

  return (
    <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--p-border)] px-2 pt-2" role="tablist" aria-label="Gift card status">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.key === tab}
            onClick={() => navigate({ status: t.key === "all" ? null : t.key })}
            className={cn("rounded-t-lg px-3 py-2 text-[13px] font-medium", t.key === tab ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]")}
          >
            {t.label}
          </button>
        ))}
      </div>

      <form
        role="search"
        className="relative border-b border-[var(--p-border)] p-2"
        onSubmit={(e) => {
          e.preventDefault();
          navigate({ q: q.trim() || null });
        }}
      >
        <Search className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
        <Input value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} placeholder="Search by last 4 characters, customer or recipient" aria-label="Search gift cards" className="h-8 pr-8 pl-8" />
        {q && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQ("");
              if (props.q) navigate({ q: null });
            }}
            className="absolute top-1/2 right-4 grid size-5 -translate-y-1/2 place-items-center rounded text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </form>

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]" aria-label="Gift cards">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Code</th>
              <th className="px-2 py-2 font-medium whitespace-nowrap">Status</th>
              <th className="px-2 py-2 font-medium whitespace-nowrap">Customer</th>
              <th className="px-2 py-2 font-medium whitespace-nowrap">Recipient</th>
              <th className="px-2 py-2 font-medium whitespace-nowrap">Date issued</th>
              <th className="px-2 py-2 font-medium whitespace-nowrap">Expires</th>
              <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Initial value</th>
              <th className="px-2 py-2 pr-4 text-right font-medium whitespace-nowrap">Balance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={(e) => openRow(e, r.id)} className="cursor-pointer border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                <td className="px-3 py-2 whitespace-nowrap">
                  <Link href={`/store/${handle}/products/gift-cards/${r.id}`} className="font-semibold tabular-nums hover:underline">
                    {r.code}
                  </Link>
                </td>
                <td className="px-2 py-2">
                  <GiftCardStatusBadge state={r.state} />
                </td>
                <td className="max-w-48 truncate px-2 py-2">{r.customer ?? <span className="text-[var(--p-text-subdued)]">—</span>}</td>
                <td className="max-w-48 truncate px-2 py-2">{r.recipient ?? <span className="text-[var(--p-text-subdued)]">—</span>}</td>
                <td className="px-2 py-2 whitespace-nowrap text-[var(--p-text-subdued)]" title={r.issuedTitle}>
                  {r.issued}
                </td>
                <td className="px-2 py-2 whitespace-nowrap text-[var(--p-text-subdued)]">{r.expires ?? "Never"}</td>
                <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{formatMoney(r.initialValue, r.currency)}</td>
                <td className="px-2 py-2 pr-4 text-right whitespace-nowrap tabular-nums">{formatMoney(r.balance, r.currency)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-14 text-center">
                  <p className="font-medium">No gift cards found</p>
                  <p className="mt-1 text-[var(--p-text-subdued)]">{filtered ? "Try changing the search or choosing another tab." : "There are no gift cards on this page."}</p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-3 py-2">
        <span className="text-xs text-[var(--p-text-subdued)]" data-testid="gift-cards-count">
          {rows.length ? `${from}–${to} of ${total}` : `0 of ${total}`} gift card{total === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1 || pending} onClick={() => navigate({ page: page - 1 > 1 ? String(Math.min(page - 1, pages)) : null })}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next page" disabled={page >= pages || pending} onClick={() => navigate({ page: String(page + 1) })}>
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
