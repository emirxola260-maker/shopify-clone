"use server";

import * as z from "zod";
import { AuthError, requireStore } from "@/server/session";
import { createProfile, deleteProfile, deleteRate, deleteZone, rateInputSchema, saveRate, saveZone, setProfileVariants, zoneInputSchema } from "@/server/modules/shipping";
import { getLocation, saveLocation } from "@/server/modules/locations";
import { fail, ok, parseInput, UserError, type ActionResult } from "@/lib/action";
import { isCountryCode, normalizeZoneCountries, rateProblem, type ProfileProduct } from "./format";
import { findProfile, profileNameTaken, rateExists, searchProfileProducts, setupGeneralProfile, updateCustomProfile, variantIdsForProducts, zoneExists } from "./queries";

const id = z.string().trim().min(1).max(100);
const profileSchema = z.object({
  name: z.string().trim().min(1, "Profile name can't be blank").max(100, "Use 100 characters or fewer"),
  locationIds: z.array(id).max(250).default([]),
});
const pickupSchema = z.object({
  enabled: z.boolean(),
  instructions: z.string().trim().max(500, "Use 500 characters or fewer").default(""),
});

/** A UserError that belongs to one form field, so the dialog can show it inline as well. */
class FieldError extends UserError {
  field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/**
 * guarded() plus what these dialogs need, so an action never crashes the page: a FieldError also
 * comes back as a field error (shown inline), an expired session gets a readable message instead of
 * the bare "UNAUTHENTICATED" code, and rows that changed underneath the form or ids/values the
 * database rejects become { ok: false } too.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof FieldError) return fail(e.message, { [e.field]: [e.message] });
    if (e instanceof AuthError) return fail(e.code === "UNAUTHENTICATED" ? "Your session has expired. Log in again to continue." : e.message);
    if (e instanceof Error && e.name === "UserError") return fail(e.message);
    const code = (e as { code?: unknown } | null)?.code;
    if (code === "P2002") return fail("That name is already in use");
    if (code === "P2025") return fail("This item no longer exists. Refresh the page and try again.");
    if (code === "P2020") return fail("One of the values is too large");
    if (e instanceof z.ZodError) return fail("Something about this request isn't valid. Refresh the page and try again.");
    throw e;
  }
}

export async function setupGeneralProfileAction(handle: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const profile = await setupGeneralProfile(store.id);
    return { id: profile.id };
  });
}

export async function createProfileAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(profileSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    if (await profileNameTaken(store.id, parsed.data.name)) throw new FieldError("name", `A profile named "${parsed.data.name}" already exists`);
    const profile = await createProfile(store.id, parsed.data.name, parsed.data.locationIds);
    return { id: profile.id };
  });
}

export async function updateProfileAction(handle: string, profileId: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(profileSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const profile = await findProfile(store.id, id.parse(profileId));
    if (!profile) throw new UserError("Profile not found");
    if (profile.isDefault) throw new UserError("The general profile ships from every active location");
    if (await profileNameTaken(store.id, parsed.data.name, profile.id)) throw new FieldError("name", `A profile named "${parsed.data.name}" already exists`);
    await updateCustomProfile(store.id, profile.id, parsed.data.name, parsed.data.locationIds);
  });
}

export async function deleteProfileAction(handle: string, profileId: string): Promise<ActionResult<void>> {
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await deleteProfile(store.id, id.parse(profileId));
  });
}

export async function saveZoneAction(handle: string, groupId: string, zoneId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(zoneInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  const countries = normalizeZoneCountries(parsed.data.countries);
  const invalid = countries.filter((c) => c.countryCode && !isCountryCode(c.countryCode)).map((c) => c.countryCode);
  if (invalid.length) return fail(`${invalid.join(", ")} ${invalid.length === 1 ? "isn't a valid country code" : "aren't valid country codes"}`, { countries: ["Use 2-letter ISO country codes"] });
  if (!countries.length) return fail("Add at least one country or region", { countries: ["Add at least one country or region"] });
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    if (zoneId && !(await zoneExists(store.id, id.parse(zoneId), id.parse(groupId)))) throw new UserError("Zone not found");
    const zone = await saveZone(store.id, id.parse(groupId), zoneId, { name: parsed.data.name, countries });
    return { id: zone.id };
  });
}

export async function deleteZoneAction(handle: string, zoneId: string): Promise<ActionResult<void>> {
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await deleteZone(store.id, id.parse(zoneId));
  });
}

export async function saveRateAction(handle: string, zoneId: string, rateId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(rateInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    // amounts must fit the 32-bit columns, and each condition's min can't exceed its max
    const problem = rateProblem(parsed.data, store.currencyCode);
    if (problem) throw new FieldError(problem.field, problem.message);
    if (rateId && !(await rateExists(store.id, id.parse(rateId), id.parse(zoneId)))) throw new UserError("Rate not found");
    const rate = await saveRate(store.id, id.parse(zoneId), rateId, parsed.data);
    return { id: rate.id };
  });
}

export async function deleteRateAction(handle: string, rateId: string): Promise<ActionResult<void>> {
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await deleteRate(store.id, id.parse(rateId));
  });
}

/** Local pickup lives on the location; resave it with its current fields and the new pickup settings. */
export async function setLocalPickupAction(handle: string, locationId: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(pickupSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const loc = await getLocation(store.id, id.parse(locationId));
    if (!loc) throw new UserError("Location not found");
    if (parsed.data.enabled && !loc.isActive) throw new UserError("Activate this location before offering local pickup");
    await saveLocation(store.id, loc.id, {
      name: loc.name,
      address1: loc.address1,
      address2: loc.address2,
      city: loc.city,
      provinceCode: loc.provinceCode,
      countryCode: loc.countryCode,
      zip: loc.zip,
      phone: loc.phone,
      fulfillsOnlineOrders: loc.fulfillsOnlineOrders,
      localPickupEnabled: parsed.data.enabled,
      localPickupInstructions: parsed.data.instructions || null,
    });
  });
}

export async function setProfileProductsAction(handle: string, profileId: string, productIds: string[]): Promise<ActionResult<void>> {
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const profile = await findProfile(store.id, id.parse(profileId));
    if (!profile) throw new UserError("Profile not found");
    if (profile.isDefault) throw new UserError("Products not in a custom profile already use the general profile");
    const variantIds = await variantIdsForProducts(store.id, z.array(id).max(250).parse(productIds));
    await setProfileVariants(store.id, profile.id, variantIds);
  });
}

export async function searchProfileProductsAction(handle: string, q: string): Promise<ActionResult<ProfileProduct[]>> {
  const parsed = parseInput(z.string().transform((s) => s.slice(0, 100)), q ?? "");
  if (!parsed.ok) return fail(parsed.error);
  return run(async () => {
    const { store } = await requireStore(handle, { settings: ["read"] });
    return searchProfileProducts(store.id, parsed.data);
  });
}
