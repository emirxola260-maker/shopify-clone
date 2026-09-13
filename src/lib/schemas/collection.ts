import * as z from "zod";

export const ruleColumnSchema = z.enum([
  "IS_PRICE_REDUCED",
  "PRODUCT_CATEGORY_ID",
  "PRODUCT_METAFIELD_DEFINITION",
  "TAG",
  "TITLE",
  "TYPE",
  "VARIANT_COMPARE_AT_PRICE",
  "VARIANT_INVENTORY",
  "VARIANT_METAFIELD_DEFINITION",
  "VARIANT_PRICE",
  "VARIANT_TITLE",
  "VARIANT_WEIGHT",
  "VENDOR",
]);

export const ruleRelationSchema = z.enum([
  "CONTAINS",
  "ENDS_WITH",
  "EQUALS",
  "GREATER_THAN",
  "IS_NOT_SET",
  "IS_SET",
  "LESS_THAN",
  "NOT_CONTAINS",
  "NOT_EQUALS",
  "STARTS_WITH",
]);

export const collectionSortOrderSchema = z.enum(["ALPHA_ASC", "ALPHA_DESC", "BEST_SELLING", "CREATED", "CREATED_DESC", "MANUAL", "PRICE_ASC", "PRICE_DESC"]);

export const SORT_ORDER_LABELS: Record<z.infer<typeof collectionSortOrderSchema>, string> = {
  BEST_SELLING: "Best selling",
  ALPHA_ASC: "Product title A–Z",
  ALPHA_DESC: "Product title Z–A",
  PRICE_DESC: "Highest price",
  PRICE_ASC: "Lowest price",
  CREATED_DESC: "Newest",
  CREATED: "Oldest",
  MANUAL: "Manually",
};

export const collectionInputSchema = z
  .object({
    title: z.string().trim().min(1, "Title can't be blank").max(255),
    handle: z.string().trim().max(255).default(""),
    descriptionHtml: z.string().max(100_000).default(""),
    imageFileId: z.string().nullable().default(null),
    sortOrder: collectionSortOrderSchema.default("BEST_SELLING"),
    templateSuffix: z.string().trim().max(100).nullish().transform((v) => v || null),
    seoTitle: z.string().trim().max(70).nullish().transform((v) => v || null),
    seoDescription: z.string().trim().max(320).nullish().transform((v) => v || null),
    published: z.boolean().default(true),
    type: z.enum(["CUSTOM", "SMART"]),
    appliedDisjunctively: z.boolean().default(false),
    rules: z
      .array(z.object({ column: ruleColumnSchema, relation: ruleRelationSchema, condition: z.string().trim().max(255) }))
      .max(60)
      .default([]),
    productIds: z.array(z.string()).max(5000).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.type === "SMART" && v.rules.length === 0) ctx.addIssue({ code: "custom", path: ["rules"], message: "Add at least one condition" });
    if (v.type === "SMART" && v.sortOrder === "MANUAL") ctx.addIssue({ code: "custom", path: ["sortOrder"], message: "Automated collections can't be sorted manually" });
  });

export type CollectionInput = z.infer<typeof collectionInputSchema>;
