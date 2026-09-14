"use client";

import { useRouter } from "next/navigation";
import { useId, useLayoutEffect, useState, useTransition } from "react";
import { ChevronDown, HandCoins, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import type { ActionResult } from "@/lib/action";
import { toHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { deleteManualMethodAction, saveManualMethodAction, setManualMethodEnabledAction } from "./actions";

export type ManualMethod = { id: string; handle: string; name: string; enabled: boolean; instructions: string | null; additionalDetails: string | null };
export type ManualPreset = { handle: string; name: string; instructions: string };

type MethodForm = { name: string; additionalDetails: string; instructions: string; enabled: boolean };
type TextField = "name" | "additionalDetails" | "instructions";
type DialogTarget = { id: string | null; title: string; description: string; initial: MethodForm };
type Confirm = { kind: "deactivate" | "delete"; method: ManualMethod };

const BLANK: MethodForm = { name: "", additionalDetails: "", instructions: "", enabled: true };
/** Form order, so a failed save can move focus to the first invalid field. */
const TEXT_FIELDS: TextField[] = ["name", "additionalDetails", "instructions"];

export function ManualMethodsCard({ handle, methods, presets }: { handle: string; methods: ManualMethod[]; presets: ManualPreset[] }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, start] = useTransition();

  // transient dialogs close when a navigation hides this page (Next keeps visited routes mounted),
  // so history back/forward never brings back a half-filled form or a pending delete confirmation
  useLayoutEffect(
    () => () => {
      setDialog(null);
      setConfirmOpen(false);
    },
    [],
  );

  // a preset counts as added when a method was created from it (seeded handle, generated handle, or same name)
  const isAdded = (p: ManualPreset) => methods.some((m) => m.handle === p.handle || m.handle === toHandle(p.name) || m.name.trim().toLowerCase() === p.name.toLowerCase());

  const openPreset = (p: ManualPreset) =>
    setDialog({ id: null, title: `Set up ${p.name}`, description: "Review the details customers see, then save to offer it at checkout.", initial: { ...BLANK, name: p.name, instructions: p.instructions } });
  const openCustom = () => setDialog({ id: null, title: "Create custom payment method", description: "Offer a payment method that happens outside your online store.", initial: BLANK });
  const openEdit = (m: ManualMethod) =>
    setDialog({
      id: m.id,
      title: `Edit ${m.name}`,
      description: "Changes apply to new checkouts right away.",
      initial: { name: m.name, additionalDetails: m.additionalDetails ?? "", instructions: m.instructions ?? "", enabled: m.enabled },
    });
  const askConfirm = (kind: Confirm["kind"], method: ManualMethod) => {
    setConfirm({ kind, method });
    setConfirmOpen(true);
  };

  const run = (fn: () => Promise<ActionResult<unknown>>, message: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      toast.success(message);
      setConfirmOpen(false);
      router.refresh();
    });

  return (
    <>
      <Card
        title="Manual payment methods"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm">
                Add manual method <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="text-xs font-normal text-[var(--p-text-subdued)]">Popular methods</DropdownMenuLabel>
              {presets.map((p) => {
                const added = isAdded(p);
                return (
                  <DropdownMenuItem key={p.handle} disabled={added} onClick={() => openPreset(p)}>
                    <span className="flex-1">{p.name}</span>
                    {added && <span className="text-xs text-[var(--p-text-subdued)]">Added</span>}
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={openCustom}>Create custom payment method</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      >
        <p className="mb-3 text-xs text-[var(--p-text-subdued)]">
          Payments that happen outside your online store, like cash on delivery or a bank transfer. You confirm these payments yourself once the money arrives.
        </p>
        {methods.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--p-border-strong)] px-6 py-8 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
              <HandCoins className="size-5 text-[var(--p-text-subdued)]" aria-hidden />
            </span>
            <p className="text-[13px] font-medium">No manual payment methods</p>
            <p className="max-w-sm text-xs text-[var(--p-text-subdued)]">Add cash on delivery, bank deposits, money orders, or your own method from the Add manual method menu.</p>
          </div>
        ) : (
          <ul aria-label="Manual payment methods" className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {methods.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{m.name}</span>
                    {m.enabled ? <StatusBadge tone="success">Active</StatusBadge> : <StatusBadge>Inactive</StatusBadge>}
                  </div>
                  {(m.additionalDetails || m.instructions) && <p className="mt-0.5 truncate text-xs text-[var(--p-text-subdued)]">{m.additionalDetails || m.instructions}</p>}
                </div>
                <Button type="button" variant="outline" size="sm" aria-label={`Edit ${m.name}`} disabled={pending} onClick={() => openEdit(m)}>
                  Edit
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${m.name}`} disabled={pending}>
                      <MoreHorizontal aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    {m.enabled ? (
                      <DropdownMenuItem onClick={() => askConfirm("deactivate", m)}>Deactivate</DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onClick={() => run(() => setManualMethodEnabledAction(handle, m.id, true), `${m.name} activated`)}>Activate</DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => askConfirm("delete", m)}>
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {dialog && (
        <ManualMethodDialog
          handle={handle}
          target={dialog}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            router.refresh();
          }}
        />
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(o) => !pending && setConfirmOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === "delete" ? `Delete ${confirm.method.name}?` : `Deactivate ${confirm?.method.name ?? "payment method"}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "delete"
                ? "Customers won't be able to choose it at checkout, and its details will be removed. This can't be undone."
                : "Customers won't be able to choose it at checkout. You can activate it again at any time."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-[var(--p-critical)]! text-white hover:bg-[var(--p-critical)]/90!"
              onClick={(e) => {
                e.preventDefault();
                if (!confirm) return;
                const { kind, method } = confirm;
                if (kind === "delete") run(() => deleteManualMethodAction(handle, method.id), `${method.name} deleted`);
                else run(() => setManualMethodEnabledAction(handle, method.id, false), `${method.name} deactivated`);
              }}
            >
              {confirm?.kind === "delete" ? "Delete" : "Deactivate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Create/edit dialog; mounted fresh for every open so its state always starts from the target. */
function ManualMethodDialog({ handle, target, onClose, onSaved }: { handle: string; target: DialogTarget; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<MethodForm>(target.initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saving, start] = useTransition();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const hintId = (k: TextField) => id(`${k}-hint`);
  const set = <K extends keyof MethodForm>(k: K, v: MethodForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    // editing a field clears its error; the rest stay until the next save
    setErrors((e) => {
      if (!e[k]) return e;
      const next = { ...e };
      delete next[k];
      return next;
    });
  };
  const fieldProps = (k: TextField) => ({ id: id(k), "aria-invalid": errors[k] ? true : undefined, "aria-describedby": hintId(k) });

  const save = () => {
    if (saving) return;
    start(async () => {
      const res = await saveManualMethodAction(handle, target.id, form);
      if (!res.ok) {
        const fieldErrors = res.fieldErrors ?? {};
        setErrors(fieldErrors);
        // the disabled Save button dropped focus; put it on the field that needs fixing
        const first = TEXT_FIELDS.find((k) => fieldErrors[k]);
        if (first) document.getElementById(id(first))?.focus();
        return void toast.error(res.error);
      }
      toast.success(target.id ? "Payment method saved" : "Payment method added");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{target.title}</DialogTitle>
          <DialogDescription>{target.description}</DialogDescription>
        </DialogHeader>
        <form
          id={id("form")}
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field label="Name" htmlFor={id("name")}>
            <Input {...fieldProps("name")} maxLength={80} autoComplete="off" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Pay at pickup" />
            <Hint id={hintId("name")} error={errors.name?.[0]}>
              Customers see this name at checkout.
            </Hint>
          </Field>
          <Field label="Additional details" htmlFor={id("additionalDetails")}>
            <Textarea {...fieldProps("additionalDetails")} rows={3} maxLength={2000} value={form.additionalDetails} onChange={(e) => set("additionalDetails", e.target.value)} />
            <Hint id={hintId("additionalDetails")} error={errors.additionalDetails?.[0]}>
              Shown to customers at checkout when they choose this payment method.
            </Hint>
          </Field>
          <Field label="Payment instructions" htmlFor={id("instructions")}>
            <Textarea {...fieldProps("instructions")} rows={3} maxLength={1000} value={form.instructions} onChange={(e) => set("instructions", e.target.value)} />
            <Hint id={hintId("instructions")} error={errors.instructions?.[0]}>
              Shown on the order status page and in the order confirmation email.
            </Hint>
          </Field>
          <div className="flex items-start justify-between gap-4 rounded-lg border border-[var(--p-border)] px-3 py-2.5">
            <div>
              <Label htmlFor={id("enabled")} className="text-[13px] font-medium">
                Enabled
              </Label>
              <p className="mt-1 text-xs text-[var(--p-text-subdued)]">Customers can choose this method at checkout.</p>
            </div>
            <Switch id={id("enabled")} checked={form.enabled} onCheckedChange={(c) => set("enabled", c)} />
          </div>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={id("form")} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Help text, replaced by the field's error; its id is the control's aria-describedby so screen readers read either. */
function Hint({ id, error, children }: { id: string; error?: string; children: React.ReactNode }) {
  return (
    <p id={id} className={cn("text-xs", error ? "text-[var(--p-critical)]" : "text-[var(--p-text-subdued)]")}>
      {error ?? children}
    </p>
  );
}
