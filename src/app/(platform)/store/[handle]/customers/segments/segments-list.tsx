"use client";

import Link from "next/link";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "../_lib/badges";
import { monoStyle } from "../_lib/mono";
import { useCustomerAction } from "../_lib/use-customer-action";
import { deleteSegmentAction } from "../actions";

export type SegmentRow = { id: string; name: string; query: string; count: number | null; share: number | null; error: string | null; updatedLabel: string };

/** Saved segments with how many customers each matches; delete needs customers:write (re-checked by the action). */
export function SegmentsList({ handle, rows, canWrite }: { handle: string; rows: SegmentRow[]; canWrite: boolean }) {
  const [deleting, setDeleting] = useState<SegmentRow | null>(null);
  const { pending, run } = useCustomerAction();
  return (
    <div className="p-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]" aria-label="Segments">
          <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
            <tr>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-2 py-2 font-medium">Query</th>
              <th className="whitespace-nowrap px-2 py-2 text-right font-medium">Customers</th>
              <th className="whitespace-nowrap px-2 py-2 text-right font-medium">% of customers</th>
              <th className="whitespace-nowrap px-2 py-2 font-medium">Last edited</th>
              {canWrite && <th className="w-12 px-2 py-2" aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-[var(--p-border)] hover:bg-[var(--p-surface-hover)]">
                <td className="max-w-60 px-4 py-2">
                  <Link href={`/store/${handle}/customers?segment=${encodeURIComponent(s.id)}`} className="block truncate font-semibold hover:underline">
                    {s.name}
                  </Link>
                </td>
                <td className="max-w-md px-2 py-2">
                  <code className="block truncate text-xs text-[var(--p-text-subdued)]" style={monoStyle} title={s.query}>
                    {s.query}
                  </code>
                  {s.error && (
                    <Badge tone="critical" className="mt-1">
                      Query error: {s.error}
                    </Badge>
                  )}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{s.count ?? "—"}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-[var(--p-text-subdued)]">{s.share != null ? `${s.share}%` : "—"}</td>
                <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{s.updatedLabel}</td>
                {canWrite && (
                  <td className="px-2 py-2 text-right">
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete segment ${s.name}`} disabled={pending} onClick={() => setDeleting(s)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {deleting && (
        <AlertDialog open onOpenChange={(o) => !o && !pending && setDeleting(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {deleting.name}?</AlertDialogTitle>
              <AlertDialogDescription>The saved segment is removed. Customers in it aren&apos;t changed.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  run(() => deleteSegmentAction(handle, deleting.id), { success: (res) => `Segment “${res.name}” deleted`, onSuccess: () => setDeleting(null) });
                }}
              >
                {pending ? "Deleting…" : "Delete segment"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
