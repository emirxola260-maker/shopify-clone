"use client";

import { useId, useLayoutEffect, useState } from "react";
import { MapPin, MoreHorizontal, PackageCheck, Truck } from "lucide-react";
import { Field, SuggestInput } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { addFulfillmentEventAction, cancelFulfillmentAction, updateTrackingAction } from "../actions";
import { CheckRow } from "./check-row";
import { LineItemList } from "./line-items";
import { DeliveryBadge, DISPLAY_STATUS_LABELS, ProgressBadge } from "./status-badges";
import { useOrderAction } from "./use-order-action";
import type { DeliveryEventStatus, FulfillmentView } from "./types";

const CARRIERS: { name: string; url: (n: string) => string }[] = [
  { name: "UPS", url: (n) => `https://www.ups.com/track?tracknum=${n}` },
  { name: "USPS", url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` },
  { name: "FedEx", url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  { name: "DHL Express", url: (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}` },
  { name: "Canada Post", url: (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${n}` },
  { name: "Royal Mail", url: (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${n}` },
  { name: "Australia Post", url: (n) => `https://auspost.com.au/mypost/track/#/details/${n}` },
];

/** Tracking link: the saved URL, or the carrier's public tracking page for known carriers. */
function trackingHref(t: NonNullable<FulfillmentView["tracking"]>) {
  if (t.url) return t.url;
  if (!t.number || !t.company) return null;
  const carrier = CARRIERS.find((c) => c.name.toLowerCase() === t.company!.trim().toLowerCase());
  return carrier ? carrier.url(encodeURIComponent(t.number)) : null;
}

const SHIPPING_EVENTS: { status: DeliveryEventStatus; label: string }[] = [
  { status: "IN_TRANSIT", label: "Mark as in transit" },
  { status: "OUT_FOR_DELIVERY", label: "Mark as out for delivery" },
  { status: "DELIVERED", label: "Mark as delivered" },
];

/** One fulfillment ("Fulfilled #1001-F1") with tracking, delivery status and its menu. */
export function FulfillmentCard({ handle, fulfillment: f, currency, canWrite, hasEmail }: { handle: string; fulfillment: FulfillmentView; currency: string; canWrite: boolean; hasEmail: boolean }) {
  const { pending, run } = useOrderAction();
  const [trackingOpen, setTrackingOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const href = f.tracking ? trackingHref(f.tracking) : null;
  const heading = f.isPickup ? (f.displayStatus === "PICKED_UP" ? "Picked up" : "Ready for pickup") : "Fulfilled";
  const delivered = f.displayStatus === "DELIVERED" || f.displayStatus === "PICKED_UP";

  useLayoutEffect(
    () => () => {
      setTrackingOpen(false);
      setCancelOpen(false);
    },
    [],
  );

  const mark = (status: DeliveryEventStatus) =>
    run(() => addFulfillmentEventAction(handle, f.id, status), { success: `${f.name} marked as ${DISPLAY_STATUS_LABELS[status].toLowerCase()}` });

  return (
    <section className="p-card" aria-label={`${heading} ${f.name}`}>
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ProgressBadge tone={f.displayStatus === "PICKED_UP" || f.displayStatus === "DELIVERED" ? "success" : "neutral"} progress="complete">
            {heading}
          </ProgressBadge>
          <span>({f.itemCount})</span>
        </h2>
        <span className="text-[13px] text-[var(--p-text-subdued)]">{f.name}</span>
        {canWrite && (
          <div className="ml-auto">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${f.name}`} disabled={pending}>
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {!f.isPickup && <DropdownMenuItem onClick={() => setTrackingOpen(true)}>{f.tracking ? "Edit tracking" : "Add tracking"}</DropdownMenuItem>}
                {!f.isPickup &&
                  SHIPPING_EVENTS.filter((e) => e.status !== f.displayStatus && !delivered).map((e) => (
                    <DropdownMenuItem key={e.status} onClick={() => mark(e.status)}>
                      {e.label}
                    </DropdownMenuItem>
                  ))}
                {f.isPickup && f.displayStatus !== "PICKED_UP" && <DropdownMenuItem onClick={() => mark("PICKED_UP")}>Mark as picked up</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setCancelOpen(true)}>
                  Cancel fulfillment
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>

      <div className="px-4 pb-4">
        <div className="mb-3 space-y-1.5 rounded-lg border border-[var(--p-border)] px-3 py-2 text-[13px]">
          <p className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
            <span>
              <span className="text-[var(--p-text-subdued)]">Location: </span>
              {f.locationName}
            </span>
          </p>
          <p className="flex items-center gap-2">
            <PackageCheck className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
            <span>
              <span className="text-[var(--p-text-subdued)]">{f.isPickup ? "Marked ready " : "Fulfilled "}</span>
              {f.createdAtLabel}
            </span>
          </p>
          {!f.isPickup && (
            <p className="flex flex-wrap items-center gap-2">
              <Truck className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
              <span className="text-[var(--p-text-subdued)]">Tracking:</span>
              {f.tracking?.number || f.tracking?.url ? (
                <span>
                  {f.tracking.company && <span>{f.tracking.company} </span>}
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--p-link)] hover:underline">
                      {f.tracking.number || "Track shipment"}
                    </a>
                  ) : (
                    <span>{f.tracking.number}</span>
                  )}
                </span>
              ) : (
                <span className="text-[var(--p-text-subdued)]">No tracking information</span>
              )}
            </p>
          )}
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--p-text-subdued)]">Delivery status:</span>
            <DeliveryBadge status={f.displayStatus} />
            {f.deliveredAtLabel && <span className="text-xs text-[var(--p-text-subdued)]">{f.deliveredAtLabel}</span>}
          </p>
        </div>

        <LineItemList lines={f.lines} currency={currency} label={`Items in ${f.name}`} />

        {canWrite && !f.isPickup && !f.tracking && (
          <div className="mt-3 flex justify-end border-t border-[var(--p-border)] pt-3">
            <Button type="button" variant="outline" disabled={pending} onClick={() => setTrackingOpen(true)}>
              Add tracking
            </Button>
          </div>
        )}
      </div>

      {trackingOpen && <TrackingDialog handle={handle} fulfillment={f} hasEmail={hasEmail} onClose={() => setTrackingOpen(false)} />}

      <AlertDialog open={cancelOpen} onOpenChange={(o) => !pending && setCancelOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel fulfillment {f.name}?</AlertDialogTitle>
            <AlertDialogDescription>The items go back to unfulfilled so they can be fulfilled again. The customer isn’t notified.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep fulfillment</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-[var(--p-critical)]! text-white hover:bg-[var(--p-critical)]/90!"
              onClick={(e) => {
                e.preventDefault();
                run(() => cancelFulfillmentAction(handle, f.id), { success: "Fulfillment cancelled", onSuccess: () => setCancelOpen(false) });
              }}
            >
              Cancel fulfillment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Add/edit tracking; mounted fresh for every open so it starts from the saved tracking info. */
function TrackingDialog({ handle, fulfillment: f, hasEmail, onClose }: { handle: string; fulfillment: FulfillmentView; hasEmail: boolean; onClose: () => void }) {
  const [number, setNumber] = useState(f.tracking?.number ?? "");
  const [company, setCompany] = useState(f.tracking?.company ?? "");
  const [url, setUrl] = useState(f.tracking?.url ?? "");
  const [notify, setNotify] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const { pending, run } = useOrderAction();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;

  const save = () =>
    run(() => updateTrackingAction(handle, f.id, { number, company, url, notify: hasEmail && notify }), {
      success: "Tracking updated",
      onError: (res) => setErrors(res.fieldErrors ?? {}),
      onSuccess: onClose,
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{f.tracking ? "Edit tracking" : "Add tracking"}</DialogTitle>
          <DialogDescription>Tracking details for {f.name}.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field label="Tracking number" htmlFor={id("number")} error={errors.number?.[0]}>
            <Input id={id("number")} value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Shipping carrier" htmlFor={id("company")} error={errors.company?.[0]}>
            <SuggestInput id={id("company")} value={company} onChange={setCompany} suggestions={CARRIERS.map((c) => c.name)} placeholder="UPS, USPS, FedEx…" />
          </Field>
          <Field label="Tracking URL" htmlFor={id("url")} error={errors.url?.[0]} help="Optional. Known carriers link to their tracking page automatically.">
            <Input id={id("url")} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" inputMode="url" />
          </Field>
          <CheckRow
            id={id("notify")}
            label="Send a shipping update to the customer"
            checked={hasEmail && notify}
            disabled={!hasEmail || pending}
            onChange={setNotify}
            help={hasEmail ? undefined : "This order has no email address"}
          />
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
