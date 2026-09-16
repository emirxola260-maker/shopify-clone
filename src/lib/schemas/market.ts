import * as z from "zod";
import { COUNTRIES } from "@/lib/countries";
import { toHandle } from "@/lib/handle";
import { MAX_PRICE_ADJUSTMENT_BPS, MIN_PRICE_ADJUSTMENT_BPS } from "@/lib/commerce/markets";

/**
 * Shared by the Markets form and the service, so a rule is stated once. The percentage the merchant
 * types becomes basis points here; the exchange rate stays a decimal *string* all the way to the
 * Decimal(18,6) column, because a rate like 25000 (USD→VND) has no business going through a float.
 */

const COUNTRY_CODES = new Set(COUNTRIES.map((c) => c.code));

/** "1.085", "25000", ".5" — a positive rate with at most 6 decimals, the column's own precision. */
export const DISPLAY_RATE_ERROR = "Enter a rate like 1.085 (up to 6 decimals)";
export const displayRateSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/^(\d*),(\d+)$/, "$1.$2"))
  .refine((v) => /^(?:\d{1,12}(?:\.\d{1,6})?|\.\d{1,6})$/.test(v), DISPLAY_RATE_ERROR)
  .refine((v) => Number(v) > 0, "The rate has to be more than 0");

export const PRICE_ADJUSTMENT_ERROR = "Enter an adjustment between -90% and 100%";

const percentSchema = z
  .number({ error: PRICE_ADJUSTMENT_ERROR })
  .min(MIN_PRICE_ADJUSTMENT_BPS / 100, PRICE_ADJUSTMENT_ERROR)
  .max(MAX_PRICE_ADJUSTMENT_BPS / 100, PRICE_ADJUSTMENT_ERROR)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, "Use up to 2 decimals");

const marketFields = z.object({
  name: z.string().trim().min(1, "Name this market").max(60, "Use a shorter name"),
  countryCodes: z
    .array(z.string().trim().toUpperCase())
    .min(1, "Give this market at least one country")
    .max(COUNTRIES.length, "That is more countries than there are")
    .refine((codes) => codes.every((c) => COUNTRY_CODES.has(c)), "One of those countries isn't a country")
    .refine((codes) => new Set(codes).size === codes.length, "That country is listed twice"),
  status: z.enum(["ACTIVE", "DRAFT"]),
  priceAdjustmentPercent: percentSchema,
  /** null means "the store's own currency": nothing is converted and no rate is needed */
  displayCurrencyCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Use a 3-letter currency code")
    .nullish()
    .transform((v) => v || null),
  displayRate: displayRateSchema.nullish().transform((v) => v || null),
});

export const marketInputSchema = marketFields
  .check((ctx) => {
    const v = ctx.value;
    if (v.displayCurrencyCode && !v.displayRate) {
      ctx.issues.push({ code: "custom", path: ["displayRate"], message: `Set an exchange rate for ${v.displayCurrencyCode}`, input: v.displayRate });
    }
    if (!v.displayCurrencyCode && v.displayRate) {
      ctx.issues.push({ code: "custom", path: ["displayCurrencyCode"], message: "Choose the currency this rate is for", input: v.displayCurrencyCode });
    }
  })
  .transform((v) => ({
    name: v.name,
    handle: toHandle(v.name) || "market",
    countryCodes: v.countryCodes,
    status: v.status,
    priceAdjustmentBps: Math.round(v.priceAdjustmentPercent * 100),
    displayCurrencyCode: v.displayCurrencyCode,
    displayRate: v.displayRate,
  }));

export type MarketInput = z.infer<typeof marketInputSchema>;

export const marketIdSchema = z.string().trim().min(1).max(64);
export const marketStatusSchema = z.enum(["ACTIVE", "DRAFT"]);

/** bps back to the number the form shows: 1000 → 10, −250 → −2.5. */
export const bpsToPercent = (bps: number) => Math.round(bps) / 100;
