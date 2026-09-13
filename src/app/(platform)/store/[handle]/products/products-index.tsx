"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ImageIcon, Search } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { productStatusBadge } from "@/components/admin/fields";
import { cn } from "@/lib/utils";
import { addTagsAction, deleteProductsAction, removeTagsAction, setProductsStatusAction } from "./actions";

type Row = {
  id: string;
  title: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED";
  vendor: string;
  productType: string;
  imageUrl: string | null;
  imageAlt: string | null;
  variantCount: number;
  trackedCount: number;
  inventory: number;
  updatedAt: string;
};

const TABS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active", status: "ACTIVE" },
  { key: "draft", label: "Draft", status: "DRAFT" },
  { key: "archived", label: "Archived", status: "ARCHIVED" },
] as const;

const SORT_LABELS: Record<string, string> = {
  "title-asc": "Product title A–Z",
  "title-desc": "Product title Z–A",
  "created-desc": "Created (newest first)",
  "created-asc": "Created (oldest first)",
  "updated-desc": "Updated (newest first)",
  "inventory-asc": "Inventory (low to high)",
  "inventory-desc": "Inventory (high to low)",
};

export function ProductsIndex(props: {
  handle: string;
  currency: string;
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
  statusCounts: Record<string, number | undefined>;
  tab: string;
  q: string;
  sort: string;
}) {
  const { handle, rows, total, page, pageSize, statusCounts, tab, sort } = props;
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(props.q);
  const [pending, start] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const navigate = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const current = { status: tab === "all" ? null : tab, q: props.q || null, sort: sort === "title-asc" ? null : sort, page: page > 1 ? String(page) : null };
    const merged: Record<string, string | null> = { ...current, page: null, ...changes };
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    setSelected(new Set());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)));
  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const bulk = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong");
      toast.success(success);
      setSelected(new Set());
      router.refresh();
    });
  const ids = [...selected];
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
            {"status" in t && statusCounts[t.status] ? <span className="ml-1.5 text-xs text-[var(--p-text-subdued)]">{statusCounts[t.status]}</span> : null}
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
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Searching all products" aria-label="Search products" className="h-8 pl-8" />
        </form>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">Sort: {SORT_LABELS[sort]}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {Object.entries(SORT_LABELS).map(([k, label]) => (
              <DropdownMenuItem key={k} onClick={() => navigate({ sort: k === "title-asc" ? null : k })}>
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-[13px]">
          <span className="font-medium">{selected.size} selected</span>
          <Button size="sm" variant="outline" onClick={() => bulk(() => setProductsStatusAction(handle, ids, "ACTIVE"), "Products set as active")}>
            Set as active
          </Button>
          <Button size="sm" variant="outline" onClick={() => bulk(() => setProductsStatusAction(handle, ids, "DRAFT"), "Products set as draft")}>
            Set as draft
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">More actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onClick={() => bulk(() => setProductsStatusAction(handle, ids, "ARCHIVED"), "Products archived")}>Archive products</DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  const tags = window.prompt("Add tags (comma separated)");
                  if (tags) bulk(() => addTagsAction(handle, ids, tags.split(",").map((t) => t.trim()).filter(Boolean)), "Tags added");
                }}
              >
                Add tags
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  const tags = window.prompt("Remove tags (comma separated)");
                  if (tags) bulk(() => removeTagsAction(handle, ids, tags.split(",").map((t) => t.trim()).filter(Boolean)), "Tags removed");
                }}
              >
                Remove tags
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
                Delete products
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="w-10 px-3 py-2">
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all products on this page" />
              </th>
              <th className="px-2 py-2 font-medium">Product</th>
              <th className="px-2 py-2 font-medium">Status</th>
              <th className="px-2 py-2 font-medium">Inventory</th>
              <th className="px-2 py-2 font-medium">Type</th>
              <th className="px-2 py-2 font-medium">Vendor</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={cn("border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]", selected.has(r.id) && "bg-[var(--p-surface-selected)]")}>
                <td className="px-3 py-2">
                  <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.title}`} />
                </td>
                <td className="px-2 py-2">
                  <Link href={`/store/${handle}/products/${r.id}`} className="flex items-center gap-3 font-medium hover:underline">
                    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                      {r.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={r.imageUrl} alt={r.imageAlt ?? ""} className="h-full w-full object-cover" />
                      ) : (
                        <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />
                      )}
                    </span>
                    {r.title}
                  </Link>
                </td>
                <td className="px-2 py-2">{productStatusBadge(r.status)}</td>
                <td className="px-2 py-2 text-[var(--p-text-subdued)]">
                  {r.trackedCount === 0 ? (
                    "Inventory not tracked"
                  ) : (
                    <span className={cn(r.inventory <= 0 && "text-[var(--p-critical)]")}>
                      {r.inventory} in stock{r.variantCount > 1 ? ` for ${r.variantCount} variants` : ""}
                    </span>
                  )}
                </td>
                <td className="px-2 py-2 text-[var(--p-text-subdued)]">{r.productType}</td>
                <td className="px-2 py-2 text-[var(--p-text-subdued)]">{r.vendor}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-14 text-center text-[var(--p-text-subdued)]">
                  No products found. Try changing the filters or search term.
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
            <AlertDialogTitle>Delete {selected.size} product{selected.size === 1 ? "" : "s"}?</AlertDialogTitle>
            <AlertDialogDescription>This can’t be undone. Archive products instead if you may sell them again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90" onClick={() => bulk(() => deleteProductsAction(handle, ids), "Products deleted")}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
