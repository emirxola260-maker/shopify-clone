"use client";

import { useId, useLayoutEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field, TagInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NOTE_MAX } from "@/lib/customers/schemas";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { setTaxExemptAction, updateNoteAction, updateTagsAction } from "../actions";

// ───────────── tax exemption ─────────────

/** "Tax details": a switch that saves right away. */
export function TaxCard({ handle, customerId, taxExempt, canWrite }: { handle: string; customerId: string; taxExempt: boolean; canWrite: boolean }) {
  const [value, setValue] = useState(taxExempt);
  const [synced, setSynced] = useState(taxExempt);
  if (synced !== taxExempt) {
    setSynced(taxExempt);
    setValue(taxExempt);
  }
  const { pending, run } = useCustomerAction();
  const id = useId();
  const change = (next: boolean) => {
    setValue(next);
    run(() => setTaxExemptAction(handle, customerId, next), {
      success: next ? "Customer is now tax exempt" : "Taxes will be collected from this customer",
      onError: () => setValue(!next),
    });
  };
  return (
    <Card title="Tax details">
      <div className="flex items-start justify-between gap-3 text-[13px]">
        <label htmlFor={id} className="space-y-0.5">
          <span className="block font-medium">Tax exempt</span>
          <span className="block text-[var(--p-text-subdued)]">{value ? "Taxes aren't collected on this customer's orders" : "Taxes are collected on this customer's orders"}</span>
        </label>
        <Switch id={id} checked={value} disabled={!canWrite || pending} onCheckedChange={change} aria-label="Tax exempt" />
      </div>
    </Card>
  );
}

// ───────────── tags ─────────────

const SEP = " ";

/** Customer tags; every add/remove saves right away. */
export function TagsCard({ handle, customerId, tags, suggestions, canWrite }: { handle: string; customerId: string; tags: string[]; suggestions: string[]; canWrite: boolean }) {
  const [value, setValue] = useState(tags);
  const [synced, setSynced] = useState(tags.join(SEP));
  if (synced !== tags.join(SEP)) {
    setSynced(tags.join(SEP));
    setValue(tags);
  }
  const { run } = useCustomerAction();
  const save = (next: string[]) => {
    const previous = value;
    setValue(next);
    run(() => updateTagsAction(handle, customerId, next), { success: "Tags saved", onError: () => setValue(previous) });
  };
  return (
    <Card title="Tags">
      {canWrite ? (
        <TagInput value={value} onChange={save} suggestions={suggestions} ariaLabel="Customer tags" />
      ) : value.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Customer tags">
          {value.map((tag) => (
            <li key={tag} className="rounded-md bg-[var(--p-surface-selected)] px-2 py-0.5 text-xs">
              {tag}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-[var(--p-text-subdued)]">No tags</p>
      )}
    </Card>
  );
}

// ───────────── notes ─────────────

/** Staff notes about the customer, edited in a dialog. */
export function NotesCard({ handle, customerId, note, canWrite }: { handle: string; customerId: string; note: string; canWrite: boolean }) {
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
          <p className="text-[13px] break-words whitespace-pre-wrap" data-testid="customer-note">
            {note}
          </p>
        ) : (
          <p className="text-[13px] text-[var(--p-text-subdued)]">No notes about this customer</p>
        )}
      </Card>
      {open && <NoteDialog handle={handle} customerId={customerId} initial={note} onClose={() => setOpen(false)} />}
    </>
  );
}

function NoteDialog({ handle, customerId, initial, onClose }: { handle: string; customerId: string; initial: string; onClose: () => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useCustomerAction();
  const id = useId();
  const save = () =>
    run(() => updateNoteAction(handle, customerId, value), {
      success: "Note saved",
      onError: (res) => {
        const message = res.fieldErrors?.note?.[0] ?? null;
        setError(message);
        return Boolean(message);
      },
      onSuccess: onClose,
    });
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit note</DialogTitle>
          <DialogDescription>Only staff can see notes.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field label="Note" htmlFor={id} error={error} help={`${value.length}/${NOTE_MAX}`}>
            <Textarea id={id} rows={5} maxLength={NOTE_MAX} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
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
