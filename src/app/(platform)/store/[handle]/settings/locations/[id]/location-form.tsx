"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveLocationAction, setDefaultLocationAction, setLocationActiveAction } from "../../actions";

type Loc = { name: string; address1: string; address2: string; city: string; provinceCode: string; countryCode: string; zip: string; phone: string; fulfillsOnlineOrders: boolean; localPickupEnabled: boolean; localPickupInstructions: string };

export function LocationForm({ handle, locationId, isDefault, isActive, initial }: { handle: string; locationId: string | null; isDefault: boolean; isActive: boolean; initial: Loc }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [saving, start] = useTransition();
  const set = <K extends keyof Loc>(k: K, v: Loc[K]) => setForm((f) => ({ ...f, [k]: v }));
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, msg: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      toast.success(msg);
      router.refresh();
    });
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
            <div className="flex flex-wrap gap-2">
              {!isDefault && isActive && <Button variant="outline" onClick={() => run(() => setDefaultLocationAction(handle, locationId), "Default location updated")}>Make default</Button>}
              {!isDefault && (
                <Button variant="outline" className={isActive ? "text-[var(--p-critical)]" : ""} onClick={() => run(() => setLocationActiveAction(handle, locationId, !isActive), isActive ? "Location deactivated" : "Location activated")}>
                  {isActive ? "Deactivate location" : "Activate location"}
                </Button>
              )}
            </div>
          )}
        </div>
      </AdminPage>
    </>
  );
}
