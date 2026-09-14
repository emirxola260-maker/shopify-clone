"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLayoutEffect, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { DraftStatus } from "@/server/modules/draft-orders/types";
import { DraftStatusBadge } from "../_lib/status-badges";
import { useOrderAction } from "../_lib/use-order-action";
import { deleteDraftOrdersAction } from "./actions";

type Row = {
  id: string;
  name: string;
  /** Pre-formatted on the server in the store's time zone. */
  dateLabel: string;
  dateTitle: string;
  status: DraftStatus;
  currencyCode: string;
  customerName: string | null;
  itemCount: number;
  totalPrice: number;
  orderId: string | null;
  orderName: string | null;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "open", label: "Open", status: "OPEN" },
  { key: "invoice_sent", label: "Invoice sent", status: "INVOICE_SENT" },
  { key: "completed", label: "Completed", status: "COMPLETED" },
] as const;

export function DraftsIndex(props: {
  handle: string;
  /** Deleting needs the orders write permission (the action re-checks it). */
  canWrite: boolean;
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
  tab: string;
  q: string;
}) {
  const { handle, canWrite, rows, total, page, pageSize, counts, tab } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(props.q);
  // keep the search box in sync when the URL changes from outside (back/forward, tab links)
  const [syncedQ, setSyncedQ] = useState(props.q);
  if (syncedQ !== props.q) {
    setSyncedQ(props.q);
    setQ(props.q);
  }
  const [navigating, start] = useTransition();
  const { pending: deleting, run } = useOrderAction();
  const pending = navigating || deleting;
  const [confirmDelete, setConfirmDelete] = useState(false);
  // a hidden (kept-mounted) route must not come back with its dialog still open
  useLayoutEffect(() => () => setConfirmDelete(false), []);

  const navigate = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const merged: Record<string, string | null> = { status: tab === "all" ? null : tab, q: props.q || null, page: null, ...changes };
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    setSelected(new Set());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const deletable = canWrite ? rows.filter((r) => r.status !== "COMPLETED") : [];
  const ids = deletable.filter((r) => selected.has(r.id)).map((r) => r.id);
  const allSelected = deletable.length > 0 && deletable.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(deletable.map((r) => r.id)));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const remove = () =>
    run(() => deleteDraftOrdersAction(handle, ids), {
      success: (count) => `${count} draft order${count === 1 ? "" : "s"} deleted`,
      onSuccess: () => {
        setConfirmDelete(false);
        setSelected(new Set());
      },
    });

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = rows.length ? (page - 1) * pageSize + 1 : 0;
  const to = rows.length ? from + rows.length - 1 : 0;

  return (
    <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--p-border)] px-2 pt-2" role="tablist" aria-label="Draft order views">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => navigate({ status: t.key === "all" ? null : t.key })}
            className={cn("rounded-t-lg px-3 py-2 text-[13px] font-medium", tab === t.key ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]")}
          >
            {t.label}
            {"status" in t && counts[t.status] ? <span className="ml-1.5 text-xs text-[var(--p-text-subdued)]">{counts[t.status]}</span> : null}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] p-2">
        <form
          role="search"
          className="relative min-w-60 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ q: q.trim() || null });
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search draft orders" aria-label="Search draft orders" className="h-8 pl-8" />
        </form>
      </div>

      {ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          <span className="font-medium">{ids.length} selected</span>
          <Button size="sm" variant="outline" className="text-[var(--p-critical)]" disabled={pending} onClick={() => setConfirmDelete(true)}>
            Delete draft orders
          </Button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="w-10 px-3 py-2">
                <Checkbox checked={allSelected} disabled={deletable.length === 0} onCheckedChange={toggleAll} aria-label="Select all draft orders on this page" />
              </th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Draft order</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Date</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Customer</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Status</th>
              <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={cn("border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]", selected.has(r.id) && "bg-[var(--p-surface-selected)]")}>
                <td className="px-3 py-2">
                  <Checkbox checked={selected.has(r.id)} disabled={!deletable.includes(r)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                </td>
                <td className="px-2 py-2">
                  <Link href={`/store/${handle}/orders/drafts/${r.id}`} className="font-semibold hover:underline">
                    {r.name}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]" title={r.dateTitle}>
                  {r.dateLabel}
                </td>
                <td className="max-w-48 truncate px-2 py-2">{r.customerName ?? <span className="text-[var(--p-text-subdued)]">No customer</span>}</td>
                <td className="whitespace-nowrap px-2 py-2">
                  <DraftStatusBadge status={r.status} />
                  {r.orderName &&
                    (r.orderId ? (
                      <Link href={`/store/${handle}/orders/${r.orderId}`} className="ml-2 text-xs text-[var(--p-link)] hover:underline">
                        {r.orderName}
                      </Link>
                    ) : (
                      <span className="ml-2 text-xs text-[var(--p-text-subdued)]">{r.orderName}</span>
                    ))}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatMoney(r.totalPrice, r.currencyCode)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-14 text-center">
                  <p className="font-medium">No draft orders found</p>
                  <p className="mt-1 text-[var(--p-text-subdued)]">Try changing the filters or search term.</p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-3 py-2">
        <span className="text-xs text-[var(--p-text-subdued)]">
          {rows.length ? `${from}–${to} of ${total}` : `0 of ${total}`} draft order{total === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1 || pending} onClick={() => navigate({ page: Math.min(page - 1, pages) > 1 ? String(Math.min(page - 1, pages)) : null })}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next page" disabled={page >= pages || pending} onClick={() => navigate({ page: String(page + 1) })}>
            <ChevronRight />
          </Button>
        </div>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !deleting && setConfirmDelete(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {ids.length} draft order{ids.length === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>This can’t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-[var(--p-critical)] text-white hover:bg-[var(--p-critical)]/90"
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
