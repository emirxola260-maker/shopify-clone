"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useOptimistic, useState, useTransition } from "react";
import { ChevronRight, Package, Store, Truck } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createProfileAction, setLocalPickupAction, setupGeneralProfileAction } from "./actions";
import { plural } from "./format";

export type ProfileSummary = {
  id: string;
  name: string;
  isDefault: boolean;
  zoneNames: string[];
  rateCount: number;
  locationCount: number;
  productCount: number;
  variantCount: number;
};

export type PickupLocation = { id: string; name: string; isActive: boolean; address: string; localPickupEnabled: boolean; localPickupInstructions: string };

export function ShippingOverview({ handle, profiles, locations }: { handle: string; profiles: ProfileSummary[]; locations: PickupLocation[] }) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [pickupFor, setPickupFor] = useState<PickupLocation | null>(null);
  const [settingUp, startSetup] = useTransition();
  const general = profiles.find((p) => p.isDefault);
  const custom = profiles.filter((p) => !p.isDefault);

  // transient dialogs close when this page is hidden by a navigation (Activity keeps it mounted)
  useLayoutEffect(
    () => () => {
      setCreating(false);
      setPickupFor(null);
    },
    [],
  );

  const setupGeneral = () =>
    startSetup(async () => {
      const res = await setupGeneralProfileAction(handle);
      if (!res.ok) return void toast.error(res.error);
      toast.success("General profile created");
      router.refresh();
    });

  return (
    <AdminPage title="Shipping and delivery" subtitle="Choose where you ship and how much you charge for shipping at checkout.">
      <div className="space-y-4">
        <Card title="Shipping">
          <h3 className="mb-2 text-xs font-semibold text-[var(--p-text-subdued)]">General shipping rates</h3>
          {general ? (
            <ul>
              <ProfileRow handle={handle} profile={general} />
            </ul>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-[var(--p-border-strong)] px-4 py-4 text-[13px]">
              <span>
                <span className="font-medium">No general profile yet</span>
                <span className="block text-xs text-[var(--p-text-subdued)]">Start with a domestic rate and a rest of world rate, then adjust them to fit your store.</span>
              </span>
              <Button type="button" size="sm" onClick={setupGeneral} disabled={settingUp}>
                {settingUp ? "Setting up…" : "Set up general profile"}
              </Button>
            </div>
          )}

          <div className="mt-5 mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--p-text-subdued)]">Custom shipping rates</h3>
            <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
              Create custom profile
            </Button>
          </div>
          {custom.length ? (
            <ul className="space-y-2">
              {custom.map((p) => (
                <ProfileRow key={p.id} handle={handle} profile={p} />
              ))}
            </ul>
          ) : (
            <p className="rounded-lg bg-[var(--p-surface-secondary)] px-4 py-3 text-[13px] text-[var(--p-text-subdued)]">Add custom rates or destination restrictions for groups of products, like oversized or fragile items.</p>
          )}
        </Card>

        <Card title="Local pickup">
          <p className="mb-3 text-[13px] text-[var(--p-text-subdued)]">Let customers pick up their orders at your locations instead of paying for shipping.</p>
          <LocalPickupList handle={handle} locations={locations} onEdit={setPickupFor} />
        </Card>
      </div>

      <CreateProfileDialog handle={handle} open={creating} onOpenChange={setCreating} locations={locations} />
      {pickupFor && <PickupDialog key={pickupFor.id} handle={handle} location={pickupFor} onClose={() => setPickupFor(null)} />}
    </AdminPage>
  );
}

function ProfileRow({ handle, profile: p }: { handle: string; profile: ProfileSummary }) {
  const products = p.isDefault
    ? "All products not in other profiles"
    : p.productCount === 0
      ? "No products"
      : `${plural(p.productCount, "product")}${p.variantCount !== p.productCount ? ` · ${plural(p.variantCount, "variant")}` : ""}`;
  const zones = p.zoneNames.length ? `${plural(p.zoneNames.length, "zone")} · ${plural(p.rateCount, "rate")}` : "No zones or rates yet";
  return (
    <li className="relative flex items-center gap-3 rounded-lg border border-[var(--p-border)] px-3 py-3 text-[13px] hover:bg-[var(--p-surface-hover)]">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-[var(--p-surface-secondary)]">
        {p.isDefault ? <Truck className="size-4 text-[var(--p-text-subdued)]" /> : <Package className="size-4 text-[var(--p-text-subdued)]" />}
      </span>
      <span className="min-w-0 flex-1">
        <Link href={`/store/${handle}/settings/shipping/${p.id}`} className="font-medium after:absolute after:inset-0 after:rounded-lg">
          {p.name}
        </Link>
        <span className="block text-xs text-[var(--p-text-subdued)]">{products}</span>
        <span className="block truncate text-xs text-[var(--p-text-subdued)]">
          {zones}
          {p.zoneNames.length > 0 && ` — ${p.zoneNames.slice(0, 4).join(", ")}${p.zoneNames.length > 4 ? "…" : ""}`}
          {` · ships from ${plural(p.locationCount, "location")}`}
        </span>
      </span>
      {p.zoneNames.length === 0 && <StatusBadge tone="warning">No rates</StatusBadge>}
      <ChevronRight className="size-4 shrink-0 text-[var(--p-text-subdued)]" />
    </li>
  );
}

function LocalPickupList({ handle, locations, onEdit }: { handle: string; locations: PickupLocation[]; onEdit: (l: PickupLocation) => void }) {
  const router = useRouter();
  // one toggle at a time: two saves racing each other could finish in the wrong order
  const [toggling, start] = useTransition();
  const [shown, setShown] = useOptimistic(locations, (state, patch: { id: string; enabled: boolean }) => state.map((l) => (l.id === patch.id ? { ...l, localPickupEnabled: patch.enabled } : l)));
  const toggle = (l: PickupLocation, enabled: boolean) =>
    start(async () => {
      setShown({ id: l.id, enabled });
      const res = await setLocalPickupAction(handle, l.id, { enabled, instructions: l.localPickupInstructions });
      if (!res.ok) return void toast.error(res.error);
      toast.success(enabled ? `Local pickup turned on for ${l.name}` : `Local pickup turned off for ${l.name}`);
      router.refresh();
    });

  if (!locations.length) return <p className="text-[13px] text-[var(--p-text-subdued)]">Add a location to offer local pickup.</p>;
  return (
    <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
      {shown.map((l) => (
        <li key={l.id} className="flex items-center gap-3 px-3 py-3 text-[13px]">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-[var(--p-surface-secondary)]">
            <Store className="size-4 text-[var(--p-text-subdued)]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{l.name}</span>
              {!l.isActive && <StatusBadge>Inactive</StatusBadge>}
              {l.localPickupEnabled ? <StatusBadge tone="success">Offers pickup</StatusBadge> : <StatusBadge>Doesn&apos;t offer pickup</StatusBadge>}
            </span>
            {l.address && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{l.address}</span>}
            {l.localPickupEnabled && l.localPickupInstructions && <span className="block truncate text-xs text-[var(--p-text-subdued)]">Instructions: {l.localPickupInstructions}</span>}
          </span>
          <Button type="button" variant="ghost" size="sm" aria-label={`Edit local pickup for ${l.name}`} onClick={() => onEdit(l)}>
            Edit
          </Button>
          <Switch checked={l.localPickupEnabled} disabled={toggling || (!l.isActive && !l.localPickupEnabled)} onCheckedChange={(c) => toggle(l, c)} aria-label={`Local pickup at ${l.name}`} />
        </li>
      ))}
    </ul>
  );
}

function CreateProfileDialog({ handle, open, onOpenChange, locations }: { handle: string; open: boolean; onOpenChange: (open: boolean) => void; locations: PickupLocation[] }) {
  const router = useRouter();
  const active = locations.filter((l) => l.isActive);
  const blank = () => ({ name: "", locationIds: active.map((l) => l.id) });
  const [form, setForm] = useState(blank);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  // back to the blank form, so the dialog starts fresh next time (this page stays mounted after navigating away)
  const reset = () => {
    setForm(blank());
    setError(null);
  };
  const close = (next: boolean) => {
    if (next) return onOpenChange(true);
    if (saving) return; // the create is still running; closing now would hide its outcome
    reset();
    onOpenChange(false);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return setError("Profile name can't be blank");
    start(async () => {
      const res = await createProfileAction(handle, form);
      if (!res.ok) {
        setError(res.fieldErrors?.name?.[0] ?? null);
        return void toast.error(res.error);
      }
      toast.success("Profile created");
      reset();
      onOpenChange(false);
      router.push(`/store/${handle}/settings/shipping/${res.data.id}`);
    });
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Create custom profile</DialogTitle>
            <DialogDescription>Charge different rates for a group of products, such as oversized or fragile items.</DialogDescription>
          </DialogHeader>
          <Field label="Profile name" htmlFor="profileName" error={error} help="Customers won't see this.">
            <Input id="profileName" autoFocus value={form.name} maxLength={100} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Oversized items" />
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[13px]">Shipping from</legend>
            {active.length === 0 && <p className="text-xs text-[var(--p-text-subdued)]">You have no active locations.</p>}
            {active.map((l) => (
              <label key={l.id} className="flex items-start gap-2 text-[13px]">
                <Checkbox
                  className="mt-0.5"
                  checked={form.locationIds.includes(l.id)}
                  onCheckedChange={(c) => setForm((f) => ({ ...f, locationIds: c === true ? [...f.locationIds, l.id] : f.locationIds.filter((x) => x !== l.id) }))}
                />
                <span>
                  {l.name}
                  {l.address && <span className="block text-xs text-[var(--p-text-subdued)]">{l.address}</span>}
                </span>
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Creating…" : "Create profile"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PickupDialog({ handle, location, onClose }: { handle: string; location: PickupLocation; onClose: () => void }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(location.localPickupEnabled);
  const [instructions, setInstructions] = useState(location.localPickupInstructions);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await setLocalPickupAction(handle, location.id, { enabled, instructions });
      if (!res.ok) {
        setError(res.fieldErrors?.instructions?.[0] ?? null);
        return void toast.error(res.error);
      }
      toast.success("Local pickup settings saved");
      onClose();
      router.refresh();
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Local pickup at {location.name}</DialogTitle>
            <DialogDescription>{location.address || "Customers collect their orders from this location."}</DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={enabled} disabled={!location.isActive && !enabled} onCheckedChange={(c) => setEnabled(c === true)} />
            This location offers local pickup
          </label>
          <Field label="Checkout instructions" htmlFor="pickupInstructions" error={error} help="Shown at checkout and in the order confirmation email.">
            <Textarea
              id="pickupInstructions"
              rows={3}
              maxLength={500}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Bring your confirmation email when you come to collect your order."
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
