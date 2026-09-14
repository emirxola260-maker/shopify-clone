"use client";

import { useLayoutEffect, useState } from "react";
import { MoreHorizontal, Plus } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { emptyAddressForm, type AddressFormValue } from "@/lib/customers/schemas";
import { Badge } from "../../_lib/badges";
import { AddressFields, addressErrors } from "../../_lib/address-fields";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { deleteAddressAction, saveAddressAction, setDefaultAddressAction } from "../actions";
import type { AddressView } from "./types";

type Editing = { mode: "add" } | { mode: "edit"; address: AddressView };

/** Addresses: the default one first, add/edit in a dialog, delete with confirmation, set as default. */
export function AddressesCard({
  handle,
  customerId,
  addresses,
  defaultCountry,
  defaultName,
  canWrite,
}: {
  handle: string;
  customerId: string;
  addresses: AddressView[];
  defaultCountry: string;
  defaultName: { firstName: string; lastName: string };
  canWrite: boolean;
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<AddressView | null>(null);
  useLayoutEffect(
    () => () => {
      setEditing(null);
      setDeleting(null);
    },
    [],
  );
  const { pending, run } = useCustomerAction();

  return (
    <>
      <Card
        title="Addresses"
        actions={
          canWrite && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing({ mode: "add" })}>
              <Plus aria-hidden /> Add address
            </Button>
          )
        }
      >
        {addresses.length === 0 ? (
          <p className="text-[13px] text-[var(--p-text-subdued)]">No addresses</p>
        ) : (
          <ul className="space-y-3 text-[13px]" aria-label="Addresses">
            {addresses.map((a, i) => (
              <li key={a.id} className={i > 0 ? "border-t border-[var(--p-border)] pt-3" : undefined} data-testid="customer-address">
                <div className="flex items-start justify-between gap-2">
                  <address className="not-italic" aria-label={a.isDefault ? "Default address" : `Address in ${a.location || "an unknown location"}`}>
                    {a.isDefault && (
                      <Badge tone="info" className="mb-1">
                        Default
                      </Badge>
                    )}
                    {a.lines.map((line, n) => (
                      <div key={n}>{line}</div>
                    ))}
                  </address>
                  {canWrite && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for the address in ${a.location || "an unknown location"}`} disabled={pending}>
                          <MoreHorizontal aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setEditing({ mode: "edit", address: a })}>Edit address</DropdownMenuItem>
                        {!a.isDefault && (
                          <DropdownMenuItem onClick={() => run(() => setDefaultAddressAction(handle, customerId, a.id), { success: "Default address changed" })}>Set as default</DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => setDeleting(a)}>
                          Delete address
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {editing && (
        <AddressDialog
          handle={handle}
          customerId={customerId}
          editing={editing}
          hasDefault={addresses.some((a) => a.isDefault)}
          initial={editing.mode === "edit" ? editing.address.form : { ...emptyAddressForm(defaultCountry), firstName: defaultName.firstName, lastName: defaultName.lastName }}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <AlertDialog open onOpenChange={(o) => !o && !pending && setDeleting(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this address?</AlertDialogTitle>
              <AlertDialogDescription>
                {deleting.lines.join(", ")}
                {deleting.isDefault && addresses.length > 1 ? ". Another address becomes the default." : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  run(() => deleteAddressAction(handle, customerId, deleting.id), { success: "Address deleted", onSuccess: () => setDeleting(null) });
                }}
              >
                {pending ? "Deleting…" : "Delete address"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

function AddressDialog({
  handle,
  customerId,
  editing,
  hasDefault,
  initial,
  onClose,
}: {
  handle: string;
  customerId: string;
  editing: Editing;
  hasDefault: boolean;
  initial: AddressFormValue;
  onClose: () => void;
}) {
  const [value, setValue] = useState<AddressFormValue>(initial);
  const isDefault = editing.mode === "edit" && editing.address.isDefault;
  const [makeDefault, setMakeDefault] = useState(isDefault || !hasDefault);
  const [errors, setErrors] = useState<Partial<Record<keyof AddressFormValue, string>>>({});
  const { pending, run } = useCustomerAction();
  const save = () =>
    run(() => saveAddressAction(handle, customerId, editing.mode === "edit" ? editing.address.id : null, value, makeDefault), {
      success: editing.mode === "edit" ? "Address saved" : "Address added",
      onError: (res) => {
        const next = addressErrors(res.fieldErrors);
        setErrors(next);
        return Object.keys(next).length > 0;
      },
      onSuccess: onClose,
    });
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing.mode === "edit" ? "Edit address" : "Add address"}</DialogTitle>
          <DialogDescription className="sr-only">A postal address for this customer.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="max-h-[60vh] overflow-y-auto px-0.5">
            <AddressFields idPrefix="customer-address" value={value} onChange={setValue} errors={errors} />
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={makeDefault} disabled={isDefault || !hasDefault} onCheckedChange={(c) => setMakeDefault(c === true)} />
            Set as default address
          </label>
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
