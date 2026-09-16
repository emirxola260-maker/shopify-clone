"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { deleteThemeAction, duplicateThemeAction, publishThemeLiveAction, renameThemeAction } from "./actions";

export type ThemeRow = { id: string; name: string; role: string; version: string; updated: string; hasDraft: boolean };

/** The themes a store keeps around: the live one, and the ones being worked on. */
export function ThemeLibrary({ handle, live, others, canWrite }: { handle: string; live: ThemeRow | null; others: ThemeRow[]; canWrite: boolean }) {
  const router = useRouter();
  const [renaming, setRenaming] = useState<ThemeRow | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ThemeRow | null>(null);
  const [busy, start] = useTransition();
  const base = `/store/${handle}/online-store/themes`;

  const run = (fn: () => Promise<void>) => start(async () => void (await fn()));

  const duplicate = (theme: ThemeRow) =>
    run(async () => {
      const res = await duplicateThemeAction(handle, theme.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.name}” added to your library`);
      router.refresh();
    });

  const publish = (theme: ThemeRow) =>
    run(async () => {
      const res = await publishThemeLiveAction(handle, theme.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.name}” is now your live theme`);
      router.refresh();
    });

  const rename = () =>
    run(async () => {
      if (!renaming) return;
      const res = await renameThemeAction(handle, renaming.id, name);
      if (!res.ok) return setError(res.error);
      toast.success("Theme renamed");
      setRenaming(null);
      setError(null);
      router.refresh();
    });

  const remove = () =>
    run(async () => {
      if (!removing) return;
      const res = await deleteThemeAction(handle, removing.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`“${res.data.name}” deleted`);
      setRemoving(null);
      router.refresh();
    });

  const actions = (theme: ThemeRow) =>
    canWrite && (
      <span className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => duplicate(theme)}>
          Duplicate
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setRenaming(theme);
            setName(theme.name);
            setError(null);
          }}
        >
          Rename
        </Button>
        {theme.role !== "MAIN" && (
          <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => publish(theme)}>
              Publish
            </Button>
            <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setRemoving(theme)}>
              Delete
            </Button>
          </>
        )}
      </span>
    );

  return (
    <>
      <Card title="Theme library" className="mt-4">
        {others.length === 0 ? (
          <p className="text-[13px] text-[var(--p-text-subdued)]">
            Nothing else here yet. Duplicate your live theme to try a change without anyone seeing it.
            {canWrite && live && (
              <Button variant="outline" size="sm" className="ml-2" disabled={busy} onClick={() => duplicate(live)}>
                Duplicate live theme
              </Button>
            )}
          </p>
        ) : (
          <ul className="divide-y divide-[var(--p-border)]">
            {others.map((theme) => (
              <li key={theme.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-[13px] font-medium">
                    {theme.name}
                    {theme.hasDraft && <StatusBadge tone="warning">Unsaved changes</StatusBadge>}
                  </span>
                  <span className="block text-xs text-[var(--p-text-subdued)]">
                    Version {theme.version} · Last changed {theme.updated}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link href={`${base}/${theme.id}`}>Customize</Link>
                  </Button>
                  {actions(theme)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {live && <div className="mt-3 flex justify-end">{actions(live)}</div>}

      <Dialog
        open={renaming !== null}
        onOpenChange={(o) => {
          if (o || busy) return;
          setRenaming(null);
          setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename theme</DialogTitle>
            <DialogDescription>Only you and your staff see this name.</DialogDescription>
          </DialogHeader>
          <Field label="Name" error={error}>
            <Input value={name} aria-label="Name" maxLength={100} autoFocus disabled={busy} onChange={(e) => setName(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setRenaming(null);
                setError(null);
              }}
            >
              Cancel
            </Button>
            <Button onClick={rename} disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{removing?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Everything in this theme goes with it. Your live theme isn&apos;t affected.</AlertDialogDescription>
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
