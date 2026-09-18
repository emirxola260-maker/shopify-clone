"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { ChevronLeft, ChevronRight, History } from "lucide-react";
import type { EventSubjectType } from "@/generated/prisma/client";
import { Button } from "@/components/ui/button";
import { ACTIVITY_SUBJECTS, APP_FILTER_PREFIX } from "@/server/modules/staff/activity-subjects";
import { cn } from "@/lib/utils";

export type ActivityEntry = {
  id: string;
  message: string;
  type: string;
  /** Admin page of the subject, when the viewer may open it. */
  href: string | null;
  /** Pre-formatted on the server in the store's time zone. */
  when: string;
  whenTitle: string;
  /**
   * Who made the change: a staff member, an app, or nobody at all. Flattened from the server's
   * discriminated actor because this file is a client component and can't import a "server-only"
   * module. `kind` is what the row is tagged by — an app's title is a name like any other, and
   * without the tag "Warehouse sync" reads as a colleague.
   */
  actor: { kind: "user" | "app"; name: string } | null;
};

type Filters = { type: EventSubjectType | null; user: string | null; from: string | null; to: string | null };

const CONTROL_CLASS = "h-8 rounded-lg border border-[var(--p-border-strong)] bg-white px-2 text-[13px]";

export function ActivityLog({
  entries,
  total,
  page,
  pageSize,
  filters,
  people,
  apps,
}: {
  entries: ActivityEntry[];
  total: number;
  page: number;
  pageSize: number;
  filters: Filters;
  people: { id: string; name: string }[];
  apps: string[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const uid = useId();
  const [pending, start] = useTransition();

  const navigate = (changes: Partial<Record<keyof Filters | "page", string | null>>) => {
    const merged: Record<string, string | null> = { type: filters.type?.toLowerCase() ?? null, user: filters.user, from: filters.from, to: filters.to, page: null, ...changes };
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);
    start(() => router.push(`${pathname}${sp.size ? `?${sp}` : ""}`));
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = entries.length ? (page - 1) * pageSize + 1 : 0;
  const to = entries.length ? from + entries.length - 1 : 0;
  const filtered = Boolean(filters.type || filters.user || filters.from || filters.to);

  return (
    <div className={cn("p-card overflow-hidden transition-opacity", pending && "opacity-70")} aria-busy={pending}>
      <div role="group" aria-label="Filter activity" className="flex flex-wrap items-end gap-2 border-b border-[var(--p-border)] p-3">
        <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-type`}>
          Type
          <select id={`${uid}-type`} className={CONTROL_CLASS} value={filters.type ?? ""} onChange={(e) => navigate({ type: e.target.value ? e.target.value.toLowerCase() : null })}>
            <option value="">All activity</option>
            {ACTIVITY_SUBJECTS.map((s) => (
              <option key={s.type} value={s.type}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-user`}>
          Made by
          <select id={`${uid}-user`} className={CONTROL_CLASS} value={filters.user ?? ""} onChange={(e) => navigate({ user: e.target.value || null })}>
            <option value="">Anyone</option>
            <option value="system">Customers and apps</option>
            {people.length > 0 && (
              <optgroup label="Staff">
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
            {apps.length > 0 && (
              <optgroup label="Apps">
                {apps.map((title) => (
                  <option key={title} value={`${APP_FILTER_PREFIX}${title}`}>
                    {title}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-from`}>
          From
          <input id={`${uid}-from`} type="date" className={CONTROL_CLASS} value={filters.from ?? ""} max={filters.to ?? undefined} onChange={(e) => navigate({ from: e.target.value || null })} />
        </label>
        <label className="grid gap-1 text-xs text-[var(--p-text-subdued)]" htmlFor={`${uid}-to`}>
          To
          <input id={`${uid}-to`} type="date" className={CONTROL_CLASS} value={filters.to ?? ""} min={filters.from ?? undefined} onChange={(e) => navigate({ to: e.target.value || null })} />
        </label>
        {filtered && (
          <button type="button" className="h-8 px-1.5 text-xs text-[var(--p-link)] hover:underline" onClick={() => navigate({ type: null, user: null, from: null, to: null })}>
            Clear filters
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
          <span className="grid size-10 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
            <History className="size-5 text-[var(--p-text-subdued)]" aria-hidden />
          </span>
          <p className="text-[13px] font-medium">No activity found</p>
          <p className="max-w-sm text-xs text-[var(--p-text-subdued)]">{filtered ? "Try changing the filters." : "Changes to your store will show up here."}</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" aria-label="Store activity">
            <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="whitespace-nowrap px-4 py-2 font-medium">Date</th>
                <th className="px-2 py-2 font-medium">Activity</th>
                <th className="whitespace-nowrap px-2 py-2 font-medium">Type</th>
                <th className="whitespace-nowrap px-2 py-2 pr-4 font-medium">Made by</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-t border-[var(--p-border)] align-top">
                  <td className="whitespace-nowrap px-4 py-2 text-[var(--p-text-subdued)]" title={e.whenTitle}>
                    {e.when}
                  </td>
                  <td className="px-2 py-2">
                    {e.href ? (
                      <Link href={e.href} className="hover:underline">
                        {e.message}
                      </Link>
                    ) : (
                      e.message
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{e.type}</td>
                  <td className="whitespace-nowrap px-2 py-2 pr-4">
                    {e.actor ? (
                      <span className="inline-flex items-center gap-1.5">
                        {e.actor.name}
                        {e.actor.kind === "app" && (
                          <span className="rounded border border-[var(--p-border)] px-1 text-[10px] font-medium uppercase tracking-wide text-[var(--p-text-subdued)]">App</span>
                        )}
                      </span>
                    ) : (
                      // nobody: a checkout, a scheduled job, an incoming webhook
                      <span className="text-[var(--p-text-subdued)]" title="No staff member or app — a customer, a scheduled job or an incoming webhook">
                        —
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-[var(--p-border)] px-3 py-2">
        <span className="text-xs text-[var(--p-text-subdued)]">
          {entries.length ? `${from}–${to} of ${total}` : `0 of ${total}`} event{total === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1 || pending} onClick={() => navigate({ page: page - 1 > 1 ? String(page - 1) : null })}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next page" disabled={page >= pages || pending} onClick={() => navigate({ page: String(page + 1) })}>
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
