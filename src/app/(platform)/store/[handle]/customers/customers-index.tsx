"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Field, TagInput } from "@/components/admin/fields";
import { buildSegmentWhere, formatSegmentError, SEGMENT_FIELD_HELP, type SegmentQueryErrorInfo } from "@/lib/customers/segment-query";
import { CUSTOMER_SORT_OPTIONS, DEFAULT_CUSTOMER_SORT, type CustomerSort } from "@/lib/customers/list";
import type { MarketingState } from "@/lib/customers/format";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { MarketingBadge } from "./_lib/badges";
import { selectClass } from "./_lib/address-fields";
import { monoStyle } from "./_lib/mono";
import { useCustomerAction } from "./_lib/use-customer-action";
import { addTagsAction, createSegmentAction, deleteSegmentAction, removeTagsAction, updateSegmentAction } from "./actions";

export type CustomerRow = {
  id: string;
  name: string;
  email: string | null;
  marketing: MarketingState;
  location: string;
  orders: number;
  amountSpent: number;
};

type Segment = { id: string; name: string; query: string };

/** Query errors don't depend on the date; a fixed "now" keeps rendering pure. */
const EPOCH = new Date(0);

export function CustomersIndex(props: {
  handle: string;
  /** Bulk tags and segment changes need customers:write (the actions re-check it). */
  canWrite: boolean;
  currency: string;
  rows: CustomerRow[];
  total: number;
  storeTotal: number;
  page: number;
  pageSize: number;
  q: string;
  sort: CustomerSort;
  /** the query the table is filtered by (the active segment's, or ?query=) */
  query: string;
  /** ?query= as it is in the URL (null when the table shows the active segment as saved) */
  queryParam: string | null;
  queryError: SegmentQueryErrorInfo | null;
  segments: Segment[];
  activeSegmentId: string | null;
  tagSuggestions: string[];
}) {
  const { handle, canWrite, currency, rows, total, storeTotal, page, pageSize, sort, segments, activeSegmentId } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [navigating, startNav] = useTransition();
  const { pending: saving, run } = useCustomerAction();
  const pending = navigating || saving;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<null | "save-segment" | "delete-segment" | "add-tags" | "remove-tags">(null);

  // search box and query editor follow the URL when it changes from outside (tabs, back/forward)
  const [q, setQ] = useState(props.q);
  const [draft, setDraft] = useState(props.query);
  const [synced, setSynced] = useState({ q: props.q, query: props.query });
  if (synced.q !== props.q || synced.query !== props.query) {
    setSynced({ q: props.q, query: props.query });
    setQ(props.q);
    setDraft(props.query);
  }

  const active = segments.find((s) => s.id === activeSegmentId) ?? null;
  const dirtyDraft = draft.trim() !== props.query.trim();
  const draftCheck = useMemo(() => buildSegmentWhere(draft, { currency, now: EPOCH }), [draft, currency]);
  const draftError = draftCheck.ok ? null : draftCheck.error;
  // while typing show the live error; otherwise the server's error for the applied query
  const shownError = dirtyDraft ? draftError : (props.queryError ?? draftError);
  const errorText = shownError ? (dirtyDraft ? draft : props.query) : "";
  const errorView = shownError ? formatSegmentError(errorText, shownError) : null;
  const segmentChanged = active != null && props.query.trim() !== active.query.trim();
  const hasQuery = props.query.trim() !== "";

  const navigate = (changes: Record<string, string | null>) => {
    const current: Record<string, string | null> = {
      segment: activeSegmentId,
      query: props.queryParam,
      q: props.q || null,
      sort: sort === DEFAULT_CUSTOMER_SORT ? null : sort,
    };
    const merged: Record<string, string | null> = { ...current, page: null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v !== null && v !== "") sp.set(k, v);
    setSelected(new Set());
    startNav(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const applyQuery = () => {
    if (draftError) return;
    const text = draft.trim();
    if (!text) return navigate({ segment: null, query: null });
    // back to exactly the saved query: show the segment as saved
    if (active && text === active.query.trim()) return navigate({ query: null });
    navigate({ query: text });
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

  const openRow = (e: MouseEvent<HTMLTableRowElement>, id: string) => {
    if ((e.target as HTMLElement).closest("a, button, input, label, [role='checkbox']")) return;
    if (e.metaKey || e.ctrlKey) window.open(`/store/${handle}/customers/${id}`, "_blank");
    else router.push(`/store/${handle}/customers/${id}`);
  };

  const updateSegment = () => {
    if (!active) return;
    run(() => updateSegmentAction(handle, active.id, { query: props.query }), { success: `Segment “${active.name}” updated`, onSuccess: () => navigate({ query: null }) });
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const prevPage = Math.min(page - 1, pages);
  const from = rows.length ? (page - 1) * pageSize + 1 : 0;
  const to = rows.length ? from + rows.length - 1 : 0;
  const filtered = Boolean(props.q || hasQuery);
  const share = filtered && storeTotal > 0 && !props.queryError ? Math.round((total / storeTotal) * 1000) / 10 : null;

  return (
    <div className="space-y-4">
      <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
        {/* saved segments as tabs */}
        <div className="flex items-end gap-2 border-b border-[var(--p-border)] px-2 pt-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1" role="tablist" aria-label="Customer segments">
            <TabButton selected={!activeSegmentId} onClick={() => navigate({ segment: null, query: null })}>
              All customers
            </TabButton>
            {segments.map((s) => (
              <TabButton key={s.id} selected={s.id === activeSegmentId} onClick={() => navigate({ segment: s.id, query: null })}>
                {s.name}
              </TabButton>
            ))}
          </div>
          <Link href={`/store/${handle}/customers/segments`} className="shrink-0 px-2 pb-2.5 text-xs text-[var(--p-link)] hover:underline">
            Manage segments
          </Link>
        </div>

        {/* segment query editor */}
        <form
          className="space-y-2 border-b border-[var(--p-border)] p-3"
          aria-label="Segment query editor"
          onSubmit={(e) => {
            e.preventDefault();
            applyQuery();
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="segment-query" className="text-[13px] font-medium">
              Segment query
            </label>
            {segmentChanged && <span className="text-xs text-[var(--p-text-subdued)]">Unsaved changes to “{active?.name}”</span>}
          </div>
          <Textarea
            id="segment-query"
            rows={2}
            spellCheck={false}
            value={draft}
            maxLength={2000}
            placeholder="e.g. amount_spent >= 100 AND customer_tags CONTAINS 'vip'"
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? "segment-query-error" : "segment-query-help"}
            className="min-h-14 resize-y text-[13px]"
            style={monoStyle}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                applyQuery();
              }
            }}
          />
          {errorView && shownError ? (
            <div id="segment-query-error" role="alert" className="rounded-md border border-[var(--p-critical)]/40 bg-[var(--p-critical-bg)] px-3 py-2 text-[13px] text-[#8e1f0b]">
              <p className="font-medium">{shownError.message}</p>
              <pre className="mt-1 overflow-x-auto text-xs leading-snug" style={monoStyle} aria-label={`At character ${shownError.position + 1}`}>
                {errorView.line}
                {"\n"}
                {errorView.caret}
              </pre>
            </div>
          ) : (
            <p id="segment-query-help" className="text-xs text-[var(--p-text-subdued)]">
              Combine filters with AND, OR and parentheses. Press Enter to apply.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={pending || Boolean(draftError) || !dirtyDraft}>
              Apply
            </Button>
            {(draft || hasQuery) && (
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => (activeSegmentId || hasQuery ? navigate({ segment: null, query: null }) : setDraft(""))}>
                Clear
              </Button>
            )}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {canWrite && hasQuery && !props.queryError && (!active || segmentChanged) && (
                <Button type="button" size="sm" variant="outline" disabled={pending || dirtyDraft} onClick={() => setDialog("save-segment")}>
                  Save as segment
                </Button>
              )}
              {canWrite && active && segmentChanged && !props.queryError && (
                <Button type="button" size="sm" variant="outline" disabled={pending || dirtyDraft} onClick={updateSegment}>
                  Update segment
                </Button>
              )}
              {canWrite && active && (
                <Button type="button" size="sm" variant="ghost" className="text-[var(--p-critical)]" disabled={pending} onClick={() => setDialog("delete-segment")}>
                  Delete segment
                </Button>
              )}
            </span>
          </div>
          <FilterReference onPick={(example) => setDraft((d) => (d.trim() ? `${d.trim()} AND ${example}` : example))} />
        </form>

        {/* search + sort */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] p-2">
          <form
            role="search"
            className="relative min-w-56 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              navigate({ q: q.trim() || null });
            }}
          >
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden="true" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email or phone" aria-label="Search customers" className="h-8 pl-8 pr-8" />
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
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </form>
          <label className="sr-only" htmlFor="customers-sort">
            Sort customers
          </label>
          <select id="customers-sort" className={cn(selectClass, "h-8 w-auto text-[13px]")} value={sort} onChange={(e) => navigate({ sort: e.target.value === DEFAULT_CUSTOMER_SORT ? null : e.target.value })}>
            {CUSTOMER_SORT_OPTIONS.map((o) => (
              <option key={o.key} value={o.key}>
                Sort: {o.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 border-b border-[var(--p-border)] px-3 py-2 text-[13px]" aria-live="polite">
          <span className="font-medium" data-testid="customers-count">
            {props.queryError ? "Fix the segment query to see customers" : `${total} customer${total === 1 ? "" : "s"}`}
          </span>
          {share != null && <span className="text-[var(--p-text-subdued)]">{share}% of your customer base</span>}
        </div>

        {ids.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
            <span className="font-medium">{ids.length} selected</span>
            {canWrite && (
              <>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => setDialog("add-tags")}>
                  Add tags
                </Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => setDialog("remove-tags")}>
                  Remove tags
                </Button>
              </>
            )}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="w-10 px-3 py-2">
                  <Checkbox checked={allSelected} onCheckedChange={toggleAll} disabled={rows.length === 0} aria-label="Select all customers on this page" />
                </th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Customer name</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Email subscription</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Location</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Orders</th>
                <th className="whitespace-nowrap px-2 py-2 pr-4 text-right font-medium">Amount spent</th>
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
                    <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                  </td>
                  <td className="max-w-72 px-2 py-2">
                    <Link href={`/store/${handle}/customers/${r.id}`} className="block truncate font-semibold hover:underline">
                      {r.name}
                    </Link>
                    {r.email && r.email !== r.name && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{r.email}</span>}
                  </td>
                  <td className="px-2 py-2">
                    <MarketingBadge state={r.marketing} />
                  </td>
                  <td className="max-w-56 truncate px-2 py-2 text-[var(--p-text-subdued)]">{r.location || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">
                    {r.orders} order{r.orders === 1 ? "" : "s"}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 pr-4 text-right tabular-nums">{formatMoney(r.amountSpent, currency)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-14 text-center">
                    <p className="font-medium">{props.queryError ? "The segment query has an error" : "No customers found"}</p>
                    <p className="mt-1 text-[var(--p-text-subdued)]">
                      {props.queryError ? "Fix the highlighted part of the query and apply it again." : filtered ? "Try changing the search term or the segment query." : "There are no customers on this page."}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-3 py-2">
          <span className="text-xs text-[var(--p-text-subdued)]">
            {rows.length ? `${from}–${to} of ${total}` : `0 of ${total}`} customer{total === 1 ? "" : "s"}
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

      {dialog === "save-segment" && (
        <SaveSegmentDialog
          query={props.query}
          onClose={() => setDialog(null)}
          onSave={(name, onError) =>
            run(() => createSegmentAction(handle, { name, query: props.query }), {
              success: `Segment “${name.trim()}” saved`,
              onError,
              onSuccess: (res) => {
                setDialog(null);
                navigate({ segment: res.id, query: null });
              },
            })
          }
          saving={saving}
        />
      )}
      {dialog === "delete-segment" && active && (
        <AlertDialog open onOpenChange={(o) => !o && !saving && setDialog(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {active.name}?</AlertDialogTitle>
              <AlertDialogDescription>The saved segment is removed. Customers in it aren&apos;t changed.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={saving}
                onClick={(e) => {
                  e.preventDefault();
                  run(() => deleteSegmentAction(handle, active.id), {
                    success: (res) => `Segment “${res.name}” deleted`,
                    onSuccess: () => {
                      setDialog(null);
                      navigate({ segment: null, query: null });
                    },
                  });
                }}
              >
                {saving ? "Deleting…" : "Delete segment"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {(dialog === "add-tags" || dialog === "remove-tags") && (
        <BulkTagsDialog
          mode={dialog === "add-tags" ? "add" : "remove"}
          count={ids.length}
          suggestions={props.tagSuggestions}
          saving={saving}
          onClose={() => setDialog(null)}
          onSave={(tags) => {
            const add = dialog === "add-tags";
            run(() => (add ? addTagsAction(handle, ids, tags) : removeTagsAction(handle, ids, tags)), {
              success: (count) => `${add ? "Added" : "Removed"} ${tags.length === 1 ? "tag" : "tags"} ${add ? "to" : "from"} ${count} customer${count === 1 ? "" : "s"}`,
              onSuccess: () => {
                setDialog(null);
                setSelected(new Set());
              },
            });
          }}
        />
      )}
    </div>
  );
}

function TabButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={cn("max-w-56 truncate rounded-t-lg px-3 py-2 text-[13px] font-medium", selected ? "bg-[var(--p-surface-selected)] text-[var(--p-text)]" : "text-[var(--p-text-subdued)] hover:bg-[var(--p-surface-hover)]")}
    >
      {children}
    </button>
  );
}

function FilterReference({ onPick }: { onPick: (example: string) => void }) {
  return (
    <details className="text-xs text-[var(--p-text-subdued)]">
      <summary className="cursor-pointer select-none text-[var(--p-link)]">Filter reference</summary>
      <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
        {SEGMENT_FIELD_HELP.map((f) => (
          <li key={f.field}>
            <button type="button" className="text-left text-[var(--p-text)] hover:underline" style={monoStyle} onClick={() => onPick(f.example)} title="Add to the query">
              {f.example}
            </button>
            <span className="block">{f.description}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function SaveSegmentDialog({
  query,
  saving,
  onClose,
  onSave,
}: {
  query: string;
  saving: boolean;
  onClose: () => void;
  onSave: (name: string, onError: (res: { error: string; fieldErrors?: Record<string, string[]> }) => boolean) => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save as segment</DialogTitle>
          <DialogDescription>Saved segments show up as tabs on the customers page and update as customers change.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return setError("Enter a segment name");
            setError(null);
            onSave(name, (res) => {
              const message = res.fieldErrors?.name?.[0] ?? res.fieldErrors?.query?.[0] ?? null;
              setError(message ?? res.error);
              return Boolean(message);
            });
          }}
        >
          <Field label="Segment name" htmlFor={id} error={error}>
            <Input id={id} value={name} autoFocus maxLength={100} onChange={(e) => setName(e.target.value)} />
          </Field>
          <pre className="overflow-x-auto rounded-md bg-[var(--p-surface-secondary)] px-3 py-2 text-xs" style={monoStyle}>
            {query}
          </pre>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save segment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BulkTagsDialog({ mode, count, suggestions, saving, onClose, onSave }: { mode: "add" | "remove"; count: number; suggestions: string[]; saving: boolean; onClose: () => void; onSave: (tags: string[]) => void }) {
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const title = mode === "add" ? `Add tags to ${count} customer${count === 1 ? "" : "s"}` : `Remove tags from ${count} customer${count === 1 ? "" : "s"}`;
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{mode === "add" ? "Type a tag and press Enter to add it to the list." : "Tags are removed whatever their capitalization."}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tags.length) return setError("Enter at least one tag");
            onSave(tags);
          }}
        >
          <Field label="Tags" error={error}>
            <TagInput value={tags} onChange={(t) => (setTags(t), setError(null))} suggestions={suggestions} ariaLabel="Tags to change" placeholder={mode === "add" ? "Find or create tags" : "Tags to remove"} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : mode === "add" ? "Add tags" : "Remove tags"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
