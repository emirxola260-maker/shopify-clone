"use client";

import { usePathname, useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ListChecks, RotateCw } from "lucide-react";
import { toast } from "sonner";
import type { JobStatus } from "@/generated/prisma/client";
import type { JobType } from "@/server/jobs";
import { AdminPage, EmptyState } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { retryJobAction } from "./actions";
import { JOB_STATUS_TONES, JOB_TYPE_LABELS, JOB_TYPES, jobStatusLabel, type JobRowView } from "./job-labels";

type Filters = { status?: JobStatus; type?: JobType };

const CONTROL_CLASS = "h-8 rounded-lg border border-[var(--p-border-strong)] bg-white px-2 text-[13px]";

/**
 * The table half of Settings › Jobs. Two selects and, on a failed row, one button.
 *
 * Retry is offered on FAILED rows only. A PENDING job is already coming back on its own with a
 * backoff, and "retry" on it would reset that backoff — which is exactly how a job that fails
 * against a service that is down turns into a job that hammers a service that is down.
 */
export function JobsTable({
  handle,
  rows,
  counts,
  filters,
  canWrite,
  truncated,
}: {
  handle: string;
  rows: JobRowView[];
  counts: { pending: number; failed: number };
  filters: Filters;
  canWrite: boolean;
  truncated: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const uid = useId();
  const [pending, start] = useTransition();
  const [retrying, setRetrying] = useState<string | null>(null);

  const navigate = (changes: Partial<Record<keyof Filters, string | null>>) => {
    const merged: Record<string, string | null> = { status: filters.status ?? null, type: filters.type ?? null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v.toLowerCase());
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const retry = (row: JobRowView) => {
    setRetrying(row.id);
    start(async () => {
      const result = await retryJobAction(handle, row.id);
      setRetrying(null);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`${JOB_TYPE_LABELS[row.type]} is back in the queue`);
      router.refresh();
    });
  };

  const filtered = Boolean(filters.status || filters.type);

  return (
    <AdminPage
      title="Jobs"
      subtitle="Work this store runs in the background: emails, webhook deliveries, campaign batches and exports. Anything that gave up shows why."
    >
      <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
        <div role="group" aria-label="Filter jobs" className="flex flex-wrap items-end gap-2 border-b border-[var(--p-border)] p-3">
          <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-status`}>
            Status
            <select id={`${uid}-status`} className={CONTROL_CLASS} value={filters.status ?? ""} onChange={(e) => navigate({ status: e.target.value || null })}>
              <option value="">Not finished yet</option>
              <option value="PENDING">Queued</option>
              <option value="RUNNING">Running</option>
              <option value="FAILED">Failed</option>
              <option value="SUCCEEDED">Done</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </label>
          <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-type`}>
            Kind
            <select id={`${uid}-type`} className={CONTROL_CLASS} value={filters.type ?? ""} onChange={(e) => navigate({ type: e.target.value || null })}>
              <option value="">Anything</option>
              {JOB_TYPES.map((type) => (
                <option key={type} value={type}>
                  {JOB_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </label>
          {filtered && (
            <button type="button" className="h-8 px-1.5 text-xs text-[var(--p-link)] hover:underline" onClick={() => navigate({ status: null, type: null })}>
              Clear filters
            </button>
          )}
          <p className="ml-auto self-center text-xs text-[var(--p-text-subdued)]">
            {counts.pending} waiting · {counts.failed} failed
          </p>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            heading={filtered ? "No jobs match those filters" : "Nothing waiting"}
            image={
              <span className="grid size-10 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <ListChecks className="size-5 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
          >
            {filtered ? "Try changing the filters." : "Background work shows up here while it runs, and stays if it fails."}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]" aria-label="Background jobs">
              <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
                <tr>
                  <th className="whitespace-nowrap px-4 py-2 font-medium">Kind</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Status</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Tries</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">Queued</th>
                  {/* one column for two facts — a run still ahead and a run that is over — so the cell carries the verb and the header stays neutral */}
                  <th className="whitespace-nowrap px-2 py-2 font-medium">When</th>
                  <th className="px-2 py-2 font-medium">Last error</th>
                  {canWrite && <th className="px-2 py-2 pr-4 font-medium"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-[var(--p-border)] align-top">
                    <td className="whitespace-nowrap px-4 py-2 font-medium">{JOB_TYPE_LABELS[row.type]}</td>
                    <td className="whitespace-nowrap px-2 py-2">
                      <StatusBadge tone={JOB_STATUS_TONES[row.status]}>{jobStatusLabel(row.status, row.attempts)}</StatusBadge>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">
                      {row.attempts} of {row.maxAttempts}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]" title={row.createdAtLong}>
                      {row.age}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{row.when ?? "—"}</td>
                    <td className="max-w-md px-2 py-2 text-[var(--p-text-subdued)]">
                      {row.lastError ? <span className="line-clamp-2 break-words" title={row.lastError}>{row.lastError}</span> : "—"}
                    </td>
                    {canWrite && (
                      <td className="whitespace-nowrap px-2 py-2 pr-4 text-right">
                        {row.status === "FAILED" && (
                          <Button variant="outline" size="sm" disabled={pending} onClick={() => retry(row)}>
                            <RotateCw className={cn("size-3.5", retrying === row.id && "animate-spin")} />
                            Retry
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {truncated && (
          <p className="border-t border-[var(--p-border)] px-3 py-2 text-xs text-[var(--p-text-subdued)]">
            Showing the {rows.length} most recent. Filter by kind or status to narrow it down.
          </p>
        )}
      </div>
    </AdminPage>
  );
}
