"use client";

import { useRouter } from "next/navigation";
import { Fragment, useId, useLayoutEffect, useState, useTransition } from "react";
import { Globe, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { deleteProfileAction, deleteRateAction, deleteZoneAction, updateProfileAction } from "../actions";
import { describeConditions, describeZoneCountries, formatRatePrice, plural, type GroupView, type LocationView, type ProfileProduct, type RateView, type ZoneView } from "../format";
import { ProfileProducts } from "./profile-products";
import { RateDialog } from "./rate-dialog";
import { ZoneDialog } from "./zone-dialog";

type Confirm = { kind: "zone" | "rate" | "profile"; id: string; name: string };

export function ProfileDetail({
  handle,
  currency,
  profile,
  groups,
  products,
  locations,
}: {
  handle: string;
  currency: string;
  profile: { id: string; name: string; isDefault: boolean };
  groups: GroupView[];
  products: ProfileProduct[];
  locations: LocationView[];
}) {
  const router = useRouter();
  const [zoneDialog, setZoneDialog] = useState<{ groupId: string; zone: ZoneView | null } | null>(null);
  const [rateDialog, setRateDialog] = useState<{ zone: ZoneView; rate: RateView | null } | null>(null);
  const [editing, setEditing] = useState(false);
  // the subject stays set while the confirmation animates out, so its title doesn't change mid-close
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, startDelete] = useTransition();
  const askConfirm = (c: Confirm) => {
    setConfirm(c);
    setConfirmOpen(true);
  };

  // transient dialogs close when this page is hidden by a navigation (Activity keeps it mounted)
  useLayoutEffect(
    () => () => {
      setZoneDialog(null);
      setRateDialog(null);
      setEditing(false);
      setConfirmOpen(false);
    },
    [],
  );

  const runDelete = (c: Confirm) =>
    startDelete(async () => {
      const res = c.kind === "zone" ? await deleteZoneAction(handle, c.id) : c.kind === "rate" ? await deleteRateAction(handle, c.id) : await deleteProfileAction(handle, c.id);
      if (!res.ok) return void toast.error(res.error);
      setConfirmOpen(false);
      if (c.kind === "profile") {
        toast.success("Profile deleted");
        router.push(`/store/${handle}/settings/shipping`);
        return;
      }
      toast.success(c.kind === "zone" ? "Zone deleted" : "Rate deleted");
      router.refresh();
    });

  return (
    <AdminPage
      title={profile.name}
      subtitle={profile.isDefault ? "Rates for every product that isn't in a custom profile" : "Custom profile"}
      backHref={`/store/${handle}/settings/shipping`}
      actions={
        !profile.isDefault && (
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
            Edit profile
          </Button>
        )
      }
    >
      <div className="space-y-4">
        {profile.isDefault ? (
          <Card title="Products">
            <p className="text-[13px] text-[var(--p-text-subdued)]">All products use these rates unless they&apos;re added to a custom profile. New products are added here automatically.</p>
          </Card>
        ) : (
          <ProfileProducts handle={handle} profileId={profile.id} profileName={profile.name} products={products} />
        )}

        {groups.length === 0 && (
          <Card title="Shipping from">
            <p className="text-[13px] text-[var(--p-text-subdued)]">This profile has no shipping origins yet. Edit the profile to choose the locations it ships from.</p>
          </Card>
        )}

        {groups.map((g) => (
          <Fragment key={g.id}>
            <Card
              title="Shipping from"
              actions={
                !profile.isDefault && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(true)}>
                    Manage
                  </Button>
                )
              }
            >
              {g.locations.length === 0 ? (
                <p className="text-[13px] text-[var(--p-critical)]">No locations. Choose at least one location this profile ships from.</p>
              ) : (
                <ul className="space-y-2">
                  {g.locations.map((l) => (
                    <li key={l.id} className="flex items-start gap-2 text-[13px]">
                      <MapPin className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" />
                      <span className="min-w-0">
                        <span className="font-medium">{l.name}</span> {!l.isActive && <StatusBadge>Inactive</StatusBadge>}
                        {l.address && <span className="block text-xs text-[var(--p-text-subdued)]">{l.address}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {profile.isDefault && <p className="mt-3 text-xs text-[var(--p-text-subdued)]">New locations are added to the general profile automatically.</p>}
            </Card>

            <Card
              title="Shipping zones"
              actions={
                <Button type="button" variant="outline" size="sm" onClick={() => setZoneDialog({ groupId: g.id, zone: null })}>
                  <Plus className="size-4" /> Add zone
                </Button>
              }
            >
              {g.zones.length === 0 ? (
                <p className="rounded-lg bg-[var(--p-surface-secondary)] px-4 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">
                  No shipping zones. Add a zone for the countries you ship to, then add rates to it.
                </p>
              ) : (
                <div className="space-y-3">
                  {g.zones.map((z) => (
                    <ZoneSection
                      key={z.id}
                      zone={z}
                      currency={currency}
                      onEdit={() => setZoneDialog({ groupId: g.id, zone: z })}
                      onDelete={() => askConfirm({ kind: "zone", id: z.id, name: z.name })}
                      onAddRate={() => setRateDialog({ zone: z, rate: null })}
                      onEditRate={(r) => setRateDialog({ zone: z, rate: r })}
                      onDeleteRate={(r) => askConfirm({ kind: "rate", id: r.id, name: r.name })}
                    />
                  ))}
                </div>
              )}
            </Card>
          </Fragment>
        ))}

        {!profile.isDefault && (
          <div className="border-t border-[var(--p-border)] pt-4">
            <Button type="button" variant="outline" className="text-[var(--p-critical)]" onClick={() => askConfirm({ kind: "profile", id: profile.id, name: profile.name })}>
              Delete profile
            </Button>
          </div>
        )}
      </div>

      {zoneDialog && <ZoneDialog key={zoneDialog.zone?.id ?? "new"} handle={handle} groupId={zoneDialog.groupId} zone={zoneDialog.zone} onClose={() => setZoneDialog(null)} />}
      {rateDialog && (
        <RateDialog key={rateDialog.rate?.id ?? `new-${rateDialog.zone.id}`} handle={handle} currency={currency} zone={rateDialog.zone} rate={rateDialog.rate} onClose={() => setRateDialog(null)} />
      )}
      {editing && (
        <EditProfileDialog
          handle={handle}
          profile={profile}
          assigned={groups.flatMap((g) => g.locations.map((l) => l.id))}
          locations={locations}
          onClose={() => setEditing(false)}
        />
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(o) => !deleting && setConfirmOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "zone" ? "Delete zone" : confirm?.kind === "rate" ? "Delete rate" : "Delete profile"} {confirm?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "zone"
                ? "The zone and all of its rates are removed. Customers in these countries won't be able to check out unless another zone covers them."
                : confirm?.kind === "rate"
                  ? "Customers won't see this rate at checkout anymore."
                  : "Products in this profile move back to the general profile and use its rates."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              // `!`: the Button's asChild Slot joins classes without tailwind-merge, so bg-primary would otherwise win
              className="bg-[var(--p-critical)]! text-white hover:bg-[var(--p-critical)]/90!"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                if (confirm) runDelete(confirm);
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

function ZoneSection({
  zone,
  currency,
  onEdit,
  onDelete,
  onAddRate,
  onEditRate,
  onDeleteRate,
}: {
  zone: ZoneView;
  currency: string;
  onEdit: () => void;
  onDelete: () => void;
  onAddRate: () => void;
  onEditRate: (r: RateView) => void;
  onDeleteRate: (r: RateView) => void;
}) {
  const headingId = useId();
  const isRow = zone.countries.some((c) => c.restOfWorld);
  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-lg border border-[var(--p-border)]">
      <header className="flex items-start gap-3 border-b border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2.5">
        <Globe className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" />
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="text-[13px] font-semibold">
            {zone.name}
          </h3>
          <p className="text-xs text-[var(--p-text-subdued)]" title={isRow ? undefined : describeZoneCountries(zone.countries, 999)}>
            {describeZoneCountries(zone.countries)}
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit zone ${zone.name}`} onClick={onEdit}>
          <Pencil className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete zone ${zone.name}`} onClick={onDelete}>
          <Trash2 className="size-3.5" />
        </Button>
      </header>
      {zone.rates.length === 0 ? (
        <p className="px-3 py-4 text-[13px] text-[var(--p-text-subdued)]">No rates. Customers in this zone can&apos;t check out until you add one.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] table-fixed text-[13px]">
            <colgroup>
              <col />
              <col className="w-[32%]" />
              <col className="w-24" />
              <col className="w-20" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--p-border)] text-left text-xs text-[var(--p-text-subdued)]">
                <th className="px-3 py-2 font-medium">Rate name</th>
                <th className="px-3 py-2 font-medium">Condition</th>
                <th className="px-3 py-2 text-right font-medium">Price</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--p-border)]">
              {zone.rates.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2 align-top">
                    <span className="font-medium">{r.name}</span> {!r.active && <StatusBadge>Hidden</StatusBadge>}
                    {r.description && <span className="block text-xs text-[var(--p-text-subdued)]">{r.description}</span>}
                  </td>
                  <td className="px-3 py-2 align-top text-[var(--p-text-subdued)]">{describeConditions(r.conditions, currency) ?? "—"}</td>
                  <td className="px-3 py-2 text-right align-top tabular-nums">{formatRatePrice(r.price, currency)}</td>
                  <td className="px-2 py-1 text-right align-top whitespace-nowrap">
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit rate ${r.name}`} onClick={() => onEditRate(r)}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete rate ${r.name}`} onClick={() => onDeleteRate(r)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="border-t border-[var(--p-border)] px-2 py-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={onAddRate} aria-label={`Add rate to ${zone.name}`}>
          <Plus className="size-4" /> Add rate
        </Button>
      </div>
    </section>
  );
}

function EditProfileDialog({
  handle,
  profile,
  assigned,
  locations,
  onClose,
}: {
  handle: string;
  profile: { id: string; name: string };
  assigned: string[];
  locations: LocationView[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(profile.name);
  const [locationIds, setLocationIds] = useState(assigned);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const choices = locations.filter((l) => l.isActive || assigned.includes(l.id));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Profile name can't be blank");
    start(async () => {
      const res = await updateProfileAction(handle, profile.id, { name, locationIds });
      if (!res.ok) {
        setError(res.fieldErrors?.name?.[0] ?? null);
        return void toast.error(res.error);
      }
      toast.success("Profile saved");
      onClose();
      router.refresh();
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Edit profile</DialogTitle>
            <DialogDescription>Rename the profile or change the locations it ships from.</DialogDescription>
          </DialogHeader>
          <Field label="Profile name" htmlFor="editProfileName" error={error}>
            <Input id="editProfileName" autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[13px]">Shipping from</legend>
            {choices.map((l) => (
              <label key={l.id} className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={locationIds.includes(l.id)} onCheckedChange={(c) => setLocationIds((ids) => (c === true ? [...ids, l.id] : ids.filter((x) => x !== l.id)))} />
                <span>
                  {l.name} {!l.isActive && <StatusBadge>Inactive</StatusBadge>}
                  {l.address && <span className="block text-xs text-[var(--p-text-subdued)]">{l.address}</span>}
                </span>
              </label>
            ))}
            {locationIds.length === 0 && <p className="text-xs text-[var(--p-critical)]">Without a location this profile can&apos;t ship anything.</p>}
          </fieldset>
          <p className="text-xs text-[var(--p-text-subdued)]">{plural(locationIds.length, "location")} selected</p>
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
