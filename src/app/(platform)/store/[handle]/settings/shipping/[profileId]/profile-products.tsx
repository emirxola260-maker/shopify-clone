"use client";

import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useState, useTransition } from "react";
import { ImageIcon, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { searchProfileProductsAction, setProfileProductsAction } from "../actions";
import type { ProfileProduct } from "../format";

function Thumb({ url }: { url: string | null }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
    </span>
  );
}

/** Products (all their variants) assigned to a custom profile. */
export function ProfileProducts({ handle, profileId, profileName, products }: { handle: string; profileId: string; profileName: string; products: ProfileProduct[] }) {
  const router = useRouter();
  const [picking, setPicking] = useState(false);
  const [saving, start] = useTransition();
  // the picker closes when this page is hidden by a navigation (Activity keeps it mounted)
  useLayoutEffect(() => () => setPicking(false), []);
  const save = (productIds: string[], message: string) =>
    start(async () => {
      const res = await setProfileProductsAction(handle, profileId, productIds);
      if (!res.ok) return void toast.error(res.error);
      toast.success(message);
      setPicking(false);
      router.refresh();
    });

  return (
    <Card
      title="Products"
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)} disabled={saving}>
          <Search className="size-4" /> Add products
        </Button>
      }
    >
      {products.length === 0 ? (
        <p className="py-4 text-center text-[13px] text-[var(--p-text-subdued)]">No products yet. Products you add here use this profile&apos;s rates instead of the general profile.</p>
      ) : (
        <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
          {products.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <Thumb url={p.imageUrl} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.title}</span>
                {p.total > 1 && <span className="block text-xs text-[var(--p-text-subdued)]">{p.assigned === p.total ? `All ${p.total} variants` : `${p.assigned} of ${p.total} variants`}</span>}
              </span>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${p.title}`} disabled={saving} onClick={() => save(products.filter((x) => x.id !== p.id).map((x) => x.id), "Product removed")}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {picking && (
        <ProductPicker
          handle={handle}
          profileName={profileName}
          selected={products}
          saving={saving}
          onClose={() => setPicking(false)}
          onDone={(ids) => save(ids, "Products updated")}
        />
      )}
    </Card>
  );
}

function ProductPicker({ handle, profileName, selected, saving, onClose, onDone }: { handle: string; profileName: string; selected: ProfileProduct[]; saving: boolean; onClose: () => void; onDone: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ProfileProduct[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>(selected.map((p) => p.id));
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      searchProfileProductsAction(handle, q)
        .then((res) => {
          if (!live) return;
          setResults(res.ok ? res.data : []);
          setSearchError(res.ok ? null : res.error);
        })
        .catch(() => {
          if (!live) return;
          setResults([]);
          setSearchError("Products couldn't be loaded. Check your connection and try again.");
        });
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, handle]);
  const toggle = (id: string, on: boolean) => setPicked((list) => (on ? [...list, id] : list.filter((x) => x !== id)));
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add products</DialogTitle>
          <DialogDescription>Selected products ship with the rates in {profileName}.</DialogDescription>
        </DialogHeader>
        <Input autoFocus aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="max-h-80 divide-y divide-[var(--p-border)] overflow-y-auto">
          {results?.map((p) => {
            const elsewhere = p.profileName && p.profileName !== profileName ? p.profileName : null;
            return (
              <li key={p.id}>
                <label className="flex items-center gap-3 px-2 py-2 text-[13px] hover:bg-[var(--p-surface-hover)]">
                  <Checkbox aria-label={p.title} checked={picked.includes(p.id)} onCheckedChange={(c) => toggle(p.id, c === true)} />
                  <Thumb url={p.imageUrl} />
                  <span className="min-w-0 flex-1 truncate">{p.title}</span>
                  {elsewhere && <StatusBadge tone="info">In {elsewhere}</StatusBadge>}
                </label>
              </li>
            );
          })}
          {results === null && <li className="px-2 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">Searching…</li>}
          {results?.length === 0 &&
            (searchError ? (
              <li role="alert" className="px-2 py-6 text-center text-[13px] text-[var(--p-critical)]">
                {searchError}
              </li>
            ) : (
              <li className="px-2 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No products found</li>
            ))}
        </ul>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-[var(--p-text-subdued)]">{picked.length} selected</span>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" disabled={saving} onClick={() => onDone(picked)}>
            {saving ? "Saving…" : "Done"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
