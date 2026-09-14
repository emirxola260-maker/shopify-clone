"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveZoneAction } from "../actions";
import { countriesToText, describeZoneCountries, parseCountriesText, type ZoneView } from "../format";

/** Create or edit a shipping zone: a name plus the countries (and optional provinces) it covers. */
export function ZoneDialog({ handle, groupId, zone, onClose }: { handle: string; groupId: string; zone: ZoneView | null; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(zone?.name ?? "");
  const [restOfWorld, setRestOfWorld] = useState(zone?.countries.some((c) => c.restOfWorld) ?? false);
  const [text, setText] = useState(() => countriesToText(zone?.countries ?? []));
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [saving, start] = useTransition();
  const parsed = useMemo(() => parseCountriesText(text), [text]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string | undefined> = {};
    if (!name.trim()) next.name = "Zone name can't be blank";
    if (!restOfWorld) {
      if (parsed.errors.length) next.countries = parsed.errors.join(". ");
      else if (!parsed.countries.length) next.countries = "Add at least one country or region";
    }
    setErrors(next);
    if (next.name || next.countries) return;
    const countries = restOfWorld ? [{ countryCode: null, restOfWorld: true, provinceCodes: [] }] : parsed.countries;
    start(async () => {
      const res = await saveZoneAction(handle, groupId, zone?.id ?? null, { name: name.trim(), countries });
      if (!res.ok) {
        // zod paths can be nested ("countries.0.provinceCodes"); show each under its top-level field
        const first = (key: string) => Object.entries(res.fieldErrors ?? {}).find(([k]) => k === key || k.startsWith(`${key}.`))?.[1][0];
        setErrors({ name: first("name"), countries: first("countries") });
        return void toast.error(res.error);
      }
      toast.success(zone ? "Zone saved" : "Zone added");
      onClose();
      router.refresh();
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{zone ? "Edit zone" : "Add zone"}</DialogTitle>
            <DialogDescription>Group the countries and regions that share the same shipping rates.</DialogDescription>
          </DialogHeader>
          <Field label="Zone name" htmlFor="zoneName" error={errors.name} help="Customers won't see this.">
            <Input id="zoneName" autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Europe, North America" />
          </Field>
          <div className="space-y-1">
            <label htmlFor="zoneRestOfWorld" className="flex items-center gap-2 text-[13px]">
              <Checkbox id="zoneRestOfWorld" checked={restOfWorld} onCheckedChange={(c) => setRestOfWorld(c === true)} />
              Rest of world
            </label>
            <p className="pl-6 text-xs text-[var(--p-text-subdued)]">Covers every country that isn&apos;t in another zone of this profile.</p>
          </div>
          {!restOfWorld && (
            <Field
              label="Countries"
              htmlFor="zoneCountries"
              error={errors.countries}
              help={
                <>
                  2-letter country codes separated by commas, like <code>DE, FR, IT</code>. To ship to only some states or provinces, add them after a colon on their own line, like <code>US:CA,NY</code>.
                </>
              }
            >
              <Textarea id="zoneCountries" rows={3} className="font-mono uppercase" value={text} onChange={(e) => setText(e.target.value)} placeholder={"DE, FR, IT\nUS:CA,NY"} spellCheck={false} />
            </Field>
          )}
          {!restOfWorld && parsed.countries.length > 0 && (
            <p className="-mt-2 text-xs">
              <span className="text-[var(--p-text-subdued)]">Includes: </span>
              {describeZoneCountries(parsed.countries, 12)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : zone ? "Save" : "Add zone"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
