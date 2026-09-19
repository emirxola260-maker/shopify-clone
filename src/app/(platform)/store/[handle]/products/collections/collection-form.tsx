"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, ImageIcon, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, productStatusBadge } from "@/components/admin/fields";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { SaveBar } from "@/components/admin/save-bar";
import { uploadFile } from "@/components/admin/media-uploader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { COLUMN_LABELS, MONEY_COLUMNS, RELATION_LABELS, RELATIONS_FOR, type RuleColumn, type RuleRelation } from "@/lib/catalog/collection-rules";
import { SORT_ORDER_LABELS, type CollectionInput } from "@/lib/schemas/collection";
import { parseMoney, toMajorString } from "@/lib/money";
import { toHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { deleteCollectionsAction, saveCollectionAction } from "./actions";
import { searchProductsAction } from "../actions";

type ProductLite = { id: string; title: string; status: "ACTIVE" | "DRAFT" | "ARCHIVED"; imageUrl: string | null };

const COLUMNS = Object.keys(COLUMN_LABELS).filter((c) => !c.includes("METAFIELD") && c !== "PRODUCT_CATEGORY_ID") as RuleColumn[];
const NO_VALUE: RuleRelation[] = ["IS_SET", "IS_NOT_SET"];

export function CollectionForm(props: {
  handle: string;
  currency: string;
  collectionId: string | null;
  storefrontUrl: string;
  initial: CollectionInput;
  initialImageUrl: string | null;
  initialProducts: ProductLite[];
  productsCount: number;
  /** Custom data card, rendered by the page (it reads the store's metafield definitions). */
  metafields?: React.ReactNode;
}) {
  const { handle, currency, collectionId } = props;
  const router = useRouter();
  // rule conditions for money columns are shown in major units, stored in minor units
  const toUi = (input: CollectionInput): CollectionInput => ({
    ...input,
    rules: input.rules.map((r) => (MONEY_COLUMNS.has(r.column) && r.condition ? { ...r, condition: toMajorString(Number(r.condition), currency) } : r)),
  });
  const [form, setForm] = useState<CollectionInput>(() => toUi(props.initial));
  const [baseline, setBaseline] = useState(() => JSON.stringify(toUi(props.initial)));
  const [imageUrl, setImageUrl] = useState(props.initialImageUrl);
  const [products, setProducts] = useState<ProductLite[]>(props.initialProducts);
  // the page loads a window of a long collection; what it did not load is kept on save, and said so
  const unlisted = Math.max(0, props.productsCount - props.initialProducts.length);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const imageInput = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(form) !== baseline;
  const set = <K extends keyof CollectionInput>(k: K, v: CollectionInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = () =>
    start(async () => {
      const payload: CollectionInput = {
        ...form,
        rules: form.rules.map((r) => (MONEY_COLUMNS.has(r.column) ? { ...r, condition: String(parseMoney(r.condition, currency) ?? "") } : r)),
      };
      const res = await saveCollectionAction(handle, collectionId, payload);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      toast.success(collectionId ? "Collection saved" : "Collection created");
      if (!collectionId) {
        const blank = toUi(props.initial);
        setForm(blank);
        setBaseline(JSON.stringify(blank));
        router.replace(`/store/${handle}/products/collections/${res.data.id}`);
      } else {
        setBaseline(JSON.stringify(form));
        router.refresh();
      }
    });

  const updateRule = (i: number, patch: Partial<CollectionInput["rules"][number]>) =>
    set(
      "rules",
      form.rules.map((r, k) => {
        if (k !== i) return r;
        const next = { ...r, ...patch };
        if (patch.column && !RELATIONS_FOR[next.column].includes(next.relation)) next.relation = RELATIONS_FOR[next.column][0];
        if (NO_VALUE.includes(next.relation)) next.condition = "";
        return next;
      }),
    );

  const setProductOrder = (list: ProductLite[]) => {
    setProducts(list);
    set("productIds", list.map((p) => p.id));
  };

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setForm(JSON.parse(baseline))} />
      <AdminPage title={collectionId ? form.title || "Untitled collection" : "Create collection"} backHref={`/store/${handle}/products/collections`}>
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            <Card>
              <div className="space-y-4">
                <Field label="Title" htmlFor="title" error={errors.title?.[0]}>
                  <Input id="title" value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Summer collection, Under $100, Staff picks" />
                </Field>
                <Field label="Description">
                  <RichTextEditor value={form.descriptionHtml} onChange={(html) => set("descriptionHtml", html)} ariaLabel="Collection description" minHeight={120} />
                </Field>
              </div>
            </Card>

            {!collectionId && (
              <Card title="Collection type">
                <div className="space-y-3 text-[13px]">
                  <label className="flex items-start gap-2">
                    <input type="radio" name="type" checked={form.type === "CUSTOM"} onChange={() => setForm((f) => ({ ...f, type: "CUSTOM", sortOrder: "MANUAL" }))} className="mt-1" />
                    <span>
                      <span className="font-medium">Manual</span>
                      <span className="block text-[var(--p-text-subdued)]">Add products to this collection one by one.</span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="radio" name="type" checked={form.type === "SMART"} onChange={() => setForm((f) => ({ ...f, type: "SMART", sortOrder: f.sortOrder === "MANUAL" ? "BEST_SELLING" : f.sortOrder }))} className="mt-1" />
                    <span>
                      <span className="font-medium">Smart</span>
                      <span className="block text-[var(--p-text-subdued)]">Existing and future products that match the conditions you set are added automatically.</span>
                    </span>
                  </label>
                </div>
              </Card>
            )}

            {form.type === "SMART" && (
              <Card title="Conditions">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-4 text-[13px]">
                    <span>Products must match:</span>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={!form.appliedDisjunctively} onChange={() => set("appliedDisjunctively", false)} /> all conditions
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={form.appliedDisjunctively} onChange={() => set("appliedDisjunctively", true)} /> any condition
                    </label>
                  </div>
                  {form.rules.map((r, i) => (
                    <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
                      <select aria-label="Condition field" className="h-9 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-[13px]" value={r.column} onChange={(e) => updateRule(i, { column: e.target.value as RuleColumn })}>
                        {COLUMNS.map((c) => (
                          <option key={c} value={c}>
                            {COLUMN_LABELS[c]}
                          </option>
                        ))}
                      </select>
                      <select aria-label="Condition relation" className="h-9 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-[13px]" value={r.relation} onChange={(e) => updateRule(i, { relation: e.target.value as RuleRelation })}>
                        {RELATIONS_FOR[r.column].map((rel) => (
                          <option key={rel} value={rel}>
                            {RELATION_LABELS[rel]}
                          </option>
                        ))}
                      </select>
                      <Input aria-label="Condition value" disabled={NO_VALUE.includes(r.relation)} value={r.condition} inputMode={MONEY_COLUMNS.has(r.column) || r.column.includes("WEIGHT") || r.column.includes("INVENTORY") ? "decimal" : "text"} placeholder={MONEY_COLUMNS.has(r.column) ? "0.00" : r.column === "VARIANT_WEIGHT" ? "grams" : ""} onChange={(e) => updateRule(i, { condition: e.target.value })} />
                      <Button type="button" variant="ghost" size="icon" aria-label="Remove condition" disabled={form.rules.length === 1} onClick={() => set("rules", form.rules.filter((_, k) => k !== i))}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ))}
                  {errors.rules && <p className="text-xs text-[var(--p-critical)]">{errors.rules[0]}</p>}
                  <Button type="button" variant="outline" size="sm" onClick={() => set("rules", [...form.rules, { column: "TAG", relation: "EQUALS", condition: "" }])}>
                    <Plus className="size-4" /> Add another condition
                  </Button>
                </div>
              </Card>
            )}

            {collectionId && (
              <Card
                title={`Products${form.type === "SMART" ? ` (${props.productsCount})` : ""}`}
                actions={
                  <label className="flex items-center gap-2 text-xs text-[var(--p-text-subdued)]">
                    Sort
                    <select aria-label="Sort products" className="h-7 rounded-md border border-[var(--p-border-strong)] bg-white px-1.5 text-xs text-[var(--p-text)]" value={form.sortOrder} onChange={(e) => set("sortOrder", e.target.value as CollectionInput["sortOrder"])}>
                      {Object.entries(SORT_ORDER_LABELS)
                        .filter(([k]) => form.type === "CUSTOM" || k !== "MANUAL")
                        .map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                    </select>
                  </label>
                }
              >
                {form.type === "CUSTOM" && (
                  <Button type="button" variant="outline" size="sm" className="mb-3" onClick={() => setPickerOpen(true)}>
                    <Search className="size-4" /> Browse products
                  </Button>
                )}
                {unlisted > 0 && (
                  <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">
                    Showing the first {props.initialProducts.length} of {props.productsCount} products.
                    {form.type === "CUSTOM" && ` The other ${unlisted} stay in this collection, after these, when you save.`}
                  </p>
                )}
                {products.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[var(--p-text-subdued)]">{form.type === "SMART" ? "No products match these conditions yet." : "There are no products in this collection."}</p>
                ) : (
                  <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
                    {products.map((p, i) => (
                      <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                        <span className="text-xs text-[var(--p-text-subdued)]">{i + 1}.</span>
                        <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
                        </span>
                        <span className="flex-1 truncate">{p.title}</span>
                        {productStatusBadge(p.status)}
                        {form.type === "CUSTOM" && (
                          <span className="flex">
                            {form.sortOrder === "MANUAL" && (
                              <>
                                <Button type="button" variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => setProductOrder(products.map((x, k) => (k === i - 1 ? products[i] : k === i ? products[i - 1] : x)))}>
                                  <ArrowUp className="size-3.5" />
                                </Button>
                                <Button type="button" variant="ghost" size="icon" aria-label="Move down" disabled={i === products.length - 1} onClick={() => setProductOrder(products.map((x, k) => (k === i + 1 ? products[i] : k === i ? products[i + 1] : x)))}>
                                  <ArrowDown className="size-3.5" />
                                </Button>
                              </>
                            )}
                            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${p.title}`} onClick={() => setProductOrder(products.filter((x) => x.id !== p.id))}>
                              <X className="size-3.5" />
                            </Button>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}

            <Card title="Search engine listing">
              <div className="space-y-4">
                <Field label="Page title" htmlFor="seoTitle">
                  <Input id="seoTitle" maxLength={70} value={form.seoTitle ?? ""} placeholder={form.title} onChange={(e) => set("seoTitle", e.target.value || null)} />
                </Field>
                <Field label="Meta description" htmlFor="seoDescription">
                  <Textarea id="seoDescription" maxLength={320} rows={2} value={form.seoDescription ?? ""} onChange={(e) => set("seoDescription", e.target.value || null)} />
                </Field>
                <Field label="URL handle" htmlFor="collectionHandle" help={`${props.storefrontUrl.replace(/\/$/, "")}/collections/${form.handle || toHandle(form.title) || "…"}`}>
                  <Input id="collectionHandle" value={form.handle} placeholder={toHandle(form.title)} onChange={(e) => set("handle", toHandle(e.target.value))} />
                </Field>
              </div>
            </Card>
          </div>

          <div className="space-y-4">
            <Card title="Publishing">
              <label className="flex items-center justify-between text-[13px]">
                Online Store
                <Switch checked={form.published} onCheckedChange={(c) => set("published", c)} aria-label="Published on Online Store" />
              </label>
            </Card>
            <Card title="Image">
              <input
                ref={imageInput}
                type="file"
                accept="image/*"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try {
                    const m = await uploadFile(handle, file);
                    set("imageFileId", m.id);
                    setImageUrl(m.url);
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Upload failed");
                  }
                }}
              />
              {imageUrl && form.imageFileId ? (
                <div className="space-y-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={imageUrl} alt="" className="aspect-video w-full rounded-lg object-cover" />
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => imageInput.current?.click()}>
                      Change
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => set("imageFileId", null)}>
                      Remove
                    </Button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => imageInput.current?.click()} className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-[var(--p-border-strong)] py-6 text-[13px] hover:bg-[var(--p-surface-hover)]">
                  <span className="rounded-md border border-[var(--p-border-strong)] bg-white px-3 py-1 font-medium">Add image</span>
                </button>
              )}
            </Card>
            {props.metafields}
          </div>
        </div>
        {collectionId && (
          <div className="mt-6 border-t border-[var(--p-border)] pt-4">
            <Button type="button" variant="outline" className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
              Delete collection
            </Button>
          </div>
        )}
      </AdminPage>

      {pickerOpen && (
        <ProductPicker
          handle={handle}
          selected={products}
          onClose={() => setPickerOpen(false)}
          onDone={(list) => {
            setProductOrder(list);
            setPickerOpen(false);
          }}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {form.title || "this collection"}?</AlertDialogTitle>
            <AlertDialogDescription>The products stay in your store; only the collection is removed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90"
              onClick={() =>
                start(async () => {
                  const res = await deleteCollectionsAction(handle, [collectionId!]);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success("Collection deleted");
                  router.push(`/store/${handle}/products/collections`);
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Resource picker dialog: search products and tick the ones to include. */
export function ProductPicker({ handle, selected, onClose, onDone }: { handle: string; selected: ProductLite[]; onClose: () => void; onDone: (list: ProductLite[]) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ProductLite[]>([]);
  const [picked, setPicked] = useState<ProductLite[]>(selected);
  useEffect(() => {
    const t = setTimeout(() => {
      searchProductsAction(handle, q).then(setResults);
    }, 150);
    return () => clearTimeout(t);
  }, [q, handle]);
  const has = (id: string) => picked.some((p) => p.id === id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add products</DialogTitle>
        </DialogHeader>
        <Input autoFocus placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="max-h-80 divide-y divide-[var(--p-border)] overflow-y-auto">
          {results.map((p) => (
            <li key={p.id}>
              <label className={cn("flex items-center gap-3 px-2 py-2 text-[13px] hover:bg-[var(--p-surface-hover)]")}>
                <Checkbox checked={has(p.id)} onCheckedChange={(c) => setPicked((list) => (c === true ? [...list, p] : list.filter((x) => x.id !== p.id)))} />
                <span className="size-9 shrink-0 overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.imageUrl && <img src={p.imageUrl} alt="" className="h-full w-full object-cover" />}
                </span>
                <span className="flex-1 truncate">{p.title}</span>
                {productStatusBadge(p.status)}
              </label>
            </li>
          ))}
          {results.length === 0 && <li className="px-2 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">No products found</li>}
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
