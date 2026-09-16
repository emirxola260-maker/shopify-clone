import * as z from "zod";

/** Online Store › Preferences: home page listing, social image, and the password page. */
export const preferencesInputSchema = z.object({
  seoTitle: z
    .string()
    .trim()
    .max(70, "Search engine titles are cut off after about 70 characters")
    .nullish()
    .transform((v) => v || null),
  seoDescription: z
    .string()
    .trim()
    .max(320, "Search engine descriptions are cut off after about 320 characters")
    .nullish()
    .transform((v) => v || null),
  socialImageFileId: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => v || null),
  passwordEnabled: z.boolean().default(false),
  /** Only sent when the merchant types a new one; empty means "keep the one you have". */
  password: z
    .string()
    .max(72)
    .nullish()
    .transform((v) => v?.trim() || null)
    .refine((v) => v === null || v.length >= 4, "Use at least 4 characters"),
  storefrontPasswordMessage: z
    .string()
    .trim()
    .max(1000, "Use 1000 characters or fewer")
    .nullish()
    .transform((v) => v || null),
});
export type PreferencesInput = z.infer<typeof preferencesInputSchema>;

export const storefrontPasswordSchema = z.object({ password: z.string().min(1, "Enter the password").max(72) });
