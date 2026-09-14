"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { KIND_LABELS, type DiscountKind, type DiscountStatus } from "@/lib/schemas/discount";
import { cn } from "@/lib/utils";
import { deleteDiscountsAction, setDiscountsActiveAction } from "./actions";
import { DiscountStatusBadge } from "./status-badge";
import { CLASS_LABELS } from "./summary";

export type DiscountRow = {
  id: string;
  title: string;
  method: "CODE" | "AUTOMATIC";
  kind: DiscountKind;
  status: DiscountStatus;
  usageCount: number;
  usageLimit: number | null;
  summary: string;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "scheduled", label: "Scheduled" },
  { key: "expired", label: "Expired" },
] as const;

export function DiscountsIndex({ handle, rows, tab, q: initialQ }: { handle: string; rows: DiscountRow[]; tab: string; q: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(initialQ);
  const [pending, start] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const navigate = (changes: Record<string, string | null>) => {
    const merged: Record<string, string | null> = { status: tab === "all" ? null : tab, q: initialQ || null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    setSelected(new Set());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const visibleIds = rows.map((r) => r.id);
  const ids = visibleIds.filter((id) => selected.has(id));
  const allSelected = rows.length > 0 && ids.length === rows.length;
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(visibleIds));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const bulk = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    start(async () => {
      const res = await fn().catch(() => ({ ok: false, error: "Something went wrong. Check your connection and try again." }));
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong");
      toast.success(success);
      setSelected(new Set());
      router.refresh();
    });
  const noun = (n: number) => `discount${n === 1 ? "" : "s"}`;

  return (
    <div className={cn("p-card overflow-hidden", pending && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--p-border)] px-2 pt-2" role="tablist" aria-label="Discount status">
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
          </button>
        ))}
      </div>
      <form
        className="relative border-b border-[var(--p-border)] p-2"
        onSubmit={(e) => {
          e.preventDefault();
          navigate({ q: q.trim() || null });
        }}
      >
        <Search className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search discounts by title or code" aria-label="Search discounts" className="h-8 pl-8" />
      </form>

      {ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          <span className="font-medium">{ids.length} selected</span>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => bulk(() => setDiscountsActiveAction(handle, ids, true), `${ids.length} ${noun(ids.length)} activated`)}>
            Activate discounts
          </Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => bulk(() => setDiscountsActiveAction(handle, ids, false), `${ids.length} ${noun(ids.length)} deactivated`)}>
            Deactivate discounts
          </Button>
          <Button size="sm" variant="outline" disabled={pending} className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
            Delete discounts
          </Button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="w-10 px-3 py-2">
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all discounts" />
              </th>
              <th className="px-2 py-2 font-medium">Title</th>
              <th className="px-2 py-2 font-medium">Status</th>
              <th className="px-2 py-2 font-medium">Method</th>
              <th className="px-2 py-2 font-medium">Type</th>
              <th className="px-2 py-2 text-right font-medium">Used</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={cn("border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]", selected.has(r.id) && "bg-[var(--p-surface-selected)]")}>
                <td className="px-3 py-2.5 align-top">
                  <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.title}`} />
                </td>
                <td className="max-w-md px-2 py-2.5">
                  <Link href={`/store/${handle}/discounts/${r.id}`} className="font-semibold hover:underline">
                    {r.title}
                  </Link>
                  {r.summary && <p className="truncate text-xs text-[var(--p-text-subdued)]">{r.summary}</p>}
                </td>
                <td className="px-2 py-2.5">
                  <DiscountStatusBadge status={r.status} />
                </td>
                <td className="px-2 py-2.5 text-[var(--p-text-subdued)]">{r.method === "CODE" ? "Code" : "Automatic"}</td>
                <td className="px-2 py-2.5">
                  <span className="block">{KIND_LABELS[r.kind]}</span>
                  <span className="block text-xs text-[var(--p-text-subdued)]">{CLASS_LABELS[r.kind]}</span>
                </td>
                <td className="px-2 py-2.5 text-right text-[var(--p-text-subdued)] tabular-nums">
                  {r.usageCount} used{r.usageLimit ? ` of ${r.usageLimit}` : ""}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-14 text-center text-[var(--p-text-subdued)]">
                  No discounts found. Try changing the filters or search term.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {ids.length} {noun(ids.length)}?
            </AlertDialogTitle>
            <AlertDialogDescription>Customers won’t be able to use {ids.length === 1 ? "this discount" : "these discounts"} anymore. This can’t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90" onClick={() => bulk(() => deleteDiscountsAction(handle, ids), `${ids.length} ${noun(ids.length)} deleted`)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
