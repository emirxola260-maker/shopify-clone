"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Truck } from "lucide-react";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { deactivateNote, transitFact, type LocationTransit } from "@/lib/commerce/transfers";
import { saveLocationAction, setDefaultLocationAction, setLocationActiveAction } from "../../actions";

type Loc = { name: string; address1: string; address2: string; city: string; provinceCode: string; countryCode: string; zip: string; phone: string; fulfillsOnlineOrders: boolean; localPickupEnabled: boolean; localPickupInstructions: string };

/**
 * Stock on its way here, from `locationTransitSummary`; null while adding a location. The two
 * sentences it turns into are in src/lib/commerce/transfers.ts beside the rest of the transfer
 * vocabulary, where a unit test can read them — this repo renders no components under Vitest.
 */
type Transit = LocationTransit;

export function LocationForm({ handle, locationId, isDefault, isActive, transit, initial }: { handle: string; locationId: string | null; isDefault: boolean; isActive: boolean; transit: Transit | null; initial: Loc }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [saving, start] = useTransition();
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const set = <K extends keyof Loc>(k: K, v: Loc[K]) => setForm((f) => ({ ...f, [k]: v }));
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, msg: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      toast.success(msg);
      router.refresh();
    });
  const deactivateOrActivate = () => {
    if (!locationId) return;
    // closed here as well as by the dialog, so reactivating a location whose stock is still in the
    // air never reopens the confirm the merchant already answered
    setConfirmDeactivate(false);
    run(() => setLocationActiveAction(handle, locationId, !isActive), isActive ? "Location deactivated" : "Location activated");
  };
  // stock is on its way here and the merchant is about to hide the location: warn, then confirm.
  // Nothing here refuses the deactivation — `setLocationActive` is unchanged and stays permissive.
  const inTransit = isActive && transit && transit.incomingUnits > 0 ? transit : null;
  const save = () =>
    start(async () => {
      const res = await saveLocationAction(handle, locationId, form);
      if (!res.ok) return void toast.error(res.error);
      toast.success(locationId ? "Location saved" : "Location added");
      if (!locationId) {
        setForm(initial);
        setBaseline(JSON.stringify(initial));
        router.replace(`/store/${handle}/settings/locations/${res.data.id}`);
      } else {
        setBaseline(JSON.stringify(form));
        router.refresh();
      }
    });
  return (
    <>
      <SaveBar dirty={JSON.stringify(form) !== baseline} saving={saving} onSave={save} onDiscard={() => setForm(JSON.parse(baseline))} />
      <AdminPage title={locationId ? form.name || "Location" : "Add location"} backHref={`/store/${handle}/settings/locations`}>
        <div className="space-y-4">
          <Card>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Location name" htmlFor="locName" className="sm:col-span-2">
                <Input id="locName" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Warehouse, Main street store" />
              </Field>
              <Field label="Address" htmlFor="a1" className="sm:col-span-2">
                <Input id="a1" value={form.address1} onChange={(e) => set("address1", e.target.value)} />
              </Field>
              <Field label="Apartment, suite, etc." htmlFor="a2" className="sm:col-span-2">
                <Input id="a2" value={form.address2} onChange={(e) => set("address2", e.target.value)} />
              </Field>
              <Field label="City" htmlFor="city"><Input id="city" value={form.city} onChange={(e) => set("city", e.target.value)} /></Field>
              <Field label="Postal code" htmlFor="zip"><Input id="zip" value={form.zip} onChange={(e) => set("zip", e.target.value)} /></Field>
              <Field label="State / province code" htmlFor="prov"><Input id="prov" value={form.provinceCode} onChange={(e) => set("provinceCode", e.target.value.toUpperCase())} /></Field>
              <Field label="Country code" htmlFor="country"><Input id="country" maxLength={2} className="uppercase" value={form.countryCode} onChange={(e) => set("countryCode", e.target.value.toUpperCase())} /></Field>
              <Field label="Phone" htmlFor="phone"><Input id="phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
            </div>
          </Card>
          <Card title="Fulfillment details">
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={form.fulfillsOnlineOrders} onCheckedChange={(c) => set("fulfillsOnlineOrders", c === true)} /> Fulfill online orders from this location
            </label>
          </Card>
          <Card title="Local pickup">
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={form.localPickupEnabled} onCheckedChange={(c) => set("localPickupEnabled", c === true)} /> Customers can pick up their online orders here
            </label>
            {form.localPickupEnabled && (
              <Field label="Checkout instructions" htmlFor="pickupNote" className="mt-3">
                <Textarea id="pickupNote" rows={2} value={form.localPickupInstructions} onChange={(e) => set("localPickupInstructions", e.target.value)} placeholder="Bring your confirmation email when you come to collect your order." />
              </Field>
            )}
          </Card>
          {locationId && (
            <>
              {inTransit &&
                (isDefault ? (
                  // the default location has no Deactivate and no Make default: there is nothing here
                  // to warn about, only a fact, and most transfers land here — a coloured box on every
                  // visit, permanently, with nothing to decide, is noise. Stated plainly instead.
                  <p className="flex gap-2 text-[13px] text-[var(--p-text-subdued)]">
                    <Truck className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>{transitFact(inTransit)}</span>
                  </p>
                ) : (
                  // a warning, not an error: the merchant has done nothing wrong and the deactivation
                  // is still theirs to make. The confirm below is what carries the critical tone.
                  <div role="status" className="flex gap-3 rounded-xl bg-[var(--p-warning-bg)] px-4 py-3 text-[13px] text-[#4f4700]">
                    <Truck className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <p>{`${transitFact(inTransit)} ${deactivateNote(inTransit)}`}</p>
                  </div>
                ))}
              <div className="flex flex-wrap gap-2">
                {!isDefault && isActive && <Button variant="outline" onClick={() => run(() => setDefaultLocationAction(handle, locationId), "Default location updated")}>Make default</Button>}
                {!isDefault && (
                  <Button
                    variant="outline"
                    className={isActive ? "text-[var(--p-critical)]" : ""}
                    onClick={() => (inTransit ? setConfirmDeactivate(true) : deactivateOrActivate())}
                  >
                    {isActive ? "Deactivate location" : "Activate location"}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </AdminPage>

      {inTransit && !isDefault && (
        <AlertDialog open={confirmDeactivate} onOpenChange={setConfirmDeactivate}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Deactivate {form.name || "this location"} while stock is on its way?</AlertDialogTitle>
              <AlertDialogDescription>{`${transitFact(inTransit)} ${deactivateNote(inTransit)}`}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it active</AlertDialogCancel>
              <AlertDialogAction className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90" onClick={deactivateOrActivate}>
                Deactivate
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
