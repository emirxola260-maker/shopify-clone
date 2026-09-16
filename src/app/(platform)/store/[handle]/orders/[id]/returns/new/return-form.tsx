"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ImageIcon } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/money";
import { RETURN_REASONS, RETURN_REASON_LABELS, type ReturnReason } from "@/lib/commerce/returns";
import { cn } from "@/lib/utils";
import { useOrderAction } from "../../../_lib/use-order-action";
import { createReturnAction } from "../actions";
import type { ReturnableLineView } from "../types";

type LineDraft = { quantity: number; reason: ReturnReason; reasonNote: string };

const SELECT = "h-8 rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/** "3", "", "-1", "2.5" → a whole number of units, never above the line's cap. */
function toQuantity(raw: string, max: number) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
}

/**
 * "Return items": which units are coming back, why, and whether the merchant is recording a
 * customer's request (REQUESTED, to approve or decline) or a return they already agree to (OPEN).
 * Stock does not move here — it moves when the items arrive, on the Receive items screen.
 */
export function ReturnForm({
  handle,
  orderId,
  orderName,
  currency,
  lines,
}: {
  handle: string;
  orderId: string;
  orderName: string;
  currency: string;
  lines: ReturnableLineView[];
}) {
  const router = useRouter();
  const { pending, run } = useOrderAction();
  const [draft, setDraft] = useState<Record<string, LineDraft>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, { quantity: 0, reason: "UNKNOWN" as ReturnReason, reasonNote: "" }])),
  );
  const [note, setNote] = useState("");
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (id: string, patch: Partial<LineDraft>) => {
    setError(null);
    setDraft((d) => ({ ...d, [id]: { ...d[id], ...patch } }));
  };
  const units = lines.reduce((s, l) => s + (draft[l.id]?.quantity ?? 0), 0);
  const money = (amount: number) => formatMoney(amount, currency);

  const submit = () => {
    if (units === 0) return setError("Choose at least one item to return");
    const input = {
      lines: lines
        .filter((l) => (draft[l.id]?.quantity ?? 0) > 0)
        .map((l) => ({ lineItemId: l.id, quantity: draft[l.id].quantity, reason: draft[l.id].reason, reasonNote: draft[l.id].reasonNote.trim() || null })),
      note: note.trim() || null,
      requested,
    };
    run(() => createReturnAction(handle, orderId, input), {
      success: (data) => (requested ? `Return request ${data.name} recorded` : `Return ${data.name} created`),
      onError: (res) => setError(res.error),
      onSuccess: (data) => router.push(`/store/${handle}/orders/${orderId}#return-${data.id}`),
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

        <Card title="Items to return">
          <ul>
            {lines.map((line) => {
              const d = draft[line.id];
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
                        {line.sku && <p className="text-xs text-[var(--p-text-subdued)]">SKU: {line.sku}</p>}
                        {!line.tracked && <p className="text-xs text-[var(--p-text-subdued)]">Stock isn&apos;t tracked for this item</p>}
                      </div>
                      <div className="flex items-center gap-3 text-[13px]">
                        <span className="whitespace-nowrap tabular-nums">{money(line.unitPrice)} ×</span>
                        <span className="flex h-8 items-center rounded-lg border border-[var(--p-border-strong)] bg-[var(--p-surface)] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={line.returnable}
                            step={1}
                            aria-label={`Quantity to return for ${line.name}`}
                            value={String(d?.quantity ?? 0)}
                            onChange={(e) => set(line.id, { quantity: toQuantity(e.target.value, line.returnable) })}
                            onFocus={(e) => e.target.select()}
                            className="h-full w-12 bg-transparent pl-2.5 text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                          />
                          <span className="pr-2.5 pl-1 whitespace-nowrap text-[var(--p-text-subdued)]">/ {line.returnable}</span>
                        </span>
                      </div>
                    </div>
                    <div className={cn("flex flex-wrap items-center gap-2", (d?.quantity ?? 0) === 0 && "opacity-50")}>
                      <select
                        aria-label={`Return reason for ${line.name}`}
                        className={SELECT}
                        value={d?.reason ?? "UNKNOWN"}
                        disabled={(d?.quantity ?? 0) === 0 || pending}
                        onChange={(e) => set(line.id, { reason: e.target.value as ReturnReason })}
                      >
                        {RETURN_REASONS.map((r) => (
                          <option key={r} value={r}>
                            {RETURN_REASON_LABELS[r]}
                          </option>
                        ))}
                      </select>
                      <Input
                        aria-label={`Return note for ${line.name}`}
                        placeholder="Note (optional)"
                        maxLength={500}
                        className="h-8 max-w-xs text-[13px]"
                        value={d?.reasonNote ?? ""}
                        disabled={(d?.quantity ?? 0) === 0 || pending}
                        onChange={(e) => set(line.id, { reasonNote: e.target.value })}
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Note">
          <Field help="Only you and other staff can see this note.">
            <Textarea aria-label="Return note" rows={2} maxLength={1000} value={note} disabled={pending} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </Card>
      </div>

      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card title="Summary">
          <p className="text-[13px] text-[var(--p-text-subdued)]">
            {units === 0 ? "No items selected yet." : `${units} item${units === 1 ? "" : "s"} coming back on ${orderName}.`}
          </p>
          <div className="mt-3 space-y-2 border-t border-[var(--p-border)] pt-3 text-[13px]">
            <label className="flex items-start gap-2">
              <input type="radio" name="return-kind" className="mt-1" checked={!requested} disabled={pending} onChange={() => setRequested(false)} />
              <span>
                <span className="font-medium">Create return</span>
                <span className="block text-xs text-[var(--p-text-subdued)]">You expect these items back. Receive them when they arrive.</span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="return-kind" className="mt-1" checked={requested} disabled={pending} onChange={() => setRequested(true)} />
              <span>
                <span className="font-medium">Record a return request</span>
                <span className="block text-xs text-[var(--p-text-subdued)]">The customer has asked. Approve or decline it on the order.</span>
              </span>
            </label>
          </div>
          <p className="mt-3 text-xs text-[var(--p-text-subdued)]">Money goes back from the order&apos;s Refund screen; stock comes back when you receive the items.</p>
          <Button type="button" size="lg" className="mt-3 w-full" disabled={pending || units === 0} onClick={submit}>
            {pending ? "Saving…" : requested ? "Record request" : "Create return"}
          </Button>
        </Card>
      </div>
    </div>
  );
}
