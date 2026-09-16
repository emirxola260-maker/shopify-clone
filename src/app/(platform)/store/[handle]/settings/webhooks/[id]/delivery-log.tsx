"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { DELIVERY_TONES, deliveryLabel, type DeliveryRow } from "../delivery-status";
import { retryDeliveryAction } from "../actions";

export type DeliveryDetailRow = DeliveryRow & { payload: string; responseBody: string | null };

const FILTERS = [
  { id: "all", label: "All" },
  { id: "SUCCEEDED", label: "Succeeded" },
  { id: "PENDING", label: "Retrying" },
  { id: "FAILED", label: "Failed" },
] as const;

/**
 * One endpoint's log. Retry is offered on anything that hasn't succeeded, not only on exhausted
 * rows: after a 500 the delivery sits PENDING inside the queue's backoff, and waiting out a timer
 * is not something to ask a merchant to do while they are fixing their server.
 */
export function DeliveryLog({ handle, deliveries, canWrite }: { handle: string; deliveries: DeliveryDetailRow[]; canWrite: boolean }) {
  const router = useRouter();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const rows = filter === "all" ? deliveries : deliveries.filter((d) => d.status === filter);

  const retry = (id: string) =>
    start(async () => {
      const res = await retryDeliveryAction(handle, id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Sending again now");
      router.refresh();
    });

  return (
    <Card
      title="Deliveries"
      actions={
        <div className="flex gap-1" role="group" aria-label="Filter deliveries">
          {FILTERS.map((f) => (
            <Button key={f.id} variant={filter === f.id ? "secondary" : "ghost"} size="sm" onClick={() => setFilter(f.id)}>
              {f.label}
            </Button>
          ))}
        </div>
      }
      padded={false}
    >
      {rows.length === 0 ? (
        <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">No deliveries{filter === "all" ? " yet" : " with that status"}.</p>
      ) : (
        <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
          {rows.map((d) => (
            <li key={d.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={DELIVERY_TONES[d.status]}>{deliveryLabel(d.status, d.attempts)}</StatusBadge>
                <span className="text-[13px]">
                  {d.wire}
                  {d.test && <span className="ml-1 text-[var(--p-text-subdued)]">(test)</span>}
                </span>
                <span className="text-xs text-[var(--p-text-subdued)]" title={d.createdAtLong}>
                  {d.createdAtShort} · attempt{d.attempts === 1 ? "" : "s"} {d.attempts} · HTTP {d.lastResponseStatus ?? "—"}
                </span>
                <span className="ml-auto flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setOpen(open === d.id ? null : d.id)} aria-expanded={open === d.id}>
                    {open === d.id ? "Hide" : "Details"}
                  </Button>
                  {canWrite && d.status !== "SUCCEEDED" && (
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => retry(d.id)}>
                      Retry
                    </Button>
                  )}
                </span>
              </div>
              {d.lastError && <p className="mt-1 text-xs text-[var(--p-critical)]">{d.lastError}</p>}
              {d.status === "PENDING" && d.nextAttemptAtShort && <p className="mt-1 text-xs text-[var(--p-text-subdued)]">Next try {d.nextAttemptAtShort}.</p>}
              {open === d.id && (
                <div className="mt-2 space-y-2">
                  <div>
                    <p className="text-xs font-medium">What was sent</p>
                    <pre className="mt-1 max-h-72 overflow-auto rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap">{d.payload}</pre>
                  </div>
                  <div>
                    <p className="text-xs font-medium">What came back</p>
                    <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap">
                      {d.responseBody || "(no body)"}
                    </pre>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
