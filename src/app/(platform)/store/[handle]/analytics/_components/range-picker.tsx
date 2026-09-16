"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COMPARE_LABELS, COMPARE_MODES, PRESET_LABELS, RANGE_PRESETS, type CompareMode, type RangeKind } from "@/lib/analytics/dates";

/**
 * The date range and comparison of every analytics screen, kept in the URL so a range can be
 * shared, bookmarked and reloaded.
 */
export function RangePicker({ kind, since, until, compare, problem }: { kind: RangeKind; since: string; until: string; compare: CompareMode; problem: string | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [custom, setCustom] = useState({ since, until });

  const go = (next: Record<string, string | null>) => {
    const query = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value === null) query.delete(key);
      else query.set(key, value);
    }
    query.delete("page");
    start(() => router.push(`?${query.toString()}`));
  };

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-[13px]">
        <span className="mb-1 block text-xs text-[var(--p-text-subdued)]">Date range</span>
        <select
          className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px]"
          value={kind}
          disabled={pending}
          aria-label="Date range"
          onChange={(e) => (e.target.value === "custom" ? go({ range: "custom", since: custom.since, until: custom.until }) : go({ range: e.target.value, since: null, until: null }))}
        >
          {RANGE_PRESETS.map((p) => (
            <option key={p} value={p}>
              {PRESET_LABELS[p]}
            </option>
          ))}
          <option value="custom">Custom</option>
        </select>
      </label>

      {kind === "custom" && (
        <>
          <label className="text-[13px]">
            <span className="mb-1 block text-xs text-[var(--p-text-subdued)]">From</span>
            <Input type="date" className="w-[150px]" value={custom.since} aria-label="From" onChange={(e) => setCustom((c) => ({ ...c, since: e.target.value }))} />
          </label>
          <label className="text-[13px]">
            <span className="mb-1 block text-xs text-[var(--p-text-subdued)]">To</span>
            <Input type="date" className="w-[150px]" value={custom.until} aria-label="To" onChange={(e) => setCustom((c) => ({ ...c, until: e.target.value }))} />
          </label>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => go({ range: "custom", since: custom.since, until: custom.until })}>
            <CalendarDays className="size-4" aria-hidden /> Apply
          </Button>
        </>
      )}

      <label className="text-[13px]">
        <span className="mb-1 block text-xs text-[var(--p-text-subdued)]">Compare to</span>
        <select className="h-8 rounded-lg border border-input bg-transparent px-2 text-[13px]" value={compare} disabled={pending} aria-label="Compare to" onChange={(e) => go({ compare: e.target.value })}>
          {COMPARE_MODES.map((m) => (
            <option key={m} value={m}>
              {COMPARE_LABELS[m]}
            </option>
          ))}
        </select>
      </label>

      {problem && <p className="w-full text-xs text-[var(--p-critical)]">{problem}</p>}
    </div>
  );
}
