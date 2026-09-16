import * as z from "zod";

/** What the theme editor may send: a template document of sections, and their blocks. */

const idField = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-zA-Z0-9_-]+$/, "Section ids are letters, numbers, - and _");

const settingsField = z.record(z.string().max(64), z.unknown()).default({});

const blockSchema = z.object({
  type: z.string().trim().min(1).max(64),
  settings: settingsField,
  disabled: z.boolean().optional(),
});

const sectionSchema = z.object({
  type: z.string().trim().min(1).max(64),
  settings: settingsField,
  blocks: z.record(idField, blockSchema).optional(),
  block_order: z.array(idField).max(50).optional(),
  disabled: z.boolean().optional(),
});

export const templateDataSchema = z.object({
  sections: z.record(idField, sectionSchema),
  order: z.array(idField).max(30),
});
export type TemplateDataInput = z.infer<typeof templateDataSchema>;

export const TEMPLATE_KINDS = ["INDEX", "PRODUCT", "COLLECTION", "LIST_COLLECTIONS", "PAGE", "BLOG", "ARTICLE", "CART", "SEARCH", "PASSWORD", "NOT_FOUND"] as const;
export const templateKindSchema = z.enum(TEMPLATE_KINDS);

/** What the editor is editing: one of the theme's templates, or the header/footer group. */
export const editorTargetSchema = z.union([
  z.object({ kind: z.literal("template"), template: templateKindSchema }),
  z.object({ kind: z.literal("group"), group: z.enum(["header", "footer"]) }),
]);
export type EditorTarget = z.infer<typeof editorTargetSchema>;

export const themeNameSchema = z.string().trim().min(1, "Name your theme").max(100, "Use 100 characters or fewer");
