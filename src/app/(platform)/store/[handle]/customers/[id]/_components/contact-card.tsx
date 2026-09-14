"use client";

import { useLayoutEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { updateContactAction } from "../actions";
import type { ContactView } from "./types";

/** "Customer" card: contact information with an edit dialog (name, email, phone). */
export function ContactCard({ handle, customerId, contact, canWrite }: { handle: string; customerId: string; contact: ContactView; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => () => setOpen(false), []);
  return (
    <>
      <Card
        title="Customer"
        actions={
          canWrite && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Edit contact information" onClick={() => setOpen(true)}>
              <Pencil aria-hidden />
            </Button>
          )
        }
      >
        <div className="space-y-3 text-[13px]" data-testid="customer-contact">
          <div>
            <h3 className="mb-1 font-semibold">Contact information</h3>
            {contact.email ? (
              <a href={`mailto:${contact.email}`} className="block break-all text-[var(--p-link)] hover:underline">
                {contact.email}
              </a>
            ) : (
              <p className="text-[var(--p-text-subdued)]">No email provided</p>
            )}
            {contact.phone ? (
              <a href={`tel:${contact.phone}`} className="block text-[var(--p-link)] hover:underline">
                {contact.phone}
              </a>
            ) : (
              <p className="text-[var(--p-text-subdued)]">No phone number</p>
            )}
          </div>
          <div className="border-t border-[var(--p-border)] pt-3">
            <h3 className="mb-1 font-semibold">Customer account</h3>
            <p className="text-[var(--p-text-subdued)]">
              {contact.accountLabel}
              {contact.verifiedEmail ? " · Email verified" : ""}
            </p>
            {contact.lastLoginLabel && <p className="text-xs text-[var(--p-text-subdued)]">Last login {contact.lastLoginLabel}</p>}
          </div>
        </div>
      </Card>
      {open && <ContactDialog handle={handle} customerId={customerId} initial={contact} onClose={() => setOpen(false)} />}
    </>
  );
}

type Form = { firstName: string; lastName: string; email: string; phone: string };

function ContactDialog({ handle, customerId, initial, onClose }: { handle: string; customerId: string; initial: ContactView; onClose: () => void }) {
  const [form, setForm] = useState<Form>({ firstName: initial.firstName, lastName: initial.lastName, email: initial.email, phone: initial.phone });
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const { pending, run } = useCustomerAction();
  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = () =>
    run(() => updateContactAction(handle, customerId, form), {
      success: (res) => (res.changed ? "Customer saved" : "No changes to save"),
      onError: (res) => {
        const fe = res.fieldErrors ?? {};
        setErrors({ firstName: fe.firstName?.[0], lastName: fe.lastName?.[0], email: fe.email?.[0], phone: fe.phone?.[0] });
        return Object.keys(fe).length > 0;
      },
      onSuccess: onClose,
    });
  const input = (k: keyof Form, label: string, type = "text") => (
    <Field label={label} htmlFor={`contact-${k}`} error={errors[k]}>
      <Input id={`contact-${k}`} type={type} value={form[k]} aria-invalid={errors[k] ? true : undefined} autoComplete="off" onChange={(e) => set(k, e.target.value)} />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit customer</DialogTitle>
          <DialogDescription>Changes to the email or phone number don&apos;t change the contact details on past orders.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {input("firstName", "First name")}
            {input("lastName", "Last name")}
          </div>
          {input("email", "Email", "email")}
          {input("phone", "Phone", "tel")}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
