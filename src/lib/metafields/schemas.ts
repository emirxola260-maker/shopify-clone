import * as z from "zod";
import { fieldKeyError, keyError, namespaceError, typeHandleError } from "./identifiers";
import { isValidTypeName } from "./types";
import { isValidationName, type ValidationEntry } from "./validations";

/** Input shapes of the custom-data server actions (zod-parsed before any service call). */

const identifier = (check: (v: string) => string | null) =>
  z
    .string()
    .trim()
    .max(64)
    .superRefine((v, ctx) => {
      const error = check(v);
      if (error) ctx.addIssue({ code: "custom", message: error });
    });

export const validationsSchema = z
  .array(z.object({ name: z.string(), value: z.string().max(20_000) }))
  .max(20)
  .transform((list) => list.filter((v): v is ValidationEntry => isValidationName(v.name) && v.value.trim() !== ""))
  .default([]);

const typeName = z.string().trim().max(80).refine(isValidTypeName, "Choose a type");

const description = z
  .string()
  .trim()
  .max(1000, "Descriptions can be at most 1000 characters")
  .nullish()
  .transform((v) => v || null);

export const definitionInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255, "Names can be at most 255 characters"),
  namespace: identifier(namespaceError),
  key: identifier(keyError),
  description,
  type: typeName,
  validations: validationsSchema,
  storefrontAccess: z.boolean().default(true),
  pinned: z.boolean().default(false),
});
export type DefinitionInput = z.infer<typeof definitionInputSchema>;

export const metafieldValuesSchema = z
  .array(
    z.object({
      namespace: z.string().trim().max(64),
      key: z.string().trim().max(64),
      value: z.string().max(200_000),
    }),
  )
  .max(100);
export type MetafieldValueInput = z.infer<typeof metafieldValuesSchema>[number];

export const metaobjectFieldInputSchema = z.object({
  key: identifier(fieldKeyError),
  name: z.string().trim().min(1, "Field name is required").max(255),
  description,
  type: typeName,
  required: z.boolean().default(false),
  validations: validationsSchema,
});
export type MetaobjectFieldInput = z.infer<typeof metaobjectFieldInputSchema>;

export const metaobjectDefinitionInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255, "Names can be at most 255 characters"),
  type: identifier(typeHandleError),
  description,
  displayNameKey: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => v || null),
  fields: z.array(metaobjectFieldInputSchema).min(1, "Add at least one field").max(40, "A definition can have at most 40 fields"),
});
export type MetaobjectDefinitionInput = z.infer<typeof metaobjectDefinitionInputSchema>;

export const metaobjectEntryInputSchema = z.object({
  handle: z.string().trim().max(255).default(""),
  publishStatus: z.enum(["ACTIVE", "DRAFT"]).default("ACTIVE"),
  fields: z.record(z.string().max(64), z.string().max(200_000)).default({}),
});
export type MetaobjectEntryInput = z.infer<typeof metaobjectEntryInputSchema>;
