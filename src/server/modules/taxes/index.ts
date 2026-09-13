import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";

export async function getTaxSettings(storeId: string) {
  const [store, rates, overrides, collections] = await Promise.all([
    db.store.findUniqueOrThrow({ where: { id: storeId }, select: { taxesIncluded: true, taxShipping: true, countryCode: true } }),
    db.taxRate.findMany({ where: { storeId }, orderBy: [{ countryCode: "asc" }, { provinceCode: "asc" }, { position: "asc" }] }),
    db.taxOverride.findMany({ where: { storeId }, include: { collection: { select: { id: true, title: true } } }, orderBy: [{ countryCode: "asc" }] }),
    db.collection.findMany({ where: { storeId }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  return { ...store, rates, overrides, collections };
}

export async function updateTaxOptions(storeId: string, input: { taxesIncluded: boolean; taxShipping: boolean }) {
  await db.store.update({ where: { id: storeId }, data: { taxesIncluded: input.taxesIncluded, taxShipping: input.taxShipping } });
  invalidate(tags.store(storeId), tags.products(storeId));
}

/** Rates are entered as a percentage with up to 4 decimals and stored as parts-per-million. */
export const percentToPpm = (percent: number) => Math.round(percent * 10_000);
export const ppmToPercent = (ppm: number) => Math.round(ppm) / 10_000;

export const taxRateInputSchema = z.object({
  countryCode: z.string().trim().length(2, "Use a 2-letter country code").toUpperCase(),
  provinceCode: z.string().trim().max(10).toUpperCase().nullish().transform((v) => v || null),
  title: z.string().trim().min(1, "Name the tax (e.g. VAT)").max(50),
  percent: z.number().min(0).max(100),
});

export async function saveTaxRate(storeId: string, rateId: string | null, raw: unknown) {
  const input = taxRateInputSchema.parse(raw);
  const data = { countryCode: input.countryCode, provinceCode: input.provinceCode, title: input.title, ratePpm: percentToPpm(input.percent) };
  const clash = await db.taxRate.findFirst({ where: { storeId, countryCode: data.countryCode, provinceCode: data.provinceCode, title: data.title, ...(rateId ? { id: { not: rateId } } : {}) } });
  if (clash) throw new UserError(`${data.title} already exists for ${data.countryCode}${data.provinceCode ? `-${data.provinceCode}` : ""}`);
  return rateId ? db.taxRate.update({ where: { id: rateId, storeId }, data }) : db.taxRate.create({ data: { storeId, ...data } });
}

export async function deleteTaxRate(storeId: string, rateId: string) {
  await db.taxRate.deleteMany({ where: { id: rateId, storeId } });
}

export const taxOverrideInputSchema = z.object({
  collectionId: z.string().nullish().transform((v) => v || null),
  isShipping: z.boolean().default(false),
  countryCode: z.string().trim().length(2).toUpperCase(),
  provinceCode: z.string().trim().max(10).toUpperCase().nullish().transform((v) => v || null),
  percent: z.number().min(0).max(100),
});

export async function saveTaxOverride(storeId: string, overrideId: string | null, raw: unknown) {
  const input = taxOverrideInputSchema.parse(raw);
  if (!input.isShipping && !input.collectionId) throw new UserError("Choose a collection or shipping");
  if (input.collectionId && !(await db.collection.findFirst({ where: { id: input.collectionId, storeId } }))) throw new UserError("Collection not found");
  const data = { collectionId: input.isShipping ? null : input.collectionId, isShipping: input.isShipping, countryCode: input.countryCode, provinceCode: input.provinceCode, ratePpm: percentToPpm(input.percent) };
  return overrideId ? db.taxOverride.update({ where: { id: overrideId, storeId }, data }) : db.taxOverride.create({ data: { storeId, ...data } });
}

export async function deleteTaxOverride(storeId: string, overrideId: string) {
  await db.taxOverride.deleteMany({ where: { id: overrideId, storeId } });
}
