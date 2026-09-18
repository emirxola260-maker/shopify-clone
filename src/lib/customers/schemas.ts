/**
 * Input schemas for customer admin writes (shared by server actions and the service; pure, so the
 * client can use the types). Addresses are validated on the server with addressInputSchema from the
 * orders module.
 */
import * as z from "zod";
import { SEGMENT_QUERY_MAX_LENGTH } from "./segment-query";

export const EMAIL_MARKETING_STATES = ["SUBSCRIBED", "NOT_SUBSCRIBED", "PENDING", "UNSUBSCRIBED"] as const;
export type EditableMarketingState = (typeof EMAIL_MARKETING_STATES)[number];
export const MARKETING_OPT_IN_LEVELS = ["SINGLE_OPT_IN", "CONFIRMED_OPT_IN", "UNKNOWN"] as const;
export type MarketingOptInLevel = (typeof MARKETING_OPT_IN_LEVELS)[number];

export const NOTE_MAX = 5000;
export const COMMENT_MAX = 2000;
export const TAGS_MAX = 250;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * "+1 (555) 010-2030" → "+15550102030". Spaces, dots, dashes and parentheses are dropped; what is
 * left must be 6–15 digits with an optional leading "+". null for a blank value, undefined when the
 * text isn't a phone number. Phones are stored in this form so uniqueness ignores formatting.
 */
export function normalizePhone(raw: string): string | null | undefined {
  const compact = raw.trim().replace(/[\s().-]/g, "");
  if (!compact) return null;
  return /^\+?\d{6,15}$/.test(compact) ? compact : undefined;
}

/**
 * "  Ada@Example.COM " → "ada@example.com"; null for a blank value.
 *
 * The one way an address becomes a stored value. A store holds one customer per address whatever
 * case it was typed in, and that is enforced by a unique index over `lower("email")`
 * (`Customer_storeId_email_lower_key`) — so a writer that skips the fold does not find the customer
 * who is already there, it trips the index. Every writer goes through this: the zod field below
 * (the admin forms and the Admin API), and findOrCreateCustomer at checkout.
 *
 * Lookups compare the folded value for the same reason, and never Prisma's `mode: "insensitive"`,
 * which compiles to ILIKE — `_` and `%` are ordinary characters in an address, not wildcards.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase();
  return email ? email : null;
}

/** Drop blank and case-insensitive duplicate tags, keeping the first spelling. */
export function dedupeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export const tagSchema = z.string().trim().min(1, "Tags can't be blank").max(255, "Tags can be at most 255 characters").refine((t) => !t.includes(","), "Tags can't contain commas");

const firstName = z.string().trim().max(100, "First name can be at most 100 characters").transform((v) => v || null);
const lastName = z.string().trim().max(100, "Last name can be at most 100 characters").transform((v) => v || null);
const email = z
  .string()
  .trim()
  .max(254, "Email can be at most 254 characters")
  .transform(normalizeEmail)
  .refine((v) => !v || EMAIL_RE.test(v), "Enter a valid email address");
const phone = z
  .string()
  .max(40, "Phone can be at most 40 characters")
  .refine((v) => normalizePhone(v) !== undefined, "Enter a valid phone number, like +1 555 010 2030")
  .transform((v) => normalizePhone(v) ?? null);
const note = z
  .string()
  .max(NOTE_MAX, `Notes can be at most ${NOTE_MAX} characters`)
  .transform((v) => (v.trim() ? v.trim() : null));
const tags = z.array(tagSchema).max(TAGS_MAX, `A customer can have at most ${TAGS_MAX} tags`).transform(dedupeTags);

/** Every editable field is optional: only the keys sent are changed. */
export const customerUpdateSchema = z.object({ firstName, lastName, email, phone, note, tags, taxExempt: z.boolean() }).partial();
export type CustomerUpdateInput = z.infer<typeof customerUpdateSchema>;

/** New customer page. `address` is checked by the service (addressInputSchema); null for none. */
export const customerCreateSchema = z.object({
  firstName,
  lastName,
  email,
  phone,
  note,
  tags,
  taxExempt: z.boolean(),
  acceptsMarketing: z.boolean(),
  address: z.record(z.string(), z.unknown()).nullable(),
});
export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;

export const marketingConsentSchema = z.object({
  state: z.enum(EMAIL_MARKETING_STATES, "Choose an email subscription status"),
  optInLevel: z.enum(MARKETING_OPT_IN_LEVELS, "Choose an opt-in level"),
});
export type MarketingConsentInput = z.infer<typeof marketingConsentSchema>;

export const segmentInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a segment name").max(100, "Segment names can be at most 100 characters"),
  query: z.string().max(SEGMENT_QUERY_MAX_LENGTH, `Queries can be at most ${SEGMENT_QUERY_MAX_LENGTH} characters`),
});
export type SegmentInput = z.infer<typeof segmentInputSchema>;

/** Address form as the admin dialogs send it (strings; blanks allowed until the server validates). */
export type AddressFormValue = {
  firstName: string;
  lastName: string;
  company: string;
  address1: string;
  address2: string;
  city: string;
  provinceCode: string;
  countryCode: string;
  zip: string;
  phone: string;
};

export const emptyAddressForm = (countryCode = ""): AddressFormValue => ({ firstName: "", lastName: "", company: "", address1: "", address2: "", city: "", provinceCode: "", countryCode, zip: "", phone: "" });

/** True when nothing but the country was filled in (the new customer form treats that as "no address"). */
export function isBlankAddress(a: AddressFormValue) {
  return (Object.keys(a) as (keyof AddressFormValue)[]).every((k) => k === "countryCode" || !a[k].trim());
}
