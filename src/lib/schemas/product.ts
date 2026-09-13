import * as z from "zod";

/**
 * The full product state the editor submits (Shopify `productSet` style).
 * Money is integer minor units; the server reconciles options/values/variants.
 */
const trimmed = (max: number) => z.string().trim().max(max);
const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const productStatusSchema = z.enum(["ACTIVE", "DRAFT", "ARCHIVED"]);
export const inventoryPolicySchema = z.enum(["DENY", "CONTINUE"]);
export const weightUnitSchema = z.enum(["GRAMS", "KILOGRAMS", "OUNCES", "POUNDS"]);

export const optionInputSchema = z.object({
  id: z.string().optional(),
  name: trimmed(255).min(1, "Option name is required"),
  values: z
    .array(z.object({ id: z.string().optional(), name: trimmed(255).min(1) }))
    .min(1, "Add at least one value")
    .max(250),
});

export const variantInputSchema = z.object({
  id: z.string().optional(),
  optionValues: z.array(trimmed(255)).max(3),
  price: z.number().int().min(0).max(1_000_000_000),
  compareAtPrice: z.number().int().min(0).max(1_000_000_000).nullable(),
  unitCost: z.number().int().min(0).max(1_000_000_000).nullable(),
  sku: nullableTrimmed(255),
  barcode: nullableTrimmed(255),
  taxable: z.boolean(),
  inventoryPolicy: inventoryPolicySchema,
  tracked: z.boolean(),
  requiresShipping: z.boolean(),
  weightGrams: z.number().int().min(0).max(100_000_000),
  weightUnit: weightUnitSchema,
  mediaFileId: z.string().nullable(),
  inventory: z.array(z.object({ locationId: z.string(), available: z.number().int().min(-1_000_000).max(1_000_000_000) })).max(100),
});

export const productInputSchema = z.object({
  title: trimmed(255).min(1, "Title can't be blank"),
  handle: trimmed(255).default(""),
  descriptionHtml: z.string().max(200_000).default(""),
  status: productStatusSchema,
  vendor: trimmed(255).default(""),
  productType: trimmed(255).default(""),
  tags: z.array(trimmed(255).min(1)).max(250).default([]),
  seoTitle: nullableTrimmed(70),
  seoDescription: nullableTrimmed(320),
  templateSuffix: nullableTrimmed(100),
  options: z.array(optionInputSchema).max(3),
  variants: z.array(variantInputSchema).min(1).max(2048),
  mediaFileIds: z.array(z.string()).max(250),
  collectionIds: z.array(z.string()).max(250),
});

export type ProductInput = z.infer<typeof productInputSchema>;
export type VariantInput = z.infer<typeof variantInputSchema>;
export type OptionInputWithIds = z.infer<typeof optionInputSchema>;

export const WEIGHT_TO_GRAMS: Record<z.infer<typeof weightUnitSchema>, number> = {
  GRAMS: 1,
  KILOGRAMS: 1000,
  OUNCES: 28.349523125,
  POUNDS: 453.59237,
};

export function toGrams(value: number, unit: keyof typeof WEIGHT_TO_GRAMS) {
  return Math.round(value * WEIGHT_TO_GRAMS[unit]);
}

export function fromGrams(grams: number, unit: keyof typeof WEIGHT_TO_GRAMS) {
  const v = grams / WEIGHT_TO_GRAMS[unit];
  return Math.round(v * 1000) / 1000;
}

export const WEIGHT_UNIT_LABEL: Record<keyof typeof WEIGHT_TO_GRAMS, string> = { GRAMS: "g", KILOGRAMS: "kg", OUNCES: "oz", POUNDS: "lb" };
