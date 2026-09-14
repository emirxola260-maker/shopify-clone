"use client";

import { useId, useLayoutEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { updateNoteAction } from "../actions";
import { useOrderAction } from "../../_lib/use-order-action";

const MAX = 5000;

/** Order notes with an edit dialog (Shopify "Notes" card). */
export function NotesCard({ handle, orderId, note, canWrite }: { handle: string; orderId: string; note: string | null; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => () => setOpen(false), []);
  return (
    <>
      <Card
        title="Notes"
        actions={
          canWrite && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Edit notes" onClick={() => setOpen(true)}>
              <Pencil aria-hidden />
            </Button>
          )
        }
      >
        {note ? (
          <p className="text-[13px] break-words whitespace-pre-wrap" data-testid="order-note">
            {note}
          </p>
        ) : (
          <p className="text-[13px] text-[var(--p-text-subdued)]">No notes from customer</p>
        )}
      </Card>
      {open && <NoteDialog handle={handle} orderId={orderId} initial={note ?? ""} onClose={() => setOpen(false)} />}
    </>
  );
}

function NoteDialog({ handle, orderId, initial, onClose }: { handle: string; orderId: string; initial: string; onClose: () => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useOrderAction();
  const id = useId();
  const save = () =>
    run(() => updateNoteAction(handle, orderId, value), {
      success: "Note saved",
      onError: (res) => setError(res.fieldErrors?.note?.[0] ?? null),
      onSuccess: onClose,
    });
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit note</DialogTitle>
          <DialogDescription>Notes are visible to staff on this order.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field label="Note" htmlFor={id} error={error} help={`${value.length}/${MAX}`}>
            <Textarea id={id} rows={5} maxLength={MAX} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || value === initial}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
