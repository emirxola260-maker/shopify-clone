import * as z from "zod";

/**
 * Checkout settings live in two places on the Store row:
 *   - Store.checkoutSettings (JSON): the keys of `CheckoutSettings` below
 *   - dedicated columns: abandonedCheckoutEmailEnabled, abandonedCheckoutDelayMinutes, customerAccounts
 *
 * This module is intentionally framework-free (no "use server", no server-only imports) so the
 * admin form, the save action and the storefront checkout can all share one definition.
 * Read stored JSON with `readCheckoutSettings`, which never throws and fills in defaults.
 */

export const FIELD_REQUIREMENTS = ["hidden", "optional", "required"] as const;
export type FieldRequirement = (typeof FIELD_REQUIREMENTS)[number];

export const NAME_REQUIREMENTS = ["lastOnly", "firstAndLast"] as const;
export type NameRequirement = (typeof NAME_REQUIREMENTS)[number];

export const CUSTOMER_ACCOUNTS_SETTINGS = ["DISABLED", "OPTIONAL", "REQUIRED"] as const;
export type CustomerAccountsSetting = (typeof CUSTOMER_ACCOUNTS_SETTINGS)[number];

export const ABANDONED_CHECKOUT_DELAY_MINUTES = [60, 360, 600, 1440] as const;
export type AbandonedCheckoutDelay = (typeof ABANDONED_CHECKOUT_DELAY_MINUTES)[number];
export const RECOMMENDED_ABANDONED_CHECKOUT_DELAY: AbandonedCheckoutDelay = 600;

export const MAX_STAFF_NOTIFICATION_EMAILS = 20;

/** Keys written by earlier versions of the data model; superseded by company/address2/phone. */
export const LEGACY_CHECKOUT_SETTING_KEYS = ["requirePhone", "showCompany", "showAddress2"] as const;

/** One staff recipient: trimmed, lower-cased, a valid address. */
export const staffEmailSchema = z.string().trim().toLowerCase().max(254, "Email is too long").pipe(z.email("Enter a valid email address"));

const fieldRequirementSchema = z.enum(FIELD_REQUIREMENTS);
const nameRequirementSchema = z.enum(NAME_REQUIREMENTS);

/** The JSON stored in Store.checkoutSettings. */
export const checkoutSettingsSchema = z.object({
  nameRequirement: nameRequirementSchema,
  company: fieldRequirementSchema,
  address2: fieldRequirementSchema,
  phone: fieldRequirementSchema,
  marketingSignupEnabled: z.boolean(),
  marketingConsentPrechecked: z.boolean(),
  holdUnpaidFulfillment: z.boolean(),
  staffNotificationEmails: z
    .array(staffEmailSchema)
    .max(MAX_STAFF_NOTIFICATION_EMAILS, `Add up to ${MAX_STAFF_NOTIFICATION_EMAILS} recipients`)
    .refine((list) => new Set(list).size === list.length, "Each recipient can only be added once"),
});
export type CheckoutSettings = z.infer<typeof checkoutSettingsSchema>;

/** Everything the Settings › Checkout page edits: the JSON settings plus the Store columns. */
export const checkoutSettingsFormSchema = checkoutSettingsSchema.extend({
  abandonedCheckoutEmailEnabled: z.boolean(),
  abandonedCheckoutDelayMinutes: z.literal(ABANDONED_CHECKOUT_DELAY_MINUTES, "Choose when to send the email"),
  customerAccounts: z.enum(CUSTOMER_ACCOUNTS_SETTINGS),
});
export type CheckoutSettingsForm = z.infer<typeof checkoutSettingsFormSchema>;

export const DEFAULT_CHECKOUT_SETTINGS: Readonly<CheckoutSettings> = Object.freeze({
  nameRequirement: "lastOnly",
  company: "hidden",
  address2: "optional",
  phone: "optional",
  marketingSignupEnabled: true,
  marketingConsentPrechecked: false,
  holdUnpaidFulfillment: false,
  staffNotificationEmails: [],
});

function pick<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fallback;
}

/** Map an old boolean flag onto a field requirement, if it was stored. */
function fromLegacyFlag(flag: unknown, whenTrue: FieldRequirement, whenFalse: FieldRequirement): FieldRequirement | undefined {
  return typeof flag === "boolean" ? (flag ? whenTrue : whenFalse) : undefined;
}

/**
 * Typed checkout settings from whatever is stored in Store.checkoutSettings.
 * Pure and total: unknown keys are ignored, invalid values fall back to their default
 * one field at a time, and invalid or duplicate recipient emails are dropped.
 */
export function readCheckoutSettings(json: unknown): CheckoutSettings {
  const raw = json !== null && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  const d = DEFAULT_CHECKOUT_SETTINGS;

  const emails: string[] = [];
  if (Array.isArray(raw.staffNotificationEmails)) {
    for (const entry of raw.staffNotificationEmails) {
      const parsed = staffEmailSchema.safeParse(entry);
      if (parsed.success && !emails.includes(parsed.data) && emails.length < MAX_STAFF_NOTIFICATION_EMAILS) emails.push(parsed.data);
    }
  }

  const marketingSignupEnabled = pick(z.boolean(), raw.marketingSignupEnabled, d.marketingSignupEnabled);
  return {
    nameRequirement: pick(nameRequirementSchema, raw.nameRequirement, d.nameRequirement),
    company: pick(fieldRequirementSchema, raw.company, fromLegacyFlag(raw.showCompany, "optional", "hidden") ?? d.company),
    address2: pick(fieldRequirementSchema, raw.address2, fromLegacyFlag(raw.showAddress2, "optional", "hidden") ?? d.address2),
    phone: pick(fieldRequirementSchema, raw.phone, fromLegacyFlag(raw.requirePhone, "required", "optional") ?? d.phone),
    marketingSignupEnabled,
    // preselecting only means something when the sign-up option is shown
    marketingConsentPrechecked: marketingSignupEnabled && pick(z.boolean(), raw.marketingConsentPrechecked, d.marketingConsentPrechecked),
    holdUnpaidFulfillment: pick(z.boolean(), raw.holdUnpaidFulfillment, d.holdUnpaidFulfillment),
    staffNotificationEmails: emails,
  };
}

/** Snap a stored delay to the closest option the admin offers. */
export function normalizeAbandonedCheckoutDelay(minutes: number): AbandonedCheckoutDelay {
  if (!Number.isFinite(minutes)) return RECOMMENDED_ABANDONED_CHECKOUT_DELAY;
  return ABANDONED_CHECKOUT_DELAY_MINUTES.reduce((best, option) => (Math.abs(option - minutes) < Math.abs(best - minutes) ? option : best));
}

// ── UI copy shared by the admin form (kept here so labels and values stay in sync) ──

export const NAME_REQUIREMENT_OPTIONS: readonly { value: NameRequirement; label: string }[] = [
  { value: "lastOnly", label: "Require last name only" },
  { value: "firstAndLast", label: "Require first and last name" },
];

export const FIELD_REQUIREMENT_OPTIONS: readonly { value: FieldRequirement; label: string }[] = [
  { value: "hidden", label: "Hidden" },
  { value: "optional", label: "Optional" },
  { value: "required", label: "Required" },
];

export const ABANDONED_CHECKOUT_DELAY_OPTIONS: readonly { value: AbandonedCheckoutDelay; label: string }[] = [
  { value: 60, label: "1 hour" },
  { value: 360, label: "6 hours" },
  { value: 600, label: "10 hours (recommended)" },
  { value: 1440, label: "24 hours" },
];

export const CUSTOMER_ACCOUNTS_OPTIONS: readonly { value: CustomerAccountsSetting; label: string; help: string }[] = [
  { value: "DISABLED", label: "Don't use accounts", help: "Everyone checks out as a guest, and the sign-in link is hidden on your online store." },
  { value: "OPTIONAL", label: "Accounts are optional", help: "Customers can check out as guests, or sign in to reuse saved addresses and see past orders." },
  { value: "REQUIRED", label: "Accounts are required", help: "Customers have to sign in with a one-time email code before they can check out." },
];
