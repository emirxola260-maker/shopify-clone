"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteTaxOverride, deleteTaxRate, saveTaxOverride, saveTaxRate, taxOverrideInputSchema, taxRateInputSchema, updateTaxOptions } from "@/server/modules/taxes";
import { invalidate, tags } from "@/server/cache";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";
import { countryCodeProblem } from "./countries";
import { findOverrideClash, findRateNameClash } from "./queries";

// Local schemas (not exported: "use server" files export async functions only). They wrap the
// service schemas with merchant-facing messages; the service re-parses what we pass it.
const percentSchema = z
  .number({ error: "Enter a rate" })
  .min(0, "Rate can't be negative")
  .max(100, "Rate can't be more than 100%")
  .refine((v) => Math.abs(v * 10_000 - Math.round(v * 10_000)) < 1e-6, "Use up to 4 decimals");
// A real ISO code, not just any 2 characters: "UK" or "12" would save fine and then never match an address.
const countryCodeSchema = z
  .string({ error: "Enter a country code" })
  .trim()
  .toUpperCase()
  .check((ctx) => {
    const problem = countryCodeProblem(ctx.value);
    if (problem) ctx.issues.push({ code: "custom", message: problem, input: ctx.value });
  });
// The subdivision part only ("CA", not "US-CA"): the engine compares it with the address's province code.
const regionCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .max(10, "Use a region code of up to 10 characters")
  .regex(/^[A-Z0-9]*$/, "Use the region's code only, letters and digits, e.g. CA or ON")
  .nullish()
  .transform((v) => v || null);

const optionsSchema = z.object({ taxesIncluded: z.boolean(), taxShipping: z.boolean() });
const rateSchema = taxRateInputSchema.extend({ countryCode: countryCodeSchema, provinceCode: regionCodeSchema, percent: percentSchema });
const overrideSchema = taxOverrideInputSchema
  .extend({ isShipping: z.boolean(), countryCode: countryCodeSchema, provinceCode: regionCodeSchema, percent: percentSchema })
  // `when`: also report a missing collection while other fields are wrong, so one save shows every problem
  .refine((v) => v.isShipping || !!v.collectionId, { path: ["collectionId"], message: "Choose a collection", when: (p) => typeof p.value === "object" && p.value !== null });
const idSchema = z.string().min(1).max(64);

const where = (d: { countryCode: string; provinceCode: string | null }) => (d.provinceCode ? `${d.countryCode}-${d.provinceCode}` : d.countryCode);

/** Prisma error code of a known request error (P2025 record not found, P2002 unique violation), else null. */
function prismaCode(e: unknown) {
  return e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : null;
}

export async function saveTaxOptionsAction(handle: string, raw: unknown): Promise<ActionResult<void>> {
  const parsed = parseInput(optionsSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await updateTaxOptions(store.id, parsed.data);
  });
}

export async function saveTaxRateAction(handle: string, rateId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  if (rateId !== null && !idSchema.safeParse(rateId).success) return fail("Tax rate not found");
  const parsed = parseInput(rateSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const clash = await findRateNameClash(store.id, rateId, parsed.data);
    if (clash) throw new UserError(`${clash.title} already exists for ${where(parsed.data)}`);
    try {
      const rate = await saveTaxRate(store.id, rateId, parsed.data);
      invalidate(tags.store(store.id));
      return { id: rate.id };
    } catch (e) {
      const code = prismaCode(e);
      if (code === "P2025") throw new UserError("This tax rate no longer exists. Refresh the page and try again.");
      if (code === "P2002") throw new UserError(`${parsed.data.title} already exists for this country or region`);
      throw e;
    }
  });
}

export async function deleteTaxRateAction(handle: string, rateId: string): Promise<ActionResult<void>> {
  if (!idSchema.safeParse(rateId).success) return fail("Tax rate not found");
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await deleteTaxRate(store.id, rateId);
    invalidate(tags.store(store.id));
  });
}

export async function saveTaxOverrideAction(handle: string, overrideId: string | null, raw: unknown): Promise<ActionResult<{ id: string }>> {
  if (overrideId !== null && !idSchema.safeParse(overrideId).success) return fail("Tax override not found");
  const parsed = parseInput(overrideSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    const clash = await findOverrideClash(store.id, overrideId, { ...parsed.data, collectionId: parsed.data.isShipping ? null : parsed.data.collectionId });
    if (clash) throw new UserError(`${clash.collection?.title ?? "Shipping"} already has an override for ${where(parsed.data)}. Edit that one instead.`);
    try {
      const override = await saveTaxOverride(store.id, overrideId, parsed.data);
      invalidate(tags.store(store.id));
      return { id: override.id };
    } catch (e) {
      if (prismaCode(e) === "P2025") throw new UserError("This override no longer exists. Refresh the page and try again.");
      throw e;
    }
  });
}

export async function deleteTaxOverrideAction(handle: string, overrideId: string): Promise<ActionResult<void>> {
  if (!idSchema.safeParse(overrideId).success) return fail("Tax override not found");
  return guarded(async () => {
    const { store } = await requireStore(handle, { settings: ["write"] });
    await deleteTaxOverride(store.id, overrideId);
    invalidate(tags.store(store.id));
  });
}
