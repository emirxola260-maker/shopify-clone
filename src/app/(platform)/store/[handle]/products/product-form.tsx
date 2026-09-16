"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { ExternalLink, GripVertical, ImageIcon, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, MoneyInput, StatusBadge, SuggestInput, TagInput } from "@/components/admin/fields";
import { MediaUploader, type MediaItem } from "@/components/admin/media-uploader";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { generateCombinations, normalizeOptions, optionValuesKey, variantTitle } from "@/lib/catalog/variants";
import { fromGrams, toGrams, WEIGHT_UNIT_LABEL, type ProductInput, type VariantInput } from "@/lib/schemas/product";
import { formatMoney } from "@/lib/money";
import { toHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { deleteProductsAction, saveProductAction } from "./actions";

type Location = { id: string; name: string };
type CollectionOption = { id: string; title: string; type: "CUSTOM" | "SMART" };

export type ProductFormProps = {
  handle: string;
  currency: string;
  productId: string | null;
  initial: ProductInput;
  initialMedia: MediaItem[];
  locations: Location[];
  facets: { vendors: string[]; productTypes: string[]; tags: string[] };
  collections: CollectionOption[];
  smartCollections: { id: string; title: string }[];
  storefrontUrl: string;
  /** Custom data card, rendered by the page (it reads the store's metafield definitions). */
  metafields?: React.ReactNode;
};

const blankVariant = (template: VariantInput, optionValues: string[]): VariantInput => ({ ...template, id: undefined, optionValues, sku: null, barcode: null, mediaFileId: null });

/** Recompute the variant list for a new option set, keeping existing variants by combination. */
function variantsFor(options: ProductInput["options"], current: VariantInput[]): VariantInput[] {
  const normalized = normalizeOptions(options.map((o) => ({ name: o.name, values: o.values.map((v) => v.name) })));
  const combos = generateCombinations(normalized);
  const byKey = new Map(current.map((v) => [optionValuesKey(v.optionValues), v]));
  const template = current[0];
  return combos.map((combo) => byKey.get(optionValuesKey(combo)) ?? blankVariant(template, combo));
}

export function ProductForm(props: ProductFormProps) {
  const { handle, currency, productId, locations, facets, collections, smartCollections } = props;
  const router = useRouter();
  const [form, setForm] = useState<ProductInput>(props.initial);
  const [media, setMedia] = useState<MediaItem[]>(props.initialMedia);
  const [baseline, setBaseline] = useState(() => JSON.stringify({ f: props.initial, m: props.initialMedia.map((m) => m.id) }));
  const [saving, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [editing, setEditing] = useState<number | null>(null);
  const [seoOpen, setSeoOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const dirty = JSON.stringify({ f: form, m: media.map((m) => m.id) }) !== baseline;
  const set = <K extends keyof ProductInput>(key: K, value: ProductInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const hasOptions = normalizeOptions(form.options.map((o) => ({ name: o.name, values: o.values.map((v) => v.name) }))).length > 0;
  const single = form.variants[0];

  const updateVariant = (index: number, patch: Partial<VariantInput>) => setForm((f) => ({ ...f, variants: f.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)) }));
  const qty = (v: VariantInput, loc: string) => v.inventory.find((q) => q.locationId === loc)?.available ?? 0;
  const setQty = (index: number, loc: string, available: number) =>
    updateVariant(index, {
      inventory: form.variants[index].inventory.some((q) => q.locationId === loc)
        ? form.variants[index].inventory.map((q) => (q.locationId === loc ? { ...q, available } : q))
        : [...form.variants[index].inventory, { locationId: loc, available }],
    });

  const setOptions = (options: ProductInput["options"], rename?: { optionIndex: number; from: string; to: string }) =>
    setForm((f) => {
      let variants = f.variants;
      if (rename) variants = variants.map((v) => (v.optionValues[rename.optionIndex] === rename.from ? { ...v, optionValues: v.optionValues.map((x, i) => (i === rename.optionIndex ? rename.to : x)) } : v));
      return { ...f, options, variants: variantsFor(options, variants) };
    });

  const save = () =>
    start(async () => {
      setErrors({});
      const payload: ProductInput = { ...form, mediaFileIds: media.map((m) => m.id) };
      const res = await saveProductAction(handle, productId, payload);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        toast.error(res.error);
        return;
      }
      toast.success(productId ? "Product saved" : "Product created");
      if (!productId) {
        // Next keeps visited routes mounted (hidden); reset so "Add product" starts blank next time
        setForm(props.initial);
        setMedia([]);
        setBaseline(JSON.stringify({ f: props.initial, m: [] }));
        router.replace(`/store/${handle}/products/${res.data.id}`);
      } else {
        setBaseline(JSON.stringify({ f: form, m: media.map((m) => m.id) }));
        router.refresh();
      }
    });

  const discard = () => {
    const b = JSON.parse(baseline) as { f: ProductInput };
    setForm(b.f);
    setMedia(props.initialMedia);
  };

  const onSale = single.compareAtPrice != null && single.compareAtPrice > single.price;
  const profit = single.unitCost != null ? single.price - single.unitCost : null;
  const margin = profit != null && single.price > 0 ? Math.round((profit / single.price) * 1000) / 10 : null;
  const productUrl = `${props.storefrontUrl.replace(/\/$/, "")}/products/${form.handle || toHandle(form.title) || "product"}`;
  const seoDescription = form.seoDescription ?? form.descriptionHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  const manualCollections = collections.filter((c) => c.type === "CUSTOM");

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={discard} />
      <AdminPage
        title={productId ? form.title || "Untitled product" : "Add product"}
        backHref={`/store/${handle}/products`}
        subtitle={productId ? productStatusLine(form.status) : undefined}
        actions={
          productId && form.status === "ACTIVE" ? (
            <Button asChild variant="outline" size="sm">
              <a href={productUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="size-4" /> Preview
              </a>
            </Button>
          ) : undefined
        }
      >
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            <Card>
              <div className="space-y-4">
                <Field label="Title" htmlFor="title" error={errors.title?.[0]}>
                  <Input id="title" value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Short sleeve t-shirt" />
                </Field>
                <Field label="Description">
                  <RichTextEditor value={form.descriptionHtml} onChange={(html) => set("descriptionHtml", html)} ariaLabel="Description" />
                </Field>
              </div>
            </Card>

            <Card title="Media">
              <MediaUploader storeHandle={handle} value={media} onChange={setMedia} />
            </Card>

            {!hasOptions && (
              <>
                <Card title="Pricing">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Price" htmlFor="price" error={errors["variants.0.price"]?.[0]}>
                      <MoneyInput id="price" value={single.price} onChange={(v) => updateVariant(0, { price: v ?? 0 })} currency={currency} />
                    </Field>
                    <Field label="Compare-at price" htmlFor="compare" help={onSale ? `On sale: ${Math.round((1 - single.price / single.compareAtPrice!) * 100)}% off` : "Shows as a crossed-out price"}>
                      <MoneyInput id="compare" value={single.compareAtPrice} onChange={(v) => updateVariant(0, { compareAtPrice: v })} currency={currency} allowEmpty placeholder="" />
                    </Field>
                  </div>
                  <label className="mt-4 flex items-center gap-2 text-[13px]">
                    <Checkbox checked={single.taxable} onCheckedChange={(c) => updateVariant(0, { taxable: c === true })} /> Charge tax on this product
                  </label>
                  <div className="mt-4 grid gap-4 border-t border-[var(--p-border)] pt-4 sm:grid-cols-3">
                    <Field label="Cost per item" htmlFor="cost" help="Customers won’t see this">
                      <MoneyInput id="cost" value={single.unitCost} onChange={(v) => updateVariant(0, { unitCost: v })} currency={currency} allowEmpty placeholder="" />
                    </Field>
                    <Field label="Profit">
                      <p className="flex h-9 items-center text-sm text-[var(--p-text-subdued)]">{profit != null ? formatMoney(profit, currency) : "--"}</p>
                    </Field>
                    <Field label="Margin">
                      <p className="flex h-9 items-center text-sm text-[var(--p-text-subdued)]">{margin != null ? `${margin}%` : "--"}</p>
                    </Field>
                  </div>
                </Card>

                <Card title="Inventory">
                  <label className="flex items-center gap-2 text-[13px]">
                    <Checkbox checked={single.tracked} onCheckedChange={(c) => updateVariant(0, { tracked: c === true })} /> Track quantity
                  </label>
                  {single.tracked && (
                    <div className="mt-3 divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
                      <div className="flex justify-between bg-[var(--p-surface-secondary)] px-3 py-2 text-xs text-[var(--p-text-subdued)]">
                        <span>Location</span>
                        <span>Available</span>
                      </div>
                      {locations.map((loc) => (
                        <div key={loc.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                          <span>{loc.name}</span>
                          <Input aria-label={`Available at ${loc.name}`} type="number" className="h-8 w-28 text-right" value={qty(single, loc.id)} onChange={(e) => setQty(0, loc.id, Math.trunc(Number(e.target.value) || 0))} />
                        </div>
                      ))}
                    </div>
                  )}
                  {single.tracked && (
                    <label className="mt-3 flex items-center gap-2 text-[13px]">
                      <Checkbox checked={single.inventoryPolicy === "CONTINUE"} onCheckedChange={(c) => updateVariant(0, { inventoryPolicy: c === true ? "CONTINUE" : "DENY" })} /> Continue selling when out of stock
                    </label>
                  )}
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <Field label="SKU (Stock Keeping Unit)" htmlFor="sku">
                      <Input id="sku" value={single.sku ?? ""} onChange={(e) => updateVariant(0, { sku: e.target.value || null })} />
                    </Field>
                    <Field label="Barcode (ISBN, UPC, GTIN, etc.)" htmlFor="barcode">
                      <Input id="barcode" value={single.barcode ?? ""} onChange={(e) => updateVariant(0, { barcode: e.target.value || null })} />
                    </Field>
                  </div>
                </Card>

                <Card title="Shipping">
                  <label className="flex items-center gap-2 text-[13px]">
                    <Checkbox checked={single.requiresShipping} onCheckedChange={(c) => updateVariant(0, { requiresShipping: c === true })} /> This is a physical product
                  </label>
                  {single.requiresShipping && <WeightInput variant={single} onChange={(patch) => updateVariant(0, patch)} />}
                </Card>
              </>
            )}

            <Card title="Variants">
              <OptionsEditor options={form.options} onChange={setOptions} />
              {hasOptions && (
                <div className="mt-4">
                  {locations.length > 1 && (
                    <div className="mb-2 flex items-center justify-end gap-2 text-xs">
                      <span className="text-[var(--p-text-subdued)]">Quantities at</span>
                      <select className="h-7 rounded-md border border-[var(--p-border-strong)] bg-white px-2" value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Location for quantities">
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="overflow-x-auto rounded-lg border border-[var(--p-border)]">
                    <table className="w-full text-[13px]">
                      <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Variant</th>
                          <th className="px-2 py-2 font-medium">Price</th>
                          <th className="px-2 py-2 font-medium">Available</th>
                          <th className="px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {form.variants.map((v, i) => {
                          const img = media.find((m) => m.id === v.mediaFileId);
                          return (
                            <tr key={v.id ?? optionValuesKey(v.optionValues)} className="border-t border-[var(--p-border)]">
                              <td className="px-3 py-2">
                                <span className="flex items-center gap-2">
                                  <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    {img ? <img src={img.url} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" />}
                                  </span>
                                  {variantTitle(v.optionValues)}
                                </span>
                              </td>
                              <td className="w-36 px-2 py-2">
                                <MoneyInput ariaLabel={`Price of ${variantTitle(v.optionValues)}`} value={v.price} onChange={(p) => updateVariant(i, { price: p ?? 0 })} currency={currency} />
                              </td>
                              <td className="w-28 px-2 py-2">
                                {v.tracked ? (
                                  <Input aria-label={`Available of ${variantTitle(v.optionValues)}`} type="number" className="h-9 text-right" value={qty(v, locationId)} onChange={(e) => setQty(i, locationId, Math.trunc(Number(e.target.value) || 0))} />
                                ) : (
                                  <span className="text-xs text-[var(--p-text-subdued)]">Not tracked</span>
                                )}
                              </td>
                              <td className="px-2 py-2 text-right">
                                <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(i)}>
                                  Edit
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-xs text-[var(--p-text-subdued)]">
                    Total inventory at {locations.find((l) => l.id === locationId)?.name ?? "location"}: {form.variants.filter((v) => v.tracked).reduce((s, v) => s + qty(v, locationId), 0)} available
                  </p>
                </div>
              )}
            </Card>

            <Card
              title="Search engine listing"
              actions={
                <Button type="button" variant="ghost" size="sm" onClick={() => setSeoOpen((o) => !o)}>
                  {seoOpen ? "Done" : "Edit"}
                </Button>
              }
            >
              <div className="space-y-0.5">
                <p className="text-xs text-[var(--p-text-subdued)]">{props.storefrontUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")} › products › {form.handle || toHandle(form.title) || "…"}</p>
                <p className="text-[15px] text-[#1a0dab]">{form.seoTitle || form.title || "Page title"}</p>
                <p className="line-clamp-2 text-[13px] text-[var(--p-text-subdued)]">{seoDescription || "Add a description to see how this product might appear in a search engine listing."}</p>
              </div>
              {seoOpen && (
                <div className="mt-4 space-y-4 border-t border-[var(--p-border)] pt-4">
                  <Field label="Page title" htmlFor="seoTitle" help={`${(form.seoTitle ?? "").length} of 70 characters used`}>
                    <Input id="seoTitle" maxLength={70} value={form.seoTitle ?? ""} placeholder={form.title} onChange={(e) => set("seoTitle", e.target.value || null)} />
                  </Field>
                  <Field label="Meta description" htmlFor="seoDescription" help={`${(form.seoDescription ?? "").length} of 320 characters used`}>
                    <Textarea id="seoDescription" maxLength={320} rows={3} value={form.seoDescription ?? ""} onChange={(e) => set("seoDescription", e.target.value || null)} />
                  </Field>
                  <Field label="URL handle" htmlFor="urlHandle" help={productUrl}>
                    <Input id="urlHandle" value={form.handle} placeholder={toHandle(form.title)} onChange={(e) => set("handle", toHandle(e.target.value))} />
                  </Field>
                </div>
              )}
            </Card>
          </div>

          <div className="space-y-4">
            <Card title="Status">
              <select aria-label="Status" className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm" value={form.status} onChange={(e) => set("status", e.target.value as ProductInput["status"])}>
                <option value="ACTIVE">Active</option>
                <option value="DRAFT">Draft</option>
                <option value="ARCHIVED">Archived</option>
              </select>
              <p className="mt-2 text-xs text-[var(--p-text-subdued)]">{form.status === "ACTIVE" ? "Visible on the Online Store." : form.status === "DRAFT" ? "Hidden from all sales channels." : "Hidden and kept for your records."}</p>
            </Card>

            <Card title="Publishing">
              <p className="flex items-center justify-between text-[13px]">
                Online Store {form.status === "ACTIVE" ? <StatusBadge tone="success">Published</StatusBadge> : <StatusBadge>Not published</StatusBadge>}
              </p>
            </Card>

            <Card title="Product organization">
              <div className="space-y-4">
                <Field label="Type" htmlFor="type">
                  <SuggestInput id="type" value={form.productType} onChange={(v) => set("productType", v)} suggestions={facets.productTypes} placeholder="e.g. T-Shirts" />
                </Field>
                <Field label="Vendor" htmlFor="vendor">
                  <SuggestInput id="vendor" value={form.vendor} onChange={(v) => set("vendor", v)} suggestions={facets.vendors} />
                </Field>
                <Field label="Collections">
                  <CollectionPicker options={manualCollections} value={form.collectionIds} onChange={(ids) => set("collectionIds", ids)} />
                  {smartCollections.length > 0 && <p className="text-xs text-[var(--p-text-subdued)]">Also in automated: {smartCollections.map((c) => c.title).join(", ")}</p>}
                </Field>
                <Field label="Tags">
                  <TagInput value={form.tags} onChange={(t) => set("tags", t)} suggestions={facets.tags} />
                </Field>
              </div>
            </Card>
            {props.metafields}
          </div>
        </div>

        {productId && (
          <div className="mt-6 flex justify-start gap-2 border-t border-[var(--p-border)] pt-4">
            {form.status !== "ARCHIVED" && (
              <Button type="button" variant="outline" onClick={() => set("status", "ARCHIVED")}>
                Archive product
              </Button>
            )}
            <Button type="button" variant="outline" className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
              Delete product
            </Button>
          </div>
        )}
      </AdminPage>

      {editing != null && form.variants[editing] && (
        <VariantDialog
          variant={form.variants[editing]}
          currency={currency}
          locations={locations}
          media={media}
          onClose={() => setEditing(null)}
          onChange={(patch) => updateVariant(editing, patch)}
          setQty={(loc, n) => setQty(editing, loc, n)}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {form.title || "this product"}?</AlertDialogTitle>
            <AlertDialogDescription>This can’t be undone. Archive the product instead if you may sell it again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90"
              onClick={() =>
                start(async () => {
                  const res = await deleteProductsAction(handle, [productId!]);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success("Product deleted");
                  router.push(`/store/${handle}/products`);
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

function productStatusLine(status: ProductInput["status"]) {
  return status === "ACTIVE" ? "Active" : status === "DRAFT" ? "Draft" : "Archived";
}

function WeightInput({ variant, onChange }: { variant: VariantInput; onChange: (patch: Partial<VariantInput>) => void }) {
  const [text, setText] = useState(String(fromGrams(variant.weightGrams, variant.weightUnit) || ""));
  return (
    <div className="mt-3 flex max-w-xs items-end gap-2">
      <Field label="Weight" htmlFor="weight" className="flex-1">
        <Input
          id="weight"
          inputMode="decimal"
          value={text}
          placeholder="0.0"
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value.replace(",", "."));
            if (Number.isFinite(n) && n >= 0) onChange({ weightGrams: toGrams(n, variant.weightUnit) });
          }}
        />
      </Field>
      <select
        aria-label="Weight unit"
        className="h-9 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
        value={variant.weightUnit}
        onChange={(e) => {
          const unit = e.target.value as VariantInput["weightUnit"];
          setText(String(fromGrams(variant.weightGrams, unit) || ""));
          onChange({ weightUnit: unit });
        }}
      >
        {Object.entries(WEIGHT_UNIT_LABEL).map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Up to 3 options, each with values; renaming a value keeps the variants that used it. */
function OptionsEditor({ options, onChange }: { options: ProductInput["options"]; onChange: (options: ProductInput["options"], rename?: { optionIndex: number; from: string; to: string }) => void }) {
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const suggestions = ["Size", "Color", "Material", "Style"];
  const commitDraft = (i: number) => {
    const draft = (drafts[i] ?? "").trim();
    if (!draft) return;
    if (options[i].values.some((v) => v.name.toLowerCase() === draft.toLowerCase())) return setDrafts((d) => ({ ...d, [i]: "" }));
    onChange(options.map((o, k) => (k === i ? { ...o, values: [...o.values, { name: draft }] } : o)));
    setDrafts((d) => ({ ...d, [i]: "" }));
  };

  return (
    <div className="space-y-3">
      {options.map((option, i) => (
        <div key={option.id ?? `new-${i}`} className="rounded-lg border border-[var(--p-border)] p-3">
          <div className="flex items-start gap-2">
            <GripVertical className="mt-2 size-4 shrink-0 text-[var(--p-text-subdued)]" />
            <div className="flex-1 space-y-3">
              <Field label="Option name">
                <Input
                  aria-label="Option name"
                  list="option-name-suggestions"
                  value={option.name}
                  placeholder="Size"
                  onChange={(e) => onChange(options.map((o, k) => (k === i ? { ...o, name: e.target.value } : o)))}
                />
              </Field>
              <div className="space-y-2">
                <Label className="text-[13px] font-normal">Option values</Label>
                {option.values.map((value, j) => (
                  <div key={value.id ?? `${i}-${j}`} className="flex items-center gap-2">
                    <Input
                      aria-label={`Value ${j + 1} of ${option.name || "option"}`}
                      value={value.name}
                      onChange={(e) =>
                        onChange(
                          options.map((o, k) => (k === i ? { ...o, values: o.values.map((v, m) => (m === j ? { ...v, name: e.target.value } : v)) } : o)),
                          { optionIndex: i, from: value.name, to: e.target.value },
                        )
                      }
                    />
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove value ${value.name}`} onClick={() => onChange(options.map((o, k) => (k === i ? { ...o, values: o.values.filter((_, m) => m !== j) } : o)))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <Input
                  aria-label={`Add value to ${option.name || "option"}`}
                  value={drafts[i] ?? ""}
                  placeholder={option.values.length ? "Add another value" : "Medium"}
                  onChange={(e) => setDrafts((d) => ({ ...d, [i]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitDraft(i);
                    }
                  }}
                  onBlur={() => commitDraft(i)}
                />
              </div>
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Delete option ${option.name}`} onClick={() => onChange(options.filter((_, k) => k !== i))}>
              <X className="size-4" />
            </Button>
          </div>
        </div>
      ))}
      <datalist id="option-name-suggestions">
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {options.length < 3 && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...options, { name: options.length === 0 ? "Size" : "", values: [] }])}>
          <Plus className="size-4" /> {options.length === 0 ? "Add options like size or color" : "Add another option"}
        </Button>
      )}
    </div>
  );
}

function CollectionPicker({ options, value, onChange }: { options: CollectionOption[]; value: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const filtered = useMemo(() => options.filter((c) => c.title.toLowerCase().includes(q.toLowerCase())), [options, q]);
  const selected = options.filter((c) => value.includes(c.id));
  return (
    <div className="space-y-2">
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" className="w-full justify-start font-normal text-[var(--p-text-subdued)]">
            {selected.length ? `${selected.length} selected` : "Search collections"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-2">
          <Input autoFocus placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="mb-2 h-8" />
          <ul className="max-h-60 overflow-y-auto">
            {filtered.length === 0 && <li className="px-2 py-3 text-xs text-[var(--p-text-subdued)]">No manual collections. Create one under Products › Collections.</li>}
            {filtered.map((c) => (
              <li key={c.id}>
                <label className="flex items-center gap-2 rounded px-2 py-1.5 text-[13px] hover:bg-[var(--p-surface-hover)]">
                  <Checkbox checked={value.includes(c.id)} onCheckedChange={(ch) => onChange(ch === true ? [...value, c.id] : value.filter((x) => x !== c.id))} />
                  {c.title}
                </label>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((c) => (
            <li key={c.id} className="inline-flex items-center gap-1 rounded-md bg-[var(--p-surface-selected)] py-0.5 pl-2 pr-1 text-xs">
              {c.title}
              <button type="button" aria-label={`Remove from ${c.title}`} className="rounded p-0.5 hover:bg-black/10" onClick={() => onChange(value.filter((x) => x !== c.id))}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function VariantDialog({
  variant,
  currency,
  locations,
  media,
  onClose,
  onChange,
  setQty,
}: {
  variant: VariantInput;
  currency: string;
  locations: Location[];
  media: MediaItem[];
  onClose: () => void;
  onChange: (patch: Partial<VariantInput>) => void;
  setQty: (locationId: string, n: number) => void;
}) {
  const qty = (loc: string) => variant.inventory.find((q) => q.locationId === loc)?.available ?? 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{variantTitle(variant.optionValues)}</DialogTitle>
        </DialogHeader>
        <div className="space-y-5">
          {media.length > 0 && (
            <Field label="Variant image">
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => onChange({ mediaFileId: null })} className={cn("grid size-14 place-items-center rounded-md border text-xs", variant.mediaFileId == null ? "border-[var(--p-text)]" : "border-[var(--p-border)]")}>
                  None
                </button>
                {media.map((m) => (
                  <button key={m.id} type="button" aria-label="Use this image" onClick={() => onChange({ mediaFileId: m.id })} className={cn("size-14 overflow-hidden rounded-md border-2", variant.mediaFileId === m.id ? "border-[var(--p-text)]" : "border-transparent")}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={m.url} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Price">
              <MoneyInput value={variant.price} onChange={(v) => onChange({ price: v ?? 0 })} currency={currency} ariaLabel="Variant price" />
            </Field>
            <Field label="Compare-at price">
              <MoneyInput value={variant.compareAtPrice} onChange={(v) => onChange({ compareAtPrice: v })} currency={currency} allowEmpty placeholder="" ariaLabel="Variant compare-at price" />
            </Field>
            <Field label="Cost per item">
              <MoneyInput value={variant.unitCost} onChange={(v) => onChange({ unitCost: v })} currency={currency} allowEmpty placeholder="" ariaLabel="Variant cost" />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={variant.taxable} onCheckedChange={(c) => onChange({ taxable: c === true })} /> Charge tax on this variant
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="SKU">
              <Input value={variant.sku ?? ""} onChange={(e) => onChange({ sku: e.target.value || null })} aria-label="Variant SKU" />
            </Field>
            <Field label="Barcode">
              <Input value={variant.barcode ?? ""} onChange={(e) => onChange({ barcode: e.target.value || null })} aria-label="Variant barcode" />
            </Field>
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={variant.tracked} onCheckedChange={(c) => onChange({ tracked: c === true })} /> Track quantity
            </label>
            {variant.tracked && (
              <>
                {locations.map((loc) => (
                  <div key={loc.id} className="flex items-center justify-between gap-3 text-[13px]">
                    <span>{loc.name}</span>
                    <Input aria-label={`Available at ${loc.name}`} type="number" className="h-8 w-28 text-right" value={qty(loc.id)} onChange={(e) => setQty(loc.id, Math.trunc(Number(e.target.value) || 0))} />
                  </div>
                ))}
                <label className="flex items-center gap-2 text-[13px]">
                  <Checkbox checked={variant.inventoryPolicy === "CONTINUE"} onCheckedChange={(c) => onChange({ inventoryPolicy: c === true ? "CONTINUE" : "DENY" })} /> Continue selling when out of stock
                </label>
              </>
            )}
          </div>
          <div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={variant.requiresShipping} onCheckedChange={(c) => onChange({ requiresShipping: c === true })} /> This is a physical product
            </label>
            {variant.requiresShipping && <WeightInput variant={variant} onChange={onChange} />}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProductFormLink({ handle }: { handle: string }) {
  return <Link href={`/store/${handle}/products/new`}>Add product</Link>;
}
