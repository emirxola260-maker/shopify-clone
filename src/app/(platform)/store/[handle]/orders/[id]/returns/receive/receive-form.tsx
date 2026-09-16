"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ImageIcon } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import type { ReturnDisposition } from "@/lib/commerce/returns";
import { useOrderAction } from "../../../_lib/use-order-action";
import { receiveReturnItemsAction } from "../actions";
import type { ReceiveLineView } from "../types";

const SELECT = "h-8 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

const DISPOSITIONS: { value: ReturnDisposition; label: string }[] = [
  { value: "RESTOCK", label: "Restock" },
  { value: "DAMAGED", label: "Damaged" },
  { value: "NONE", label: "Don't restock" },
];

function toQuantity(raw: string, max: number) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
}

/**
 * "Receive items": the units that arrived and where they go. This is the one place a return moves
 * stock — restocked units are back on the shelf at once, which is why the refund that settles the
 * return can never restock them again.
 */
export function ReceiveForm({
  handle,
  orderId,
  returnId,
  returnName,
  lines,
  locations,
}: {
  handle: string;
  orderId: string;
  returnId: string;
  returnName: string;
  lines: ReceiveLineView[];
  locations: { id: string; name: string }[];
}) {
  const router = useRouter();
  const { pending, run } = useOrderAction();
  const [quantities, setQuantities] = useState<Record<string, number>>(() => Object.fromEntries(lines.map((l) => [l.id, l.outstanding])));
  const [dispositions, setDispositions] = useState<Record<string, ReturnDisposition>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, (l.tracked ? "RESTOCK" : "NONE") as ReturnDisposition])),
  );
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);

  const units = lines.reduce((s, l) => s + (quantities[l.id] ?? 0), 0);
  const restocking = lines.some((l) => (quantities[l.id] ?? 0) > 0 && l.tracked && dispositions[l.id] !== "NONE");

  const submit = () => {
    if (units === 0) return setError("Enter how many items arrived");
    const input = {
      locationId: locationId || null,
      lines: lines.filter((l) => (quantities[l.id] ?? 0) > 0).map((l) => ({ returnLineItemId: l.id, quantity: quantities[l.id], disposition: l.tracked ? dispositions[l.id] : ("NONE" as ReturnDisposition) })),
    };
    run(() => receiveReturnItemsAction(handle, returnId, input), {
      success: (data) => `Received ${data.received} item${data.received === 1 ? "" : "s"}${data.restocked > 0 ? `, ${data.restocked} back in stock` : ""}${data.closed ? ` · ${returnName} closed` : ""}`,
      onError: (res) => setError(res.error),
      onSuccess: () => router.push(`/store/${handle}/orders/${orderId}#return-${returnId}`),
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-4">
        {error && (
          <div role="alert" className="rounded-xl border border-[#fcb9b0] bg-[var(--p-critical-bg)] px-4 py-3 text-[13px] text-[#8e1f0b]">
            {error}
          </div>
        )}

        <Card title="Items coming back">
          <ul>
            {lines.map((line) => {
              const quantity = quantities[line.id] ?? 0;
              return (
                <li key={line.id} aria-label={line.name} className="flex gap-3 border-t border-[var(--p-border)] py-3 first:border-t-0 first:pt-1 last:pb-0">
                  <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium">{line.title}</p>
                        {line.variantTitle && <p className="text-xs text-[var(--p-text-subdued)]">{line.variantTitle}</p>}
                        {line.reasonLabel && <p className="text-xs text-[var(--p-text-subdued)]">{line.reasonLabel}</p>}
                        {line.receivedQuantity > 0 && (
                          <p className="text-xs text-[var(--p-text-subdued)]">
                            {line.receivedQuantity} of {line.quantity} already received
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-[13px]">
                        <span className="flex h-8 items-center rounded-lg border border-[var(--p-border-strong)] bg-[var(--p-surface)] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={line.outstanding}
                            step={1}
                            aria-label={`Quantity received for ${line.name}`}
                            value={String(quantity)}
                            disabled={pending || line.outstanding === 0}
                            onChange={(e) => {
                              setError(null);
                              setQuantities((q) => ({ ...q, [line.id]: toQuantity(e.target.value, line.outstanding) }));
                            }}
                            onFocus={(e) => e.target.select()}
                            className="h-full w-12 bg-transparent pl-2.5 text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                          />
                          <span className="pr-2.5 pl-1 whitespace-nowrap text-[var(--p-text-subdued)]">/ {line.outstanding}</span>
                        </span>
                        {line.tracked ? (
                          <select
                            aria-label={`What happens to ${line.name}`}
                            className={SELECT}
                            value={dispositions[line.id]}
                            disabled={pending || quantity === 0}
                            onChange={(e) => setDispositions((d) => ({ ...d, [line.id]: e.target.value as ReturnDisposition }))}
                          >
                            {DISPOSITIONS.map((d) => (
                              <option key={d.value} value={d.value}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs text-[var(--p-text-subdued)]">Stock isn&apos;t tracked</span>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card title="Receipt">
          <Field label="Location" htmlFor="receive-location" help={restocking ? "Where the items arrived, and where restocked units go back into stock." : "Nothing is going back into stock."}>
            <select
              id="receive-location"
              className={`${SELECT} h-9 w-full`}
              value={locationId}
              disabled={pending || !restocking || locations.length <= 1}
              onChange={(e) => setLocationId(e.target.value)}
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
          <p className="mt-3 text-[13px] text-[var(--p-text-subdued)]">
            {units === 0 ? "Nothing to receive yet." : `${units} item${units === 1 ? "" : "s"} arriving on ${returnName}.`}
          </p>
          <p className="mt-1 text-xs text-[var(--p-text-subdued)]">Receiving everything closes the return. Money goes back separately, from the Refund screen.</p>
          <Button type="button" size="lg" className="mt-3 w-full" disabled={pending || units === 0} onClick={submit}>
            {pending ? "Receiving…" : "Receive items"}
          </Button>
        </Card>
      </div>
    </div>
  );
}
