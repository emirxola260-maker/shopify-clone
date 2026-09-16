"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { formatMarketMoney, type MarketPricing } from "@/lib/commerce/markets";
import { cn } from "@/lib/utils";

type Props = {
  sortOptions: { value: string; label: string }[];
  sort: string;
  total: number;
  enableFiltering: boolean;
  enableSorting: boolean;
  facets: { types: string[]; vendors: string[]; priceMax: number };
  /** priceMax arrives as market money; the bounds the shopper types are read the same way */
  market: MarketPricing;
};

/** Sort + filter controls. State lives in the URL so pages stay cacheable and shareable. */
export function CollectionToolbar({ sortOptions, sort, total, enableFiltering, enableSorting, facets, market }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  // show the new filter state immediately while the navigation is in flight
  const [optimistic, setOptimistic] = useOptimistic(searchParams.toString());
  const params = new URLSearchParams(optimistic);

  const apply = (mutate: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(optimistic);
    mutate(next);
    next.delete("page");
    start(() => {
      setOptimistic(next.toString());
      router.push(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
    });
  };
  const toggle = (key: string, value: string) =>
    apply((p) => {
      const values = p.getAll(key);
      p.delete(key);
      (values.includes(value) ? values.filter((v) => v !== value) : [...values, value]).forEach((v) => p.append(key, v));
    });

  const active: { key: string; value: string; label: string }[] = [
    ...params.getAll("type").map((v) => ({ key: "type", value: v, label: v })),
    ...params.getAll("vendor").map((v) => ({ key: "vendor", value: v, label: v })),
    ...(params.get("available") ? [{ key: "available", value: params.get("available")!, label: params.get("available") === "1" ? "In stock" : "Out of stock" }] : []),
    ...(params.get("min") || params.get("max") ? [{ key: "price", value: "", label: `Price ${params.get("min") ?? "0"}–${params.get("max") ?? "∞"}` }] : []),
  ];

  const filters = (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Availability</legend>
        {[
          { v: "1", l: "In stock" },
          { v: "0", l: "Out of stock" },
        ].map((o) => (
          <label key={o.v} className="flex items-center gap-2 py-1 text-sm">
            <input type="radio" name="available" checked={params.get("available") === o.v} onChange={() => apply((p) => p.set("available", o.v))} />
            {o.l}
          </label>
        ))}
      </fieldset>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          apply((p) => {
            const min = String(f.get("min") ?? "").trim();
            const max = String(f.get("max") ?? "").trim();
            if (min) p.set("min", min);
            else p.delete("min");
            if (max) p.set("max", max);
            else p.delete("max");
          });
        }}
      >
        <p className="text-sm font-medium">Price</p>
        {/* the bounds are typed in whatever this page prints; the page converts them back for the cached query */}
        <p className="text-xs opacity-60">The highest price is {formatMarketMoney(facets.priceMax, market)}</p>
        <div className="flex items-center gap-2">
          <input name="min" inputMode="decimal" placeholder="From" defaultValue={params.get("min") ?? ""} className="h-10 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 text-sm" />
          <input name="max" inputMode="decimal" placeholder="To" defaultValue={params.get("max") ?? ""} className="h-10 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 text-sm" />
        </div>
        <button type="submit" className="text-sm underline underline-offset-4">
          Apply price
        </button>
      </form>
      {facets.types.length > 0 && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Product type</legend>
          {facets.types.map((t) => (
            <label key={t} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" checked={params.getAll("type").includes(t)} onChange={() => toggle("type", t)} />
              {t}
            </label>
          ))}
        </fieldset>
      )}
      {facets.vendors.length > 0 && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Brand</legend>
          {facets.vendors.map((v) => (
            <label key={v} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" checked={params.getAll("vendor").includes(v)} onChange={() => toggle("vendor", v)} />
              {v}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );

  return (
    <div className={cn("mb-8 space-y-4", pending && "opacity-70")}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] pb-4">
        <div className="flex items-center gap-4">
          {enableFiltering && (
            <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-2 text-sm">
              <SlidersHorizontal className="size-4" /> Filter
            </button>
          )}
          <span className="text-sm opacity-70">
            {total} {total === 1 ? "product" : "products"}
          </span>
        </div>
        {enableSorting && (
          <label className="flex items-center gap-2 text-sm">
            <span className="opacity-70">Sort by</span>
            <select value={sort} onChange={(e) => apply((p) => p.set("sort", e.target.value))} className="rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-2 py-1.5">
              {sortOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {active.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {active.map((a) => (
            <li key={a.key + a.value}>
              <button
                type="button"
                onClick={() =>
                  apply((p) => {
                    if (a.key === "price") {
                      p.delete("min");
                      p.delete("max");
                    } else if (a.key === "available") p.delete("available");
                    else {
                      const rest = p.getAll(a.key).filter((v) => v !== a.value);
                      p.delete(a.key);
                      rest.forEach((v) => p.append(a.key, v));
                    }
                  })
                }
                className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] px-3 py-1 text-xs"
              >
                {a.label} <X className="size-3" />
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => apply((p) => [...p.keys()].filter((k) => k !== "sort").forEach((k) => p.delete(k)))} className="px-2 py-1 text-xs underline underline-offset-4">
              Remove all
            </button>
          </li>
        </ul>
      )}
      {open && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Filters">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-80 max-w-[85%] overflow-y-auto bg-[var(--sf-bg)] p-5">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="sf-heading text-lg">Filter</h2>
              <button type="button" aria-label="Close filters" onClick={() => setOpen(false)}>
                <X className="size-5" />
              </button>
            </div>
            {filters}
          </aside>
        </div>
      )}
    </div>
  );
}
