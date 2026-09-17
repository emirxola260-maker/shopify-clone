"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ImageIcon, Search } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { setAvailableAction } from "./actions";

type Row = { variantId: string; inventoryItemId: string; productId: string; productTitle: string; variantTitle: string; sku: string | null; imageUrl: string | null; available: number; committed: number; incoming: number; onHand: number };

export function InventoryTable({ handle, locations, locationId, rows, total, page, q }: { handle: string; locations: { id: string; name: string }[]; locationId: string; rows: Row[]; total: number; page: number; q: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(rows.map((r) => [r.inventoryItemId, r.available])));
  const [saved, setSaved] = useState<Record<string, number>>(() => Object.fromEntries(rows.map((r) => [r.inventoryItemId, r.available])));
  const [search, setSearch] = useState(q);
  const [pending, start] = useTransition();
  const go = (p: Record<string, string>) => start(() => router.push(`${pathname}?${new URLSearchParams({ location: locationId, ...(search ? { q: search } : {}), ...p })}`));

  const commit = (r: Row) => {
    const value = values[r.inventoryItemId];
    if (value === saved[r.inventoryItemId]) return;
    start(async () => {
      const res = await setAvailableAction(handle, { inventoryItemId: r.inventoryItemId, locationId, available: value });
      if (!res.ok) {
        toast.error(res.error);
        setValues((v) => ({ ...v, [r.inventoryItemId]: saved[r.inventoryItemId] }));
        return;
      }
      setSaved((s) => ({ ...s, [r.inventoryItemId]: value }));
      toast.success(`Updated ${r.productTitle}`);
    });
  };

  const pages = Math.max(1, Math.ceil(total / 50));
  return (
    <div className={cn("p-card overflow-hidden", pending && "opacity-80")}>
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] p-2">
        <select aria-label="Location" className="h-8 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-[13px]" value={locationId} onChange={(e) => start(() => router.push(`${pathname}?location=${e.target.value}`))}>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <form
          className="relative flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            go({});
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by product, variant or SKU" aria-label="Search inventory" className="h-8 pl-8" />
        </form>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="px-3 py-2 font-medium">Product</th>
              <th className="px-2 py-2 font-medium">SKU</th>
              <th className="px-2 py-2 text-right font-medium">Committed</th>
              {/* stock on its way here from another location. Deliberately not part of On hand:
                  units on a truck are a promise, never sellable (Appendix D, and the comment on
                  model InventoryLevel). Transfers are what write it. */}
              <th className="px-2 py-2 text-right font-medium">Incoming</th>
              <th className="px-2 py-2 text-right font-medium">Available</th>
              <th className="px-3 py-2 text-right font-medium">On hand</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.inventoryItemId} className="border-t border-[var(--p-border)]">
                <td className="px-3 py-2">
                  <Link href={`/store/${handle}/products/${r.productId}`} className="flex items-center gap-3 hover:underline">
                    <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {r.imageUrl ? <img src={r.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
                    </span>
                    <span>
                      <span className="block font-medium">{r.productTitle}</span>
                      {r.variantTitle !== "Default Title" && <span className="block text-xs text-[var(--p-text-subdued)]">{r.variantTitle}</span>}
                    </span>
                  </Link>
                </td>
                <td className="px-2 py-2 text-[var(--p-text-subdued)]">{r.sku ?? "No SKU"}</td>
                <td className="px-2 py-2 text-right text-[var(--p-text-subdued)]">{r.committed}</td>
                <td className="px-2 py-2 text-right text-[var(--p-text-subdued)]">{r.incoming}</td>
                <td className="px-2 py-2 text-right">
                  <Input
                    aria-label={`Available for ${r.productTitle} ${r.variantTitle}`}
                    type="number"
                    className="ml-auto h-8 w-24 text-right"
                    value={values[r.inventoryItemId]}
                    onChange={(e) => setValues((v) => ({ ...v, [r.inventoryItemId]: Math.trunc(Number(e.target.value) || 0) }))}
                    onBlur={() => commit(r)}
                    onKeyDown={(e) => e.key === "Enter" && commit(r)}
                  />
                </td>
                <td className="px-3 py-2 text-right">{r.onHand - saved[r.inventoryItemId] + values[r.inventoryItemId]}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-[var(--p-text-subdued)]">
                  {q ? `No inventory matches “${q}”.` : "No tracked products at this location."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-center gap-2 border-t border-[var(--p-border)] p-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => go({ page: String(page - 1) })}>
            Previous
          </Button>
          <span className="text-xs text-[var(--p-text-subdued)]">
            Page {page} of {pages}
          </span>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => go({ page: String(page + 1) })}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
