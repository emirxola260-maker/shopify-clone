"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { StatusBadge } from "@/components/admin/fields";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { DraftStatus } from "@/server/modules/draft-orders/types";
import { deleteDraftOrdersAction } from "./actions";
import { DRAFT_STATUS_LABEL, DRAFT_STATUS_TONE } from "./format";

type Row = {
  id: string;
  name: string;
  createdAt: string;
  status: DraftStatus;
  currencyCode: string;
  customerName: string | null;
  itemCount: number;
  totalPrice: number;
  orderName: string | null;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "open", label: "Open", status: "OPEN" },
  { key: "invoice_sent", label: "Invoice sent", status: "INVOICE_SENT" },
  { key: "completed", label: "Completed", status: "COMPLETED" },
] as const;

export function DraftsIndex(props: { handle: string; rows: Row[]; total: number; page: number; pageSize: number; counts: Record<string, number>; tab: string; q: string }) {
  const { handle, rows, total, page, pageSize, counts, tab } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(props.q);
  const [pending, start] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const navigate = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const merged: Record<string, string | null> = { status: tab === "all" ? null : tab, q: props.q || null, page: null, ...changes };
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    setSelected(new Set());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const deletable = rows.filter((r) => r.status !== "COMPLETED");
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
    start(async () => {
      const res = await deleteDraftOrdersAction(handle, [...selected]);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${res.data} draft order${res.data === 1 ? "" : "s"} deleted`);
      setSelected(new Set());
      router.refresh();
    });
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className={cn("p-card overflow-hidden", pending && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--p-border)] px-2 pt-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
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
          className="relative min-w-60 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ q: q.trim() || null });
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search draft orders" aria-label="Search draft orders" className="h-8 pl-8" />
        </form>
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          <span className="font-medium">{selected.size} selected</span>
          <Button size="sm" variant="outline" className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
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
              <th className="px-2 py-2 font-medium">Draft order</th>
              <th className="px-2 py-2 font-medium">Date</th>
              <th className="px-2 py-2 font-medium">Customer</th>
              <th className="px-2 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={cn("border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]", selected.has(r.id) && "bg-[var(--p-surface-selected)]")}>
                <td className="px-3 py-2">
                  <Checkbox checked={selected.has(r.id)} disabled={r.status === "COMPLETED"} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                </td>
                <td className="px-2 py-2">
                  <Link href={`/store/${handle}/orders/drafts/${r.id}`} className="font-semibold hover:underline">
                    {r.name}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{r.createdAt}</td>
                <td className="px-2 py-2">{r.customerName ?? <span className="text-[var(--p-text-subdued)]">No customer</span>}</td>
                <td className="px-2 py-2">
                  <StatusBadge tone={DRAFT_STATUS_TONE[r.status]}>{DRAFT_STATUS_LABEL[r.status]}</StatusBadge>
                  {r.orderName && <span className="ml-2 text-xs text-[var(--p-text-subdued)]">{r.orderName}</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatMoney(r.totalPrice, r.currencyCode)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-14 text-center text-[var(--p-text-subdued)]">
                  No draft orders found. Try changing the filters or search term.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-center gap-2 border-t border-[var(--p-border)] p-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => navigate({ page: String(page - 1) })}>
            Previous
          </Button>
          <span className="text-xs text-[var(--p-text-subdued)]">
            Page {page} of {pages}
          </span>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => navigate({ page: String(page + 1) })}>
            Next
          </Button>
        </div>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {selected.size} draft order{selected.size === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>This can’t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
