"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type MouseEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  FINANCIAL_STATUS_LABELS,
  FULFILLMENT_STATUS_LABELS,
  ORDER_FINANCIAL_STATUSES,
  ORDER_FULFILLMENT_STATUSES,
  financialStatusLabel,
  fulfillmentStatusLabel,
  type OrderFinancialStatus,
  type OrderFulfillmentStatus,
} from "@/lib/commerce/order-status";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { setOrdersArchivedAction } from "./actions";

export type OrdersTab = "all" | "unfulfilled" | "unpaid" | "open" | "archived";

export type OrderRow = {
  id: string;
  name: string;
  /** Pre-formatted on the server in the store's time zone. */
  dateLabel: string;
  dateTitle: string;
  customer: string | null;
  channel: string;
  total: number;
  originalTotal: number;
  currency: string;
  financialStatus: OrderFinancialStatus;
  fulfillmentStatus: OrderFulfillmentStatus;
  items: number;
  deliveryMethod: string | null;
  archived: boolean;
  cancelled: boolean;
};

const TABS: { key: OrdersTab; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unfulfilled", label: "Unfulfilled" },
  { key: "unpaid", label: "Unpaid" },
  { key: "open", label: "Open" },
  { key: "archived", label: "Archived" },
];

// ───────────── status badges ─────────────

type Tone = "yellow" | "orange" | "neutral" | "info";
type Progress = "incomplete" | "partial" | "complete";

const TONE_CLASS: Record<Tone, string> = {
  yellow: "bg-[var(--p-warning-bg)] text-[#4f4700]",
  orange: "bg-[#ffd6a4] text-[#5e4200]",
  neutral: "bg-[#ebebeb] text-[var(--p-text)]",
  info: "bg-[var(--p-info-bg)] text-[#00527c]",
};

const PAYMENT_BADGE: Record<OrderFinancialStatus, [Tone, Progress]> = {
  PENDING: ["orange", "partial"],
  AUTHORIZED: ["orange", "partial"],
  PARTIALLY_PAID: ["orange", "partial"],
  PAID: ["neutral", "complete"],
  PARTIALLY_REFUNDED: ["neutral", "partial"],
  REFUNDED: ["neutral", "complete"],
  VOIDED: ["neutral", "incomplete"],
};

const FULFILLMENT_BADGE: Record<OrderFulfillmentStatus, [Tone, Progress]> = {
  UNFULFILLED: ["yellow", "incomplete"],
  PARTIALLY_FULFILLED: ["yellow", "partial"],
  FULFILLED: ["neutral", "complete"],
  ON_HOLD: ["orange", "incomplete"],
  SCHEDULED: ["info", "incomplete"],
};

/** Small circle that fills up as the status progresses (empty ring → half → full). */
function ProgressMark({ progress }: { progress: Progress }) {
  return (
    <svg viewBox="0 0 12 12" className="size-3 shrink-0" aria-hidden="true">
      <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={progress === "incomplete" ? "2.2 1.35" : undefined} />
      {progress === "partial" && <path d="M6 3a3 3 0 0 1 0 6z" fill="currentColor" />}
      {progress === "complete" && <circle cx="6" cy="6" r="3" fill="currentColor" />}
    </svg>
  );
}

function OrderBadge({ tone, progress, children }: { tone: Tone; progress: Progress; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-lg py-0.5 pl-1.5 pr-2 text-xs font-medium", TONE_CLASS[tone])}>
      <ProgressMark progress={progress} />
      {children}
    </span>
  );
}

function PaymentBadge({ status }: { status: OrderFinancialStatus }) {
  const [tone, progress] = PAYMENT_BADGE[status] ?? ["neutral", "incomplete"];
  return (
    <OrderBadge tone={tone} progress={progress}>
      {financialStatusLabel(status)}
    </OrderBadge>
  );
}

function FulfillmentBadge({ status }: { status: OrderFulfillmentStatus }) {
  const [tone, progress] = FULFILLMENT_BADGE[status] ?? ["neutral", "incomplete"];
  return (
    <OrderBadge tone={tone} progress={progress}>
      {fulfillmentStatusLabel(status)}
    </OrderBadge>
  );
}

// ───────────── filter chips ─────────────

function FilterChip<T extends string>({ label, value, options, labels, onChange }: { label: string; value: T | null; options: readonly T[]; labels: Readonly<Record<T, string>>; onChange: (v: T | null) => void }) {
  const active = value != null;
  return (
    <div
      className={cn(
        "inline-flex h-7 items-stretch overflow-hidden rounded-lg border text-xs",
        active ? "border-[var(--p-border-strong)] bg-[var(--p-surface-selected)]" : "border-dashed border-[var(--p-border-strong)] bg-[var(--p-surface)]",
      )}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="inline-flex items-center gap-1 px-2.5 font-medium text-[var(--p-text)] hover:bg-[var(--p-surface-hover)]">
            {label}
            {active && <span className="font-normal text-[var(--p-text-subdued)]">: {labels[value]}</span>}
            <ChevronDown className="size-3.5 text-[var(--p-text-subdued)]" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuLabel className="text-xs text-[var(--p-text-subdued)]">{label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={value ?? ""} onValueChange={(v) => onChange((v || null) as T | null)}>
            {options.map((o) => (
              <DropdownMenuRadioItem key={o} value={o} className="text-[13px]">
                {labels[o]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {active && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-[13px] text-[var(--p-link)]" onClick={() => onChange(null)}>
                Clear
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {active && (
        <button
          type="button"
          aria-label={`Clear ${label.toLowerCase()} filter`}
          onClick={() => onChange(null)}
          className="grid place-items-center border-l border-[var(--p-border-strong)] px-1.5 text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)] hover:text-[var(--p-text)]"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

// ───────────── index ─────────────

export function OrdersIndex(props: {
  handle: string;
  rows: OrderRow[];
  total: number;
  page: number;
  pageSize: number;
  tab: OrdersTab;
  q: string;
  payment: OrderFinancialStatus | null;
  fulfillment: OrderFulfillmentStatus | null;
}) {
  const { handle, rows, total, page, pageSize, tab, payment, fulfillment } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(props.q);
  // keep the search box in sync when the URL changes from outside (back/forward, tab links)
  const [syncedQ, setSyncedQ] = useState(props.q);
  if (syncedQ !== props.q) {
    setSyncedQ(props.q);
    setQ(props.q);
  }

  const navigate = (changes: Record<string, string | null>) => {
    const current: Record<string, string | null> = {
      tab: tab === "all" ? null : tab,
      q: props.q || null,
      payment: payment?.toLowerCase() ?? null,
      fulfillment: fulfillment?.toLowerCase() ?? null,
    };
    const merged: Record<string, string | null> = { ...current, page: null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    setSelected(new Set());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const visibleIds = rows.map((r) => r.id);
  const ids = visibleIds.filter((id) => selected.has(id));
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const allSelected = rows.length > 0 && ids.length === rows.length;
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(visibleIds));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const setArchived = (archived: boolean) =>
    start(async () => {
      const res = await setOrdersArchivedAction(handle, ids, archived);
      if (!res.ok) return void toast.error(res.error);
      const noun = `${res.data} order${res.data === 1 ? "" : "s"}`;
      toast.success(archived ? `Archived ${noun}` : `Unarchived ${noun}`);
      setSelected(new Set());
      router.refresh();
    });

  const openRow = (e: MouseEvent<HTMLTableRowElement>, id: string) => {
    if ((e.target as HTMLElement).closest("a, button, input, label, [role='checkbox']")) return;
    if (e.metaKey || e.ctrlKey) window.open(`/store/${handle}/orders/${id}`, "_blank");
    else router.push(`/store/${handle}/orders/${id}`);
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const prevPage = Math.min(page - 1, pages);
  const from = rows.length ? (page - 1) * pageSize + 1 : 0;
  const to = rows.length ? from + rows.length - 1 : 0;
  const filtered = Boolean(props.q || payment || fulfillment);

  return (
    <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--p-border)] px-2 pt-2" role="tablist" aria-label="Order views">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => navigate({ tab: t.key === "all" ? null : t.key })}
            className={cn(
              "rounded-t-lg px-3 py-2 text-[13px] font-medium",
              tab === t.key ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="space-y-2 border-b border-[var(--p-border)] p-2">
        <form
          role="search"
          className="relative"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ q: q.trim() || null });
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by order number, customer or email" aria-label="Search orders" className="h-8 pl-8 pr-8" />
          {q && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQ("");
                if (props.q) navigate({ q: null });
              }}
              className="absolute right-2 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]"
            >
              <X className="size-3.5" />
            </button>
          )}
        </form>
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterChip
            label="Payment status"
            value={payment}
            options={ORDER_FINANCIAL_STATUSES}
            labels={FINANCIAL_STATUS_LABELS}
            onChange={(v) => navigate({ payment: v?.toLowerCase() ?? null })}
          />
          <FilterChip
            label="Fulfillment status"
            value={fulfillment}
            options={ORDER_FULFILLMENT_STATUSES}
            labels={FULFILLMENT_STATUS_LABELS}
            onChange={(v) => navigate({ fulfillment: v?.toLowerCase() ?? null })}
          />
          {filtered && (
            <button type="button" className="px-1.5 text-xs text-[var(--p-link)] hover:underline" onClick={() => navigate({ q: null, payment: null, fulfillment: null })}>
              Clear all
            </button>
          )}
        </div>
      </div>

      {ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          <span className="font-medium">{ids.length} selected</span>
          {selectedRows.some((r) => !r.archived) && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setArchived(true)}>
              Archive orders
            </Button>
          )}
          {selectedRows.some((r) => r.archived) && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setArchived(false)}>
              Unarchive orders
            </Button>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="w-10 px-3 py-2">
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} disabled={rows.length === 0} aria-label="Select all orders on this page" />
              </th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Order</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Date</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Customer</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Channel</th>
              <th className="whitespace-nowrap px-2 py-2 text-right font-medium">Total</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Payment status</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Fulfillment status</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Items</th>
              <th className="whitespace-nowrap px-2 py-2 pr-4 font-medium">Delivery method</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                onClick={(e) => openRow(e, r.id)}
                className={cn("cursor-pointer border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]", selected.has(r.id) && "bg-[var(--p-surface-selected)]")}
              >
                <td className="px-3 py-2">
                  <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select order ${r.name}`} />
                </td>
                <td className="whitespace-nowrap px-2 py-2">
                  <span className="inline-flex items-center gap-1.5">
                    <Link href={`/store/${handle}/orders/${r.id}`} className={cn("font-semibold hover:underline", r.cancelled && "text-[var(--p-text-subdued)] line-through")}>
                      {r.name}
                    </Link>
                    {r.archived && <span className="rounded-md bg-[var(--p-surface-selected)] px-1.5 text-[11px] text-[var(--p-text-subdued)]">Archived</span>}
                    {r.cancelled && <span className="rounded-md bg-[var(--p-surface-selected)] px-1.5 text-[11px] text-[var(--p-text-subdued)]">Cancelled</span>}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]" title={r.dateTitle}>
                  {r.dateLabel}
                </td>
                <td className="max-w-48 truncate px-2 py-2">{r.customer ?? <span className="text-[var(--p-text-subdued)]">No customer</span>}</td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{r.channel}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                  {r.total !== r.originalTotal && <s className="mr-1.5 text-[var(--p-text-subdued)]">{formatMoney(r.originalTotal, r.currency)}</s>}
                  {formatMoney(r.total, r.currency)}
                </td>
                <td className="px-2 py-2">
                  <PaymentBadge status={r.financialStatus} />
                </td>
                <td className="px-2 py-2">
                  <FulfillmentBadge status={r.fulfillmentStatus} />
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">
                  {r.items} item{r.items === 1 ? "" : "s"}
                </td>
                <td className="whitespace-nowrap px-2 py-2 pr-4 text-[var(--p-text-subdued)]">{r.deliveryMethod ?? "—"}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-14 text-center">
                  <p className="font-medium">No orders found</p>
                  <p className="mt-1 text-[var(--p-text-subdued)]">{filtered || tab !== "all" ? "Try changing the filters or search term." : "There are no orders on this page."}</p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-3 py-2">
        <span className="text-xs text-[var(--p-text-subdued)]">
          {rows.length ? `${from}–${to} of ${total}` : `0 of ${total}`} order{total === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1 || pending} onClick={() => navigate({ page: prevPage > 1 ? String(prevPage) : null })}>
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
