"use client";

import { useRouter } from "next/navigation";
import { useCallback, useId, useState, useTransition } from "react";
import { ImageIcon, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProductPicker } from "../../../orders/drafts/product-picker";
import { createTransferAction, searchTransferItemsAction, transferAvailabilityAction, updateTransferAction } from "../actions";

export type TransferFormLine = {
  variantId: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  quantity: number;
  /** what the chosen origin holds right now — a draft-time hint, never a promise */
  available: number;
};

export type TransferFormState = {
  originLocationId: string;
  destinationLocationId: string;
  referenceName: string;
  expectedArrivalOn: string;
  note: string;
  lines: TransferFormLine[];
};

const lineLabel = (l: TransferFormLine) => (l.variantTitle ? `${l.title} - ${l.variantTitle}` : l.title);

/**
 * The new-transfer (and edit-draft) form.
 *
 * A quantity above what the origin holds is allowed here with an inline warning rather than a
 * refusal: the real gate is at ship time, and refusing at draft time would mean a merchant could
 * not write down a transfer for stock that is about to arrive. Nothing is reserved either, so the
 * numbers on this screen are a hint and the shipment re-reads them under a row lock.
 */
export function TransferForm({
  handle,
  currency,
  locations,
  transferId,
  initial,
}: {
  handle: string;
  currency: string;
  /** Active locations, plus — on a draft whose leg was deactivated after it was written — that one. */
  locations: { id: string; name: string; inactive?: boolean }[];
  transferId: string | null;
  initial: TransferFormState;
}) {
  const router = useRouter();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const [form, setForm] = useState(initial);
  const [picking, setPicking] = useState(false);
  const [saving, startSaving] = useTransition();
  const [reading, startReading] = useTransition();

  const set = <K extends keyof TransferFormState>(k: K, v: TransferFormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const originName = locations.find((l) => l.id === form.originLocationId)?.name ?? "this location";
  // A deactivated location is still listed while a draft points at it, so the select has an option
  // matching its value instead of rendering blank; saving it is what refuses, naming the location.
  const optionLabel = (l: { name: string; inactive?: boolean }) => (l.inactive ? `${l.name} (inactive)` : l.name);

  // The picker's effect depends on the identity of `search`, so this closure over the origin has to
  // be memoized: an inline arrow would refetch the whole catalog on every keystroke's re-render.
  const search = useCallback((h: string, q: string) => searchTransferItemsAction(h, form.originLocationId, q), [form.originLocationId]);

  /** Changing the origin changes what "available" means, so the lines already chosen are re-read. */
  const changeOrigin = (originLocationId: string) => {
    setForm((f) => ({
      ...f,
      originLocationId,
      // a destination that just became the origin would fail the "two different locations" rule
      destinationLocationId: f.destinationLocationId === originLocationId ? "" : f.destinationLocationId,
    }));
    if (!form.lines.length) return;
    startReading(async () => {
      const levels = await transferAvailabilityAction(
        handle,
        originLocationId,
        form.lines.map((l) => l.variantId),
      );
      setForm((f) => ({ ...f, lines: f.lines.map((l) => ({ ...l, available: levels[l.variantId] ?? 0 })) }));
    });
  };

  const save = () =>
    startSaving(async () => {
      const payload = {
        originLocationId: form.originLocationId,
        destinationLocationId: form.destinationLocationId,
        referenceName: form.referenceName.trim() || null,
        note: form.note.trim() || null,
        expectedArrivalOn: form.expectedArrivalOn || null,
        lines: form.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      };
      if (transferId) {
        const res = await updateTransferAction(handle, transferId, payload);
        if (!res.ok) return void toast.error(res.error);
        toast.success("Transfer updated");
        router.push(`/store/${handle}/products/transfers/${transferId}`);
        return;
      }
      const res = await createTransferAction(handle, payload);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Transfer created");
      router.push(`/store/${handle}/products/transfers/${res.data.id}`);
    });

  const short = form.lines.filter((l) => l.quantity > l.available);

  return (
    <AdminPage
      title={transferId ? "Edit transfer" : "Add transfer"}
      backHref={transferId ? `/store/${handle}/products/transfers/${transferId}` : `/store/${handle}/products/transfers`}
      actions={
        <Button disabled={saving || reading} onClick={save}>
          {saving ? "Saving…" : "Save"}
        </Button>
      }
    >
      <div className="space-y-4">
        <Card title="Route">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Origin" htmlFor={id("origin")} help="Stock leaves this location when the transfer ships.">
              <select
                id={id("origin")}
                className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                value={form.originLocationId}
                onChange={(e) => changeOrigin(e.target.value)}
              >
                <option value="">Choose a location</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {optionLabel(l)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Destination" htmlFor={id("destination")} help="Units count as incoming here until they are received.">
              <select
                id={id("destination")}
                className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                value={form.destinationLocationId}
                onChange={(e) => set("destinationLocationId", e.target.value)}
              >
                <option value="">Choose a location</option>
                {locations
                  .filter((l) => l.id !== form.originLocationId)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {optionLabel(l)}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Reference" htmlFor={id("reference")} help="Your own reference — a purchase order, a pallet id.">
              <Input id={id("reference")} maxLength={100} value={form.referenceName} onChange={(e) => set("referenceName", e.target.value)} />
            </Field>
            <Field label="Expected arrival" htmlFor={id("arrival")}>
              <Input id={id("arrival")} type="date" value={form.expectedArrivalOn} onChange={(e) => set("expectedArrivalOn", e.target.value)} />
            </Field>
          </div>
        </Card>

        <Card
          title="Products"
          actions={
            <Button type="button" variant="outline" size="sm" disabled={!form.originLocationId} onClick={() => setPicking(true)}>
              <Plus className="size-4" aria-hidden /> Add products
            </Button>
          }
          padded={false}
        >
          {!form.originLocationId ? (
            <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">Choose an origin first — a transfer sends what that one location holds.</p>
          ) : form.lines.length === 0 ? (
            <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">No products yet. Only tracked products can be transferred.</p>
          ) : (
            <table className="w-full text-[13px]">
              <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                <tr className="border-y border-[var(--p-border)]">
                  <th className="px-4 py-2 font-medium">Product</th>
                  <th className="px-2 py-2 text-right font-medium">Available at {originName}</th>
                  <th className="px-2 py-2 text-right font-medium">Quantity</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {form.lines.map((l, i) => (
                  <tr key={l.variantId} className="border-b border-[var(--p-border)] last:border-b-0">
                    <td className="px-4 py-2">
                      <span className="flex items-center gap-3">
                        <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {l.imageUrl ? <img src={l.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />}
                        </span>
                        <span className="min-w-0">
                          <span className="block font-medium">{l.title}</span>
                          <span className="block text-xs text-[var(--p-text-subdued)]">{[l.variantTitle, l.sku && `SKU: ${l.sku}`].filter(Boolean).join(" · ") || " "}</span>
                        </span>
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums text-[var(--p-text-subdued)]">{l.available}</td>
                    <td className="px-2 py-2 text-right">
                      <Input
                        aria-label={`Quantity to transfer for ${lineLabel(l)}`}
                        type="number"
                        min={1}
                        className="ml-auto h-8 w-24 text-right"
                        value={l.quantity}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, quantity: Math.max(1, Math.trunc(Number(e.target.value) || 0)) } : x)) }))
                        }
                      />
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${lineLabel(l)}`}
                        onClick={() => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {short.length > 0 && (
            <p role="status" className="flex items-start gap-2 border-t border-[var(--p-border)] px-4 py-3 text-[13px] text-[var(--p-text-subdued)]">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--p-warning)]" aria-hidden />
              <span>
                {originName} doesn&rsquo;t hold enough of {short.map(lineLabel).join(", ")} yet. You can still save this transfer — shipping it is what checks the stock.
              </span>
            </p>
          )}
        </Card>

        <Card title="Note">
          <Textarea aria-label="Transfer note" rows={3} maxLength={1000} value={form.note} onChange={(e) => set("note", e.target.value)} />
          <p className="mt-1.5 text-xs text-[var(--p-text-subdued)]">Only staff can see this note.</p>
        </Card>
      </div>

      {picking && (
        <ProductPicker
          handle={handle}
          currency={currency}
          initialQuery=""
          availableLabel={`Available at ${originName}`}
          search={search}
          onClose={() => setPicking(false)}
          onAdd={(picked) => {
            setPicking(false);
            setForm((f) => {
              const lines = [...f.lines];
              for (const p of picked) {
                const existing = lines.findIndex((l) => l.variantId === p.variant.id);
                if (existing >= 0) {
                  lines[existing] = { ...lines[existing], quantity: lines[existing].quantity + p.quantity };
                  continue;
                }
                lines.push({
                  variantId: p.variant.id,
                  title: p.product.title,
                  variantTitle: p.variant.title,
                  sku: p.variant.sku,
                  imageUrl: p.variant.imageUrl ?? p.product.imageUrl,
                  quantity: p.quantity,
                  available: p.variant.available ?? 0,
                });
              }
              return { ...f, lines };
            });
          }}
        />
      )}
    </AdminPage>
  );
}
