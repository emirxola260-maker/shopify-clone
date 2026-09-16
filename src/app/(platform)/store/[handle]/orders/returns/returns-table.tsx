import Link from "next/link";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Card } from "@/components/admin/page";
import { cn } from "@/lib/utils";
import type { ReturnStatus } from "@/lib/commerce/returns";
import { ReturnStatusBadge } from "../_lib/status-badges";

type Row = {
  id: string;
  name: string;
  status: ReturnStatus;
  dateLabel: string;
  dateTitle: string;
  orderId: string;
  orderName: string;
  customerName: string | null;
  itemCount: number;
  receivedCount: number;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "requested", label: "Requested", status: "REQUESTED" },
  { key: "open", label: "Open", status: "OPEN" },
  { key: "closed", label: "Closed", status: "CLOSED" },
  { key: "declined", label: "Declined", status: "DECLINED" },
] as const;

/**
 * The Returns list. There is no separate return detail route: a row links to its order, which is
 * where the return card, its actions and its history live. Server-rendered — tabs, search and
 * paging are plain links and a GET form, so nothing here needs to ship JavaScript.
 */
export function ReturnsTable({
  handle,
  rows,
  counts,
  total,
  page,
  pageSize,
  tab,
  q,
}: {
  handle: string;
  rows: Row[];
  counts: Record<string, number>;
  total: number;
  page: number;
  pageSize: number;
  tab: string;
  q: string;
}) {
  const base = `/store/${handle}/orders/returns`;
  const href = (changes: Record<string, string | number | null>) => {
    const sp = new URLSearchParams();
    const merged: Record<string, string | number | null> = { status: tab === "all" ? null : tab, q: q || null, page: null, ...changes };
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, String(v));
    return `${base}${sp.size ? `?${sp}` : ""}`;
  };
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] px-3 py-2">
        <nav aria-label="Filter returns" className="flex flex-wrap gap-1">
          {TABS.map((t) => {
            const count = t.key === "all" ? counts.all : (counts[t.status] ?? 0);
            return (
              <Link
                key={t.key}
                href={href({ status: t.key === "all" ? null : t.key, page: null })}
                aria-current={tab === t.key ? "page" : undefined}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-[13px] font-medium",
                  tab === t.key ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]",
                )}
              >
                {t.label}
                {count > 0 && <span className="ml-1.5 text-xs text-[var(--p-text-subdued)]">{count}</span>}
              </Link>
            );
          })}
        </nav>
        <form action={base} className="ml-auto flex items-center gap-1">
          {tab !== "all" && <input type="hidden" name="status" value={tab} />}
          <span className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--p-border-strong)] bg-white px-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
            <Search className="size-3.5 text-[var(--p-text-subdued)]" aria-hidden />
            <input name="q" defaultValue={q} aria-label="Search returns" placeholder="Return or order" className="w-40 bg-transparent text-[13px] outline-none" />
          </span>
        </form>
      </div>

      {rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-[13px] text-[var(--p-text-subdued)]">No returns match this filter.</p>
      ) : (
        <table className="w-full text-[13px]">
          <thead className="text-left text-xs text-[var(--p-text-subdued)]">
            <tr className="border-b border-[var(--p-border)]">
              <th className="px-4 py-2 font-medium">Return</th>
              <th className="px-4 py-2 font-medium">Order</th>
              <th className="px-4 py-2 font-medium">Customer</th>
              <th className="px-4 py-2 font-medium">Items</th>
              <th className="px-4 py-2 font-medium">Received</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Date</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-[var(--p-border)] last:border-b-0 hover:bg-[var(--p-surface-hover)]">
                <td className="px-4 py-2.5 font-medium">
                  <Link href={`/store/${handle}/orders/${r.orderId}#return-${r.id}`} className="text-[var(--p-link)] hover:underline">
                    {r.name}
                  </Link>
                </td>
                <td className="px-4 py-2.5">
                  <Link href={`/store/${handle}/orders/${r.orderId}`} className="hover:underline">
                    {r.orderName}
                  </Link>
                </td>
                <td className="px-4 py-2.5 text-[var(--p-text-subdued)]">{r.customerName ?? "—"}</td>
                <td className="px-4 py-2.5 tabular-nums">{r.itemCount}</td>
                <td className="px-4 py-2.5 tabular-nums">{r.receivedCount}</td>
                <td className="px-4 py-2.5">
                  <ReturnStatusBadge status={r.status} />
                </td>
                <td className="px-4 py-2.5 text-[var(--p-text-subdued)]" title={r.dateTitle}>
                  {r.dateLabel}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {total > pageSize && (
        <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-4 py-2 text-[13px] text-[var(--p-text-subdued)]">
          <span>
            {from}–{to} of {total}
          </span>
          <span className="flex gap-1">
            <PageLink href={href({ page: page - 1 })} disabled={page <= 1} label="Previous page">
              <ChevronLeft className="size-4" aria-hidden />
            </PageLink>
            <PageLink href={href({ page: page + 1 })} disabled={to >= total} label="Next page">
              <ChevronRight className="size-4" aria-hidden />
            </PageLink>
          </span>
        </div>
      )}
    </Card>
  );
}

function PageLink({ href, disabled, label, children }: { href: string; disabled: boolean; label: string; children: React.ReactNode }) {
  if (disabled) {
    return (
      <span aria-disabled className="grid size-7 place-items-center rounded-md opacity-40" aria-label={label}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} aria-label={label} className="grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]">
      {children}
    </Link>
  );
}
