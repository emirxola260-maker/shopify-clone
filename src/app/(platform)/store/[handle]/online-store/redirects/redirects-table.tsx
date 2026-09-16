"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card, EmptyState } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { deleteRedirectsAction, saveRedirectAction } from "./actions";

export type RedirectRow = { id: string; path: string; target: string };

/** The redirect list with its add/edit dialog and a bulk delete for the selected rows. */
export function RedirectsTable({ handle, rows, canWrite, filtered }: { handle: string; rows: RedirectRow[]; canWrite: boolean; filtered: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<RedirectRow | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, start] = useTransition();
  const allChecked = rows.length > 0 && selected.length === rows.length;

  const save = () => {
    if (!editing) return;
    start(async () => {
      const res = await saveRedirectAction(handle, editing.id || null, { path: editing.path, target: editing.target });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      toast.success(editing.id ? "Redirect saved" : `${res.data.path} now redirects`);
      setEditing(null);
      setErrors({});
      router.refresh();
    });
  };

  const remove = () =>
    start(async () => {
      const res = await deleteRedirectsAction(handle, selected);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${res.data.count} redirect${res.data.count === 1 ? "" : "s"} deleted`);
      setSelected([]);
      setConfirmDelete(false);
      router.refresh();
    });

  return (
    <>
      {rows.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            heading={filtered ? "No redirects match your search" : "No redirects yet"}
            action={canWrite && !filtered ? <Button onClick={() => setEditing({ id: "", path: "", target: "" })}>Create redirect</Button> : undefined}
          >
            When you rename or remove something, point its old address here so old links and search results still land somewhere useful.
          </EmptyState>
        </Card>
      ) : (
        <Card padded={false}>
          {selected.length > 0 && canWrite && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-4 py-2 text-[13px]">
              <span>{selected.length} selected</span>
              <Button variant="outline" size="sm" className="text-[var(--p-critical)]" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            </div>
          )}
          <table className="w-full text-[13px]" aria-label="URL redirects">
            <thead className="text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                {canWrite && (
                  <th className="w-10 px-4 py-2">
                    <Checkbox
                      aria-label="Select all redirects"
                      checked={allChecked}
                      onCheckedChange={(v) => setSelected(v === true ? rows.map((r) => r.id) : [])}
                    />
                  </th>
                )}
                <th className="px-4 py-2 font-medium">Redirect from</th>
                <th className="px-4 py-2 font-medium">Redirect to</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-[var(--p-border)]">
                  {canWrite && (
                    <td className="px-4 py-2">
                      <Checkbox
                        aria-label={`Select ${row.path}`}
                        checked={selected.includes(row.id)}
                        onCheckedChange={(v) => setSelected((s) => (v === true ? [...s, row.id] : s.filter((id) => id !== row.id)))}
                      />
                    </td>
                  )}
                  <td className="px-4 py-2 font-medium">{row.path}</td>
                  <td className="truncate px-4 py-2 text-[var(--p-text-subdued)]">{row.target}</td>
                  <td className="px-4 py-2 text-right">
                    {canWrite && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(row)}>
                        Edit
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {canWrite && rows.length > 0 && (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setEditing({ id: "", path: "", target: "" })}>
            Create redirect
          </Button>
        </div>
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (o || busy) return;
          setEditing(null);
          setErrors({});
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit redirect" : "Create redirect"}</DialogTitle>
            <DialogDescription>Visitors who ask for the old address are sent to the new one.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <Field label="Redirect from" error={errors.path?.[0] ?? null} help="A path on your store, like /old-product">
                <Input value={editing.path} aria-label="Redirect from" maxLength={512} autoFocus disabled={busy} onChange={(e) => setEditing({ ...editing, path: e.target.value })} />
              </Field>
              <Field label="Redirect to" error={errors.target?.[0] ?? null} help="Another path on your store, or a full https:// address">
                <Input value={editing.target} aria-label="Redirect to" maxLength={2048} disabled={busy} onChange={(e) => setEditing({ ...editing, target: e.target.value })} />
              </Field>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setErrors({});
              }}
            >
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !o && !busy && setConfirmDelete(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selected.length} redirect{selected.length === 1 ? "" : "s"}?</AlertDialogTitle>
            <AlertDialogDescription>Those old addresses will show a “not found” page again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
