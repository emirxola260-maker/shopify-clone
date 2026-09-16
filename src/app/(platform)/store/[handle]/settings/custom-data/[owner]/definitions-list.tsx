"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pin, PinOff } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { deleteDefinitionAction, setDefinitionPinnedAction } from "../actions";

export type DefinitionRow = {
  id: string;
  name: string;
  namespace: string;
  key: string;
  type: string;
  pinned: boolean;
  storefrontAccess: boolean;
  valueCount: number;
};

/** The definitions of one owner type: pin them to the top of an editor, or delete them with their values. */
export function DefinitionsList({ handle, ownerSlug, definitions, canWrite }: { handle: string; ownerSlug: string; definitions: DefinitionRow[]; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [deleting, setDeleting] = useState<DefinitionRow | null>(null);
  const base = `/store/${handle}/settings/custom-data/${ownerSlug}`;

  const togglePin = (row: DefinitionRow) =>
    start(async () => {
      const res = await setDefinitionPinnedAction(handle, row.id, !row.pinned);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.pinned ? `${row.name} pinned` : `${row.name} unpinned`);
      router.refresh();
    });

  const remove = () =>
    start(async () => {
      if (!deleting) return;
      const res = await deleteDefinitionAction(handle, deleting.id);
      if (!res.ok) return void toast.error(res.error);
      setDeleting(null);
      toast.success(res.data.deletedValues > 0 ? `${res.data.name} and ${res.data.deletedValues} value${res.data.deletedValues === 1 ? "" : "s"} deleted` : `${res.data.name} deleted`);
      router.refresh();
    });

  return (
    <>
      <Card padded={false}>
        <ul className="divide-y divide-[var(--p-border)]" aria-label="Definitions">
          {definitions.map((d) => (
            <li key={d.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <Link href={`${base}/${d.id}`} className="block text-[13px] font-medium hover:underline">
                  {d.name}
                </Link>
                <span className="block font-mono text-xs text-[var(--p-text-subdued)]">
                  {d.namespace}.{d.key}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <StatusBadge>{d.type}</StatusBadge>
                  {d.pinned && <StatusBadge tone="info">Pinned</StatusBadge>}
                  {!d.storefrontAccess && <StatusBadge>Admin only</StatusBadge>}
                  <span className="text-xs text-[var(--p-text-subdued)]">{d.valueCount === 0 ? "No values yet" : `${d.valueCount} value${d.valueCount === 1 ? "" : "s"}`}</span>
                </span>
              </span>
              {canWrite && (
                <span className="flex shrink-0 items-center gap-1">
                  <Button type="button" variant="ghost" size="icon-sm" disabled={pending} aria-label={d.pinned ? `Unpin ${d.name}` : `Pin ${d.name}`} title={d.pinned ? "Unpin" : "Pin to the top of the editor"} onClick={() => togglePin(d)}>
                    {d.pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setDeleting(d)}>
                    Delete
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <AlertDialog open={Boolean(deleting)} onOpenChange={(o) => !o && !pending && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.valueCount
                ? `The ${deleting.valueCount} value${deleting.valueCount === 1 ? "" : "s"} saved with this definition ${deleting.valueCount === 1 ? "is" : "are"} deleted too. This can't be undone.`
                : "This definition isn't used by anything yet."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {pending ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
