"use client";

import { useEffect, useMemo, useState } from "react";
import { ImageIcon, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ok, type ActionResult } from "@/lib/action";
import { cn } from "@/lib/utils";
import { searchProductsAction } from "../products/actions";
import { searchCollectionsAction, searchCustomersAction } from "./actions";
import { COUNTRIES } from "./countries";

export type PickerItem = { id: string; title: string; subtitle?: string | null; imageUrl?: string | null };
export type PickerResource = "products" | "collections" | "customers";

const COPY: Record<PickerResource, { title: string; search: string; empty: string; failed: string }> = {
  products: { title: "Add products", search: "Search products", empty: "No products found", failed: "Couldn't load products. Try searching again." },
  collections: { title: "Add collections", search: "Search collections", empty: "No collections found", failed: "Couldn't load collections. Try searching again." },
  customers: { title: "Add customers", search: "Search customers", empty: "No customers found", failed: "Couldn't load customers. Try searching again." },
};

/** What the dialog calls to fill its list. See `search` on ResourcePicker for who may replace it. */
export type PickerSearch = (handle: string, resource: PickerResource, q: string) => Promise<ActionResult<PickerItem[]>>;

const searchResource: PickerSearch = async (handle, resource, q) => {
  if (resource === "collections") return searchCollectionsAction(handle, q);
  if (resource === "customers") return searchCustomersAction(handle, q);
  const rows = await searchProductsAction(handle, q);
  return ok(rows.map((p) => ({ id: p.id, title: p.title, subtitle: p.status === "ACTIVE" ? null : p.status === "DRAFT" ? "Draft" : "Archived", imageUrl: p.imageUrl })));
};

/**
 * Resource picker dialog: search the store and tick the items to include.
 *
 * `mode` is how many the caller can leave with. "multiple" (the default, what discounts use) ticks
 * checkboxes; "single" is a radio list that replaces the choice on every click and still hands back
 * an array — of zero or one — so callers share one shape. Choosing in single mode does not close
 * the dialog: the merchant may want to look at the next result before pressing Add.
 *
 * `search` is how a screen behind another permission uses this dialog. The default below is gated on
 * the *discount* screens' permissions (products:read through searchProductsAction, discounts:write
 * through the other two), which a customers-gated screen does not hold, so it passes its own action
 * instead of borrowing these. Unlike ProductPicker's, this search returns an `ActionResult` — the
 * collection and customer actions run inside `guarded()` — and the list shows its `error` in place of
 * the results, so a replacement is written the same way. The effect depends on the identity of
 * `search`, so a caller that closes over anything memoizes it with `useCallback` or the picker
 * refetches on every render.
 */
export function ResourcePicker({
  handle,
  resource,
  mode = "multiple",
  initialQuery = "",
  search,
  selected,
  onClose,
  onDone,
}: {
  handle: string;
  resource: PickerResource;
  mode?: "multiple" | "single";
  initialQuery?: string;
  search?: PickerSearch;
  selected: PickerItem[];
  onClose: () => void;
  onDone: (list: PickerItem[]) => void;
}) {
  const copy = COPY[resource];
  const single = mode === "single";
  const [q, setQ] = useState(initialQuery);
  const [results, setResults] = useState<PickerItem[] | null>(null);
  // why the last search failed (permission, network...), shown in place of the results
  const [failure, setFailure] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickerItem[]>(selected);

  useEffect(() => {
    let cancelled = false;
    const run = search ?? searchResource;
    const t = setTimeout(() => {
      run(handle, resource, q).then(
        (res) => {
          if (cancelled) return;
          setResults(res.ok ? res.data : []);
          setFailure(res.ok ? null : res.error);
        },
        () => {
          if (cancelled) return;
          setResults([]);
          setFailure(COPY[resource].failed);
        },
      );
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [handle, resource, q, search]);

  const has = (id: string) => picked.some((p) => p.id === id);
  const choose = (item: PickerItem, on: boolean) =>
    setPicked((list) => (single ? (on ? [item] : []) : on ? [...list, item] : list.filter((x) => x.id !== item.id)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription className="sr-only">{copy.search} and select the ones to add.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
          <Input autoFocus aria-label={copy.search} placeholder={copy.search} value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <ul className="max-h-80 divide-y divide-[var(--p-border)] overflow-y-auto">
          {results?.map((item) => (
            <li key={item.id}>
              <label className="flex items-center gap-3 px-2 py-2 text-[13px] hover:bg-[var(--p-surface-hover)]">
                {single ? (
                  <input
                    type="radio"
                    name="resource-picker-choice"
                    className="size-4 accent-[var(--p-primary)]"
                    aria-label={item.title}
                    checked={has(item.id)}
                    onChange={() => choose(item, true)}
                  />
                ) : (
                  <Checkbox checked={has(item.id)} onCheckedChange={(c) => choose(item, c === true)} />
                )}
                {resource !== "customers" && (
                  <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.title}</span>
                  {item.subtitle && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{item.subtitle}</span>}
                </span>
              </label>
            </li>
          ))}
          {results === null && <li className="px-2 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">Loading…</li>}
          {results?.length === 0 && (
            <li role={failure ? "alert" : undefined} className={cn("px-2 py-6 text-center text-[13px]", failure ? "text-[var(--p-critical)]" : "text-[var(--p-text-subdued)]")}>
              {failure ?? copy.empty}
            </li>
          )}
        </ul>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-[var(--p-text-subdued)]">
            {single ? (picked[0]?.title ?? "Nothing selected") : `${picked.length} selected`}
          </span>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={() => onDone(picked)}>
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Country picker for free shipping destinations (static list, filtered locally). */
export function CountryPicker({ selected, onClose, onDone }: { selected: string[]; onClose: () => void; onDone: (codes: string[]) => void }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>(selected);
  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    return term ? COUNTRIES.filter((c) => c.name.toLowerCase().includes(term) || c.code.toLowerCase() === term) : COUNTRIES;
  }, [q]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Select countries</DialogTitle>
          <DialogDescription className="sr-only">Choose the countries where free shipping applies.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
          <Input autoFocus aria-label="Search countries" placeholder="Search countries" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <ul className="max-h-80 divide-y divide-[var(--p-border)] overflow-y-auto">
          {visible.map((c) => (
            <li key={c.code}>
              <label className="flex items-center gap-3 px-2 py-2 text-[13px] hover:bg-[var(--p-surface-hover)]">
                <Checkbox checked={picked.includes(c.code)} onCheckedChange={(v) => setPicked((list) => (v === true ? [...list, c.code] : list.filter((x) => x !== c.code)))} />
                <span className="flex-1 truncate">{c.name}</span>
                <span className="text-xs text-[var(--p-text-subdued)]">{c.code}</span>
              </label>
            </li>
          ))}
          {visible.length === 0 && <li className="px-2 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No countries found</li>}
        </ul>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-[var(--p-text-subdued)]">{picked.length} selected</span>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={() => onDone(picked)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
