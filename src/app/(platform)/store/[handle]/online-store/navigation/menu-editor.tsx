"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, CornerDownRight, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toHandle } from "@/lib/handle";
import type { MenuItemInput, MenuItemTypeName } from "@/server/modules/menus";
import { deleteMenuAction, saveMenuAction } from "./actions";

type Option = { id: string; title: string };
type MenuState = { title: string; handle: string; items: MenuItemInput[] };
type Path = number[];

const POLICIES = [
  { value: "PRIVACY_POLICY", label: "Privacy policy" },
  { value: "REFUND_POLICY", label: "Refund policy" },
  { value: "SHIPPING_POLICY", label: "Shipping policy" },
  { value: "TERMS_OF_SERVICE", label: "Terms of service" },
];

const TYPE_LABELS: Record<MenuItemTypeName, string> = {
  FRONTPAGE: "Home page",
  CATALOG: "All products",
  COLLECTIONS: "Collections list",
  COLLECTION: "Collection",
  PRODUCT: "Product",
  PAGE: "Page",
  BLOG: "Blog",
  ARTICLE: "Blog post",
  SEARCH: "Search",
  SHOP_POLICY: "Policy",
  CUSTOMER_ACCOUNT_PAGE: "Account",
  HTTP: "Web address",
};
const PICKABLE: MenuItemTypeName[] = ["FRONTPAGE", "CATALOG", "COLLECTIONS", "COLLECTION", "PRODUCT", "SEARCH", "SHOP_POLICY", "CUSTOMER_ACCOUNT_PAGE", "HTTP"];

// immutable tree helpers addressed by index paths
const getAt = (items: MenuItemInput[], path: Path): MenuItemInput => path.slice(1).reduce((node, i) => node.items[i], items[path[0]]);
function update(items: MenuItemInput[], path: Path, fn: (list: MenuItemInput[], index: number) => MenuItemInput[]): MenuItemInput[] {
  if (path.length === 1) return fn(items, path[0]);
  return items.map((it, i) => (i === path[0] ? { ...it, items: update(it.items, path.slice(1), fn) } : it));
}

export function MenuEditor({ handle, menuId, isDefault, initial, collections, products }: { handle: string; menuId: string | null; isDefault: boolean; initial: MenuState; collections: Option[]; products: Option[] }) {
  const router = useRouter();
  const [menu, setMenu] = useState<MenuState>(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [editing, setEditing] = useState<{ path: Path | null; parent: Path | null; item: MenuItemInput } | null>(null);
  const [saving, start] = useTransition();
  const dirty = JSON.stringify(menu) !== baseline;

  const setItems = (items: MenuItemInput[]) => setMenu((m) => ({ ...m, items }));
  const save = () =>
    start(async () => {
      const res = await saveMenuAction(handle, menuId, menu);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Menu saved");
      if (!menuId) {
        setMenu(initial);
        setBaseline(JSON.stringify(initial));
        router.replace(`/store/${handle}/online-store/navigation/${res.data.id}`);
      } else {
        setBaseline(JSON.stringify(menu));
        router.refresh();
      }
    });

  const labelFor = (item: MenuItemInput) => {
    if (item.type === "COLLECTION") return `Collection: ${collections.find((c) => c.id === item.resourceId)?.title ?? "missing"}`;
    if (item.type === "PRODUCT") return `Product: ${products.find((p) => p.id === item.resourceId)?.title ?? "missing"}`;
    if (item.type === "SHOP_POLICY") return POLICIES.find((p) => p.value === item.url)?.label ?? "Policy";
    if (item.type === "HTTP") return item.url ?? "";
    return TYPE_LABELS[item.type];
  };

  const renderItems = (items: MenuItemInput[], parent: Path, depth: number): React.ReactNode => (
    <ul className={depth > 0 ? "ml-6 border-l border-[var(--p-border)] pl-3" : ""}>
      {items.map((item, i) => {
        const path = [...parent, i];
        return (
          <li key={path.join("-")} className="py-1">
            <div className="flex items-center gap-2 rounded-lg border border-[var(--p-border)] bg-white px-3 py-2 text-[13px]">
              {depth > 0 && <CornerDownRight className="size-3.5 text-[var(--p-text-subdued)]" />}
              <span className="flex-1">
                <span className="font-medium">{item.title}</span>
                <span className="ml-2 text-xs text-[var(--p-text-subdued)]">{labelFor(item)}</span>
              </span>
              <Button type="button" variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => setItems(update(menu.items, path, (list, k) => list.map((x, j) => (j === k - 1 ? list[k] : j === k ? list[k - 1] : x))))}>
                <ArrowUp className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="Move down" disabled={i === items.length - 1} onClick={() => setItems(update(menu.items, path, (list, k) => list.map((x, j) => (j === k + 1 ? list[k] : j === k ? list[k + 1] : x))))}>
                <ArrowDown className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${item.title}`} onClick={() => setEditing({ path, parent: null, item })}>
                <Pencil className="size-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${item.title}`} onClick={() => setItems(update(menu.items, path, (list, k) => list.filter((_, j) => j !== k)))}>
                <Trash2 className="size-3.5" />
              </Button>
            </div>
            {item.items.length > 0 && renderItems(item.items, path, depth + 1)}
            {depth < 2 && (
              <button type="button" className="ml-6 mt-1 text-xs text-[var(--p-link)] hover:underline" onClick={() => setEditing({ path: null, parent: path, item: { title: "", type: "COLLECTION", items: [] } })}>
                + Add item to {item.title}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setMenu(JSON.parse(baseline))} />
      <AdminPage title={menuId ? menu.title || "Menu" : "Add menu"} backHref={`/store/${handle}/online-store/navigation`} narrow>
        <div className="space-y-4">
          <Card>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" htmlFor="menuTitle">
                <Input id="menuTitle" value={menu.title} onChange={(e) => setMenu((m) => ({ ...m, title: e.target.value }))} placeholder="e.g. Sidebar menu" />
              </Field>
              <Field label="Handle" htmlFor="menuHandle" help="Themes use the handle to find the menu">
                <Input id="menuHandle" value={menu.handle} disabled={isDefault} placeholder={toHandle(menu.title)} onChange={(e) => setMenu((m) => ({ ...m, handle: toHandle(e.target.value) }))} />
              </Field>
            </div>
          </Card>
          <Card title="Menu items">
            {menu.items.length === 0 ? <p className="py-4 text-center text-[13px] text-[var(--p-text-subdued)]">This menu doesn’t have any items.</p> : renderItems(menu.items, [], 0)}
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => setEditing({ path: null, parent: [], item: { title: "", type: "COLLECTION", items: [] } })}>
              <Plus className="size-4" /> Add menu item
            </Button>
          </Card>
          {menuId && !isDefault && (
            <Button
              type="button"
              variant="outline"
              className="text-[var(--p-critical)]"
              onClick={() => {
                if (!window.confirm("Delete this menu?")) return;
                start(async () => {
                  const res = await deleteMenuAction(handle, menuId);
                  if (!res.ok) return void toast.error(res.error);
                  router.push(`/store/${handle}/online-store/navigation`);
                });
              }}
            >
              Delete menu
            </Button>
          )}
        </div>
      </AdminPage>

      {editing && (
        <ItemDialog
          item={editing.item}
          collections={collections}
          products={products}
          onClose={() => setEditing(null)}
          onSave={(item) => {
            if (editing.path) setItems(update(menu.items, editing.path, (list, k) => list.map((x, j) => (j === k ? { ...item, items: x.items } : x))));
            else if (editing.parent && editing.parent.length === 0) setItems([...menu.items, item]);
            else if (editing.parent) {
              const parentNode = getAt(menu.items, editing.parent);
              setItems(update(menu.items, editing.parent, (list, k) => list.map((x, j) => (j === k ? { ...parentNode, items: [...parentNode.items, item] } : x))));
            }
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function ItemDialog({ item, collections, products, onClose, onSave }: { item: MenuItemInput; collections: Option[]; products: Option[]; onClose: () => void; onSave: (item: MenuItemInput) => void }) {
  const [draft, setDraft] = useState<MenuItemInput>(item);
  const needsResource = draft.type === "COLLECTION" || draft.type === "PRODUCT";
  const valid = draft.title.trim() && (!needsResource || draft.resourceId) && (draft.type !== "HTTP" || draft.url) && (draft.type !== "SHOP_POLICY" || draft.url);
  const autoTitle = (patch: Partial<MenuItemInput>) => {
    const next = { ...draft, ...patch };
    if (!draft.title) {
      if (next.type === "COLLECTION") next.title = collections.find((c) => c.id === next.resourceId)?.title ?? "";
      else if (next.type === "PRODUCT") next.title = products.find((p) => p.id === next.resourceId)?.title ?? "";
      else if (next.type === "SHOP_POLICY") next.title = POLICIES.find((p) => p.value === next.url)?.label ?? "";
      else if (next.type !== "HTTP") next.title = TYPE_LABELS[next.type];
    }
    setDraft(next);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item.title ? "Edit menu item" : "Add menu item"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Label" htmlFor="itemTitle">
            <Input id="itemTitle" value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
          </Field>
          <Field label="Link to" htmlFor="itemType">
            <select id="itemType" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={draft.type} onChange={(e) => autoTitle({ type: e.target.value as MenuItemTypeName, resourceId: null, url: null })}>
              {PICKABLE.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>
          {draft.type === "COLLECTION" && (
            <Field label="Collection" htmlFor="itemCollection">
              <select id="itemCollection" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={draft.resourceId ?? ""} onChange={(e) => autoTitle({ resourceId: e.target.value || null })}>
                <option value="">Select a collection</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {draft.type === "PRODUCT" && (
            <Field label="Product" htmlFor="itemProduct">
              <select id="itemProduct" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={draft.resourceId ?? ""} onChange={(e) => autoTitle({ resourceId: e.target.value || null })}>
                <option value="">Select a product</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {draft.type === "SHOP_POLICY" && (
            <Field label="Policy" htmlFor="itemPolicy">
              <select id="itemPolicy" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={draft.url ?? ""} onChange={(e) => autoTitle({ url: e.target.value || null })}>
                <option value="">Select a policy</option>
                {POLICIES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {draft.type === "HTTP" && (
            <Field label="Web address" htmlFor="itemUrl" help="A full URL (https://…) or a path on your store (/pages/about)">
              <Input id="itemUrl" value={draft.url ?? ""} onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))} placeholder="https://" />
            </Field>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!valid} onClick={() => onSave({ ...draft, title: draft.title.trim() })}>
            {item.title ? "Done" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
