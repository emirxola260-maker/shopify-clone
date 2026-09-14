"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { updateStoreSettings } from "@/server/modules/stores";
import { saveLocation, setDefaultLocation, setLocationActive } from "@/server/modules/locations";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";

// not exported: a "use server" module may only export async functions
const generalSchema = z.object({
  name: z.string().trim().min(1, "Store name can't be blank").max(80),
  contactEmail: z.email("Enter a valid email").or(z.literal("")).transform((v) => v || null),
  phone: z.string().trim().max(30).transform((v) => v || null),
  description: z.string().trim().max(320).transform((v) => v || null),
  ianaTimezone: z.string().trim().min(1).max(64),
  unitSystem: z.enum(["METRIC_SYSTEM", "IMPERIAL_SYSTEM"]),
  weightUnit: z.enum(["GRAMS", "KILOGRAMS", "OUNCES", "POUNDS"]),
  orderNumberFormatPrefix: z.string().max(20),
  orderNumberFormatSuffix: z.string().max(20),
  address1: z.string().trim().max(255).transform((v) => v || null),
  city: z.string().trim().max(100).transform((v) => v || null),
  zip: z.string().trim().max(20).transform((v) => v || null),
  countryCode: z.string().trim().length(2).toUpperCase(),
});

export async function saveGeneralSettingsAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(generalSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await updateStoreSettings(store.id, parsed.data);
    invalidate(tags.theme(store.id));
  });
}

export async function saveLocationAction(handle: string, locationId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const loc = await saveLocation(store.id, locationId, raw);
    return { id: loc.id };
  });
}

export async function setDefaultLocationAction(handle: string, locationId: string): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await setDefaultLocation(store.id, locationId);
  });
}

export async function setLocationActiveAction(handle: string, locationId: string, active: boolean): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await setLocationActive(store.id, locationId, active);
  });
}
