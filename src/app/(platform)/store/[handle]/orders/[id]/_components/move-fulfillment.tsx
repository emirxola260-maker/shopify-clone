"use client";

import { useId, useState } from "react";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useOrderAction } from "../../_lib/use-order-action";
import { moveFulfillmentOrderAction } from "../actions";
import type { LocationOption } from "./order-view";

/*
 * "Move to another location", split out of the (server-rendered) fulfillment order card.
 *
 * Re-routing is per shipment, like a hold: the half of an order that ships from the annex moves on
 * its own and the rest of the order stays where it is. The card only draws this when there is
 * somewhere to move to — `moveTargets` is empty for a one-location store, for a held or partly
 * shipped shipment and for a pickup order — and the server re-checks all of it under its lock, so a
 * page left open while somebody else fulfils the items gets a refusal rather than a silent move.
 */

/** "Move to another location" and its dialog; the dialog is mounted fresh per open, so it starts from the first target. */
export function MoveFulfillmentButton({ handle, fulfillmentOrderId, currentLocationName, targets }: { handle: string; fulfillmentOrderId: string; currentLocationName: string; targets: LocationOption[] }) {
  const [open, setOpen] = useState(false);
  if (!targets.length) return null;
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Move to another location
      </Button>
      {open && <MoveDialog handle={handle} fulfillmentOrderId={fulfillmentOrderId} currentLocationName={currentLocationName} targets={targets} onClose={() => setOpen(false)} />}
    </>
  );
}

function MoveDialog({
  handle,
  fulfillmentOrderId,
  currentLocationName,
  targets,
  onClose,
}: {
  handle: string;
  fulfillmentOrderId: string;
  currentLocationName: string;
  targets: LocationOption[];
  onClose: () => void;
}) {
  const [locationId, setLocationId] = useState(targets[0].id);
  const { pending, run } = useOrderAction();
  const uid = useId();
  const id = `${uid}-location`;

  const submit = () =>
    run(() => moveFulfillmentOrderAction(handle, fulfillmentOrderId, locationId), {
      success: `Items moved to ${targets.find((l) => l.id === locationId)?.name ?? "the new location"}`,
      onSuccess: onClose,
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move to another location</DialogTitle>
          <DialogDescription>
            These items are reserved at {currentLocationName}. Moving them there frees the stock here and reserves it at the new location instead; the customer isn’t notified.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="New location" htmlFor={id}>
            <select
              id={id}
              className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
              value={locationId}
              disabled={pending}
              onChange={(e) => setLocationId(e.target.value)}
            >
              {targets.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Moving…" : "Move items"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
