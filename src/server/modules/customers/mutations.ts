import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { COUNTRIES } from "@/lib/countries";
import { provinceLabel, provinceName, provincesFor } from "@/lib/provinces";
import { addressInputSchema, type AddressInput } from "@/server/modules/orders/core";
import { customerDisplayName, joinWords, locationLabel } from "@/lib/customers/format";
import { COMMENT_MAX, dedupeTags, normalizeEmail, TAGS_MAX, type CustomerCreateInput, type CustomerUpdateInput, type MarketingConsentInput } from "@/lib/customers/schemas";
import { CustomerFieldError, logCustomerEvent, uniqueViolationField } from "./events";
import { applyMarketingConsent, consentLabel, type MarketingConsentOrigin } from "./consent";
import type { ActorInput } from "@/server/modules/staff/actor";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { customerPayload, deletePayload } from "@/server/modules/webhooks/payloads";
import { deleteOwnerMetafields } from "@/server/modules/metafields/owners";
import { NOTIFICATIONS } from "@/server/modules/notifications/catalog";
import { invalidateReviews, redactReviewsOf } from "@/server/modules/reviews";

/*
 * Customer writes. Every function takes the store id (the caller checked membership and the
 * customers:write permission), scopes each read and write to that store, and records what changed
 * on the customer's timeline with the acting staff member.
 */

type Tx = Prisma.TransactionClient;

const TX = { timeout: 30_000, maxWait: 10_000 };
const MAX_ADDRESSES = 100;
const EMAIL_TAKEN = "A customer with this email already exists";
const PHONE_TAKEN = "A customer with this phone number already exists";
const NEEDS_IDENTITY = "Add a name, email or phone number";
const COUNTRY_CODES = new Set(COUNTRIES.map((c) => c.code));

/** Lock the customer row for the rest of the transaction (serializes concurrent edits). */
async function lockCustomer(tx: Tx, storeId: string, customerId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Customer" WHERE "id" = ${customerId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) throw new UserError("Customer not found");
}

/**
 * What a write is refused with once `redactCustomer` has emptied the row.
 *
 * Consent already refuses (`updateMarketingConsent` returns `{ changed: false }`), and the same has
 * to hold for the details consent is about: typed back in, they would leave a customer with an email,
 * an address, an order history and a REDACTED badge — and no way to redact again, because the menu
 * item is spent. The row is deliberately still usable for the store's own bookkeeping about it (tags,
 * the tax exemption, comments); it is the person's details that do not come back.
 */
const REDACTED_REFUSAL = "This customer's personal data was redacted, so their contact details and addresses can't be filled in again.";

/** Refuse a write that would put personal details back on a redacted customer. Call it under the lock. */
async function assertNotRedacted(tx: Tx, storeId: string, customerId: string) {
  const row = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { emailMarketingState: true } });
  if (row?.emailMarketingState === "REDACTED") throw new UserError(REDACTED_REFUSAL);
}

/**
 * Emails (case-insensitive) and phones are unique per store.
 *
 * The email side compares `lower("email")` in SQL rather than Prisma's `mode: "insensitive"`, which
 * compiles to ILIKE: an address is allowed to contain `_` and `%`, and under ILIKE those would be
 * wildcards matching a customer who is not this one. It is the same expression the unique index
 * behind it is built on (`Customer_storeId_email_lower_key`), so the pre-check and the constraint
 * can never disagree about what a duplicate is.
 */
async function assertUniqueContact(tx: Tx, storeId: string, contact: { email?: string | null; phone?: string | null }, exceptId: string | null) {
  const notSelf = exceptId ? { id: { not: exceptId } } : {};
  const email = normalizeEmail(contact.email);
  if (email) {
    const clash = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Customer" WHERE "storeId" = ${storeId} AND lower("email") = ${email} AND "id" <> ${exceptId ?? ""} LIMIT 1`;
    if (clash[0]) throw new CustomerFieldError("email", EMAIL_TAKEN);
  }
  if (contact.phone) {
    const clash = await tx.customer.findFirst({ where: { storeId, phone: contact.phone, ...notSelf }, select: { id: true } });
    if (clash) throw new CustomerFieldError("phone", PHONE_TAKEN);
  }
}

/** A concurrent write can still hit the unique indexes: report it on the field, like the pre-check does. */
async function withUniqueErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const field = uniqueViolationField(e);
    if (field) throw new CustomerFieldError(field, field === "email" ? EMAIL_TAKEN : PHONE_TAKEN);
    throw e;
  }
}

/**
 * Validate an admin address form with the orders address schema. The form sends the region in
 * `provinceCode`: a subdivision code for countries with a list (US, CA, AU), free text elsewhere.
 * Field errors are reported as `${prefix}${field}`.
 */
export function parseCustomerAddress(raw: unknown, prefix = ""): AddressInput {
  const form = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const countryCode = typeof form.countryCode === "string" ? form.countryCode.trim().toUpperCase() : "";
  const region = typeof form.provinceCode === "string" ? form.provinceCode.trim() : "";
  const list = provincesFor(countryCode);
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[`${prefix}${field}`] ??= []).push(message);

  const parsed = addressInputSchema.safeParse({
    ...form,
    countryCode,
    provinceCode: list ? region : null,
    province: list ? null : region || null,
    country: null,
  });
  if (!parsed.success) for (const issue of parsed.error.issues) add(String(issue.path[0] ?? "address"), issue.message);
  if (countryCode && !COUNTRY_CODES.has(countryCode)) add("countryCode", "Choose a country");
  if (list && !provinceName(countryCode, region)) add("provinceCode", `Choose a ${provinceLabel(countryCode).toLowerCase()}`);
  if (!list && region.length > 100) add("provinceCode", "Region can be at most 100 characters");
  if (Object.keys(errors).length || !parsed.success) throw new CustomerFieldError(errors);

  const a = parsed.data;
  return { ...a, country: COUNTRIES.find((c) => c.code === a.countryCode)?.name ?? a.countryCode, province: list ? provinceName(a.countryCode, a.provinceCode) : a.province };
}

const hasIdentity = (c: { firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null }) => Boolean(c.firstName || c.lastName || c.email || c.phone);

const quoteList = (tags: string[]) => tags.map((t) => `“${t}”`).join(", ");

// The consent write itself lives in ./consent, which orders/core.ts and the account page share (it
// is beside this file rather than in it because mutations.ts imports the address schema from
// orders/core.ts, so a call back the other way would close an import cycle). Re-exported here
// because ./index.ts re-exports this file and not that one, and MarketingConsentOrigin is part of
// updateMarketingConsent's signature below.
export { applyMarketingConsent, type MarketingConsentOrigin } from "./consent";

// ───────────── create / update ─────────────

export async function createCustomer(storeId: string, input: CustomerCreateInput, actor: ActorInput): Promise<{ id: string }> {
  const address = input.address ? parseCustomerAddress(input.address, "address.") : null;
  if (!hasIdentity(input)) throw new CustomerFieldError("firstName", NEEDS_IDENTITY);
  if (input.acceptsMarketing && !input.email) throw new CustomerFieldError("email", "Add an email address to subscribe this customer to email marketing");
  // read only after the transaction commits, so a rolled-back write never kicks the queue
  let queued = 0;
  const created = await withUniqueErrors(() =>
    db.$transaction(async (tx) => {
      await assertUniqueContact(tx, storeId, input, null);
      const now = new Date();
      const customer = await tx.customer.create({
        data: {
          storeId,
          firstName: input.firstName,
          lastName: input.lastName,
          // the input schema folds too; folding here as well is what makes the invariant the
          // service's, not the form's, whoever assembles the input
          email: normalizeEmail(input.email),
          phone: input.phone,
          note: input.note,
          tags: input.tags,
          taxExempt: input.taxExempt,
          ...(input.acceptsMarketing ? { emailMarketingState: "SUBSCRIBED" as const, emailMarketingOptInLevel: "SINGLE_OPT_IN" as const, emailMarketingUpdatedAt: now } : {}),
        },
      });
      if (address) {
        const row = await tx.customerAddress.create({ data: { storeId, customerId: customer.id, ...address } });
        await tx.customer.update({ where: { id: customer.id }, data: { defaultAddressId: row.id } });
      }
      await logCustomerEvent(tx, storeId, customer.id, "created", "Customer was created", { actor });
      if (input.acceptsMarketing) {
        await logCustomerEvent(tx, storeId, customer.id, "email_marketing_consent", "Email marketing status set to Subscribed (single opt-in)", {
          actor,
          arguments: { from: null, to: { state: "SUBSCRIBED", optInLevel: "SINGLE_OPT_IN" } },
        });
      }
      queued = await emitWebhook(tx, storeId, "CUSTOMERS_CREATE", () => customerPayload(tx, storeId, customer.id));
      return { id: customer.id };
    }, TX),
  );
  kickWebhooks(queued);
  return created;
}

const CONTACT_LABELS = { firstName: "first name", lastName: "last name", email: "email", phone: "phone number" } as const;

/** Change any of the editable fields; keys that aren't in `patch` stay as they are. Returns whether anything changed. */
export async function updateCustomer(storeId: string, customerId: string, patch: CustomerUpdateInput, actor: ActorInput): Promise<{ changed: boolean }> {
  let queued = 0;
  const result = await withUniqueErrors(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, storeId, customerId);
      const cur = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
      const data: Prisma.CustomerUpdateInput = {};

      // contact details
      const contactChanges: { field: keyof typeof CONTACT_LABELS; from: string | null; to: string | null }[] = [];
      for (const field of ["firstName", "lastName", "email", "phone"] as const) {
        const raw = patch[field];
        if (raw === undefined) continue;
        // "Ada@Example.com" over a stored "ada@example.com" is the same address, so it is no change
        const next = field === "email" ? normalizeEmail(raw) : raw;
        if (next === cur[field]) continue;
        contactChanges.push({ field, from: cur[field], to: next });
        data[field] = next;
      }
      const next = { firstName: cur.firstName, lastName: cur.lastName, email: cur.email, phone: cur.phone, ...Object.fromEntries(contactChanges.map((c) => [c.field, c.to])) };
      if (contactChanges.length && !hasIdentity(next)) throw new CustomerFieldError("firstName", NEEDS_IDENTITY);
      const emailChanged = contactChanges.some((c) => c.field === "email");
      const phoneChanged = contactChanges.some((c) => c.field === "phone");
      await assertUniqueContact(tx, storeId, { email: emailChanged ? next.email : null, phone: phoneChanged ? next.phone : null }, customerId);

      // without an email there is nobody to send marketing to
      const consentReset = emailChanged && !next.email && (cur.emailMarketingState === "SUBSCRIBED" || cur.emailMarketingState === "PENDING");
      if (consentReset) Object.assign(data, { emailMarketingState: "NOT_SUBSCRIBED", emailMarketingUpdatedAt: new Date() });

      // a storefront account logs in with the customer's email (src/server/modules/customer-accounts):
      // a different or removed address disconnects the old login, and the new address links on its first login
      const accountDisconnected = emailChanged && cur.userId !== null && (next.email ?? "").toLowerCase() !== (cur.email ?? "").toLowerCase();
      if (accountDisconnected) Object.assign(data, { user: { disconnect: true }, verifiedEmail: false });

      const noteChanged = patch.note !== undefined && patch.note !== cur.note;
      if (noteChanged) data.note = patch.note;

      // the details redactCustomer emptied do not come back; the rest of this function still works
      if (cur.emailMarketingState === "REDACTED" && (contactChanges.length || noteChanged)) throw new UserError(REDACTED_REFUSAL);

      const nextTags = patch.tags === undefined ? cur.tags : dedupeTags(patch.tags);
      const added = nextTags.filter((t) => !cur.tags.includes(t));
      const removed = cur.tags.filter((t) => !nextTags.includes(t));
      if (added.length || removed.length) data.tags = nextTags;

      const taxChanged = patch.taxExempt !== undefined && patch.taxExempt !== cur.taxExempt;
      if (taxChanged) data.taxExempt = patch.taxExempt;

      if (!Object.keys(data).length) return { changed: false };
      await tx.customer.update({ where: { id: customerId }, data });

      const log = (action: string, message: string, args?: Prisma.InputJsonValue) => logCustomerEvent(tx, storeId, customerId, action, message, { actor, arguments: args });
      if (contactChanges.length) {
        await log("updated", `Edited the ${joinWords(contactChanges.map((c) => CONTACT_LABELS[c.field]))}`, contactChanges);
      }
      if (consentReset) {
        await log("email_marketing_consent", `Email marketing status changed from ${consentLabel(cur.emailMarketingState, cur.emailMarketingOptInLevel)} to Not subscribed because the email was removed`, {
          from: { state: cur.emailMarketingState, optInLevel: cur.emailMarketingOptInLevel },
          to: { state: "NOT_SUBSCRIBED", optInLevel: cur.emailMarketingOptInLevel },
        });
      }
      if (accountDisconnected) {
        await log(
          "account_disconnected",
          next.email ? "Customer account disconnected because the email changed. The customer can log in with the new email." : "Customer account disconnected because the email was removed",
        );
      }
      if (noteChanged) await log("note", patch.note ? (cur.note ? "Edited the note" : "Added a note") : "Removed the note");
      if (added.length) await log("tags_added", `Added tag${added.length === 1 ? "" : "s"} ${quoteList(added)}`, added);
      if (removed.length) await log("tags_removed", `Removed tag${removed.length === 1 ? "" : "s"} ${quoteList(removed)}`, removed);
      if (taxChanged) await log("tax_exempt", patch.taxExempt ? "Marked as tax exempt: taxes won't be collected on this customer's orders" : "Removed the tax exemption: taxes will be collected");
      queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
      return { changed: true };
    }, TX),
  );
  kickWebhooks(queued);
  return result;
}

/**
 * Set the email marketing consent (state + opt-in level); the consent date moves to now on every
 * change.
 *
 * This is the surface for callers that hold no transaction of their own — the admin's consent
 * control and the unsubscribe page. It opens one, locks the customer row so two consent changes
 * serialize, and hands the write itself to applyMarketingConsent, which is the same code the
 * account page and checkout run inside their own transactions.
 */
export async function updateMarketingConsent(
  storeId: string,
  customerId: string,
  input: MarketingConsentInput,
  userId: string | null,
  origin?: MarketingConsentOrigin,
): Promise<{ changed: boolean }> {
  let queued = 0;
  const result = await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    // A redacted customer has no address, so there is no consent to record about them and REDACTED
    // is not a state anything may write over — it is half of what makes them unreachable. Reported
    // as "nothing changed" rather than refused, because one of the two callers is the unsubscribe
    // link in an old email: whoever clicks it is already unsubscribed, and an error would be a lie.
    const current = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { emailMarketingState: true } });
    if (current?.emailMarketingState === "REDACTED") return { changed: false };
    const consent = await applyMarketingConsent(tx, storeId, customerId, input, userId, origin);
    queued = consent.queued;
    return { changed: consent.changed };
  }, TX);
  kickWebhooks(queued);
  return result;
}

// ───────────── bulk tags ─────────────

async function changeTags(storeId: string, ids: string[], tags: string[], mode: "add" | "remove", userId: string | null): Promise<number> {
  const wanted = dedupeTags(tags);
  if (!wanted.length) throw new UserError("Enter at least one tag");
  const unique = [...new Set(ids)];
  let queued = 0;
  const found = await db.$transaction(async (tx) => {
    // lock in a stable order so two bulk edits over the same customers can't deadlock
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Customer" WHERE "storeId" = ${storeId} AND "id" = ANY(${unique}::text[]) ORDER BY "id" FOR UPDATE`;
    if (!locked.length) throw new UserError(unique.length === 1 ? "Customer not found" : "The selected customers no longer exist");
    const rows = await tx.customer.findMany({ where: { storeId, id: { in: locked.map((r) => r.id) } }, select: { id: true, tags: true, firstName: true, lastName: true, email: true, phone: true } });
    const lower = new Set(wanted.map((t) => t.toLowerCase()));
    for (const c of rows) {
      const next = mode === "add" ? dedupeTags([...c.tags, ...wanted]) : c.tags.filter((t) => !lower.has(t.toLowerCase()));
      if (next.length > TAGS_MAX) throw new UserError(`${customerDisplayName(c)} would have more than ${TAGS_MAX} tags`);
      const changed = mode === "add" ? next.filter((t) => !c.tags.includes(t)) : c.tags.filter((t) => lower.has(t.toLowerCase()));
      if (!changed.length) continue;
      await tx.customer.update({ where: { id: c.id }, data: { tags: next } });
      await logCustomerEvent(tx, storeId, c.id, mode === "add" ? "tags_added" : "tags_removed", `${mode === "add" ? "Added" : "Removed"} tag${changed.length === 1 ? "" : "s"} ${quoteList(changed)}`, {
        userId,
        arguments: changed,
      });
      queued += await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, c.id));
    }
    return rows.length;
  }, TX);
  kickWebhooks(queued);
  return found;
}

/** Add tags to many customers (case-insensitive: an existing spelling is kept). Returns how many customers were found. */
export function addTagsToCustomers(storeId: string, ids: string[], tags: string[], userId: string | null) {
  return changeTags(storeId, ids, tags, "add", userId);
}

/** Remove tags (any spelling) from many customers. Returns how many customers were found. */
export function removeTagsFromCustomers(storeId: string, ids: string[], tags: string[], userId: string | null) {
  return changeTags(storeId, ids, tags, "remove", userId);
}

// ───────────── addresses ─────────────

/** Add an address; the first address (or `setDefault`) becomes the default. */
export async function addCustomerAddress(storeId: string, customerId: string, raw: unknown, setDefault: boolean, userId: string | null): Promise<{ id: string }> {
  const address = parseCustomerAddress(raw);
  let queued = 0;
  const added = await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    await assertNotRedacted(tx, storeId, customerId);
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { defaultAddressId: true, _count: { select: { addresses: true } } } });
    if (customer._count.addresses >= MAX_ADDRESSES) throw new UserError(`A customer can have at most ${MAX_ADDRESSES} addresses`);
    const row = await tx.customerAddress.create({ data: { storeId, customerId, ...address } });
    const makeDefault = setDefault || !customer.defaultAddressId;
    if (makeDefault) await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: row.id } });
    await logCustomerEvent(tx, storeId, customerId, "address_added", `Added an address in ${locationLabel(address) || "an unknown location"}${makeDefault ? " as the default address" : ""}`, { userId });
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
    return { id: row.id };
  }, TX);
  kickWebhooks(queued);
  return added;
}

export async function updateCustomerAddress(storeId: string, customerId: string, addressId: string, raw: unknown, setDefault: boolean, userId: string | null): Promise<void> {
  const address = parseCustomerAddress(raw);
  let queued = 0;
  await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    await assertNotRedacted(tx, storeId, customerId);
    const existing = await tx.customerAddress.findFirst({ where: { id: addressId, customerId, storeId }, select: { id: true } });
    if (!existing) throw new UserError("Address not found");
    await tx.customerAddress.update({ where: { id: addressId }, data: address });
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { defaultAddressId: true } });
    const becameDefault = setDefault && customer.defaultAddressId !== addressId;
    if (becameDefault) await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: addressId } });
    await logCustomerEvent(tx, storeId, customerId, "address_updated", `Edited an address in ${locationLabel(address) || "an unknown location"}${becameDefault ? " and made it the default address" : ""}`, { userId });
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
  }, TX);
  kickWebhooks(queued);
}

/** Delete an address; when it was the default, the newest remaining address takes its place. */
export async function deleteCustomerAddress(storeId: string, customerId: string, addressId: string, userId: string | null): Promise<void> {
  let queued = 0;
  await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    const existing = await tx.customerAddress.findFirst({ where: { id: addressId, customerId, storeId } });
    if (!existing) throw new UserError("Address not found");
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { defaultAddressId: true } });
    const wasDefault = customer.defaultAddressId === addressId;
    if (wasDefault) {
      const replacement = await tx.customerAddress.findFirst({ where: { customerId, id: { not: addressId } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
      await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: replacement?.id ?? null } });
    }
    await tx.customerAddress.delete({ where: { id: addressId } });
    await logCustomerEvent(tx, storeId, customerId, "address_deleted", `Deleted an address in ${locationLabel(existing) || "an unknown location"}`, { userId });
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
  }, TX);
  kickWebhooks(queued);
}

export async function setDefaultCustomerAddress(storeId: string, customerId: string, addressId: string, userId: string | null): Promise<void> {
  let queued = 0;
  await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    const address = await tx.customerAddress.findFirst({ where: { id: addressId, customerId, storeId } });
    if (!address) throw new UserError("Address not found");
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { defaultAddressId: true } });
    if (customer.defaultAddressId === addressId) return;
    await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: addressId } });
    await logCustomerEvent(tx, storeId, customerId, "default_address", `Changed the default address to ${locationLabel(address) || "another address"}`, { userId });
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
  }, TX);
  kickWebhooks(queued);
}

// ───────────── delete, redact, comments ─────────────

/**
 * Delete a customer with no orders (orders keep their customer for the store's records, so a
 * customer with orders is refused — redactCustomer below is the path for those). Addresses go with
 * the customer; drafts, carts and gift cards are unlinked by their foreign keys; metafields and
 * timeline events are removed here.
 */
export async function deleteCustomer(storeId: string, customerId: string): Promise<{ name: string }> {
  let queued = 0;
  const deleted = await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { firstName: true, lastName: true, email: true, phone: true, _count: { select: { orders: true } } } });
    const orders = customer._count.orders;
    if (orders > 0) throw new UserError(`${customerDisplayName(customer)} has ${orders} order${orders === 1 ? "" : "s"} and can't be deleted. Customers with orders are kept for your records.`);
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_DELETE", () =>
      deletePayload({ id: customerId, firstName: customer.firstName, lastName: customer.lastName, email: customer.email, phone: customer.phone }),
    );
    await deleteOwnerMetafields(tx, storeId, "CUSTOMER", [customerId]);
    await tx.event.deleteMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: customerId } });
    await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: null } });
    await tx.customer.delete({ where: { id: customerId } });
    return { name: customerDisplayName(customer) };
  }, TX);
  kickWebhooks(queued);
  return deleted;
}

/**
 * The notification kinds whose recipient is the store's own address, not the buyer's.
 *
 * Read off the catalogue rather than listed here, so a staff notification added later is covered
 * without anybody remembering this file exists. The three of them (`STAFF_NEW_ORDER`,
 * `STAFF_NEW_REVIEW`, `STAFF_PAYMENT_FAILED`) carry the customer's id — which is how the log filters
 * to a person — while addressing the store's notification recipients.
 */
const STAFF_NOTIFICATION_KINDS = NOTIFICATIONS.filter((n) => n.audience === "staff").map((n) => n.kind);

/** What a subject says where it used to print the address, so the row still reads as a sentence. */
const REDACTED_ADDRESS = "[redacted]";

/**
 * `text` with every occurrence of `folded` taken out, matched without case and **literally**.
 *
 * No pattern is built from the address: `indexOf` over a lower-cased copy, so `_` and `%` in a local
 * part stay the ordinary characters they are, which is the same rule the SQL in this file follows
 * for the opposite reason (see `assertUniqueContact`). `folded` is already lower-cased by the caller.
 */
function withoutAddress(text: string, folded: string): string {
  const haystack = text.toLowerCase();
  let out = "";
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(folded, from);
    if (at === -1) return out + text.slice(from);
    out += text.slice(from, at) + REDACTED_ADDRESS;
    from = at + folded.length;
  }
}

/** Everything the person keeps a claim on, once a redaction request has been honoured. */
export const REDACTION_REMOVES =
  "their name, email, phone, note, saved addresses, custom fields, customer timeline and abandoned checkouts, the address kept in past campaign sends, in the log of every email this store sent them and beside the discount codes they redeemed, their name and email on any review they left, and every email this store would have sent them — marketing, checkout reminders and mail about the orders they already placed";
/** Everything the store keeps, because the store is required to. */
export const REDACTION_KEEPS =
  "their orders — including the name, address and email address each order was placed with, which is kept as the record of the sale and never written to again, and that order's own timeline — and the rating and text of their reviews";

/**
 * Honour a deletion request from someone the store must keep a record of.
 *
 * `deleteCustomer` refuses anyone who has ordered, and it is right to: an order carries the names
 * and addresses it was shipped and billed to, and those are the store's own books. The consequence
 * was that for exactly the people whose data a store really holds there was no erasure path at all.
 * This is that path. The `Customer` row survives — the orders point at it — with every personal
 * field emptied.
 *
 * **Removes**: email, phone, first and last name, the note and the locale on the customer; every
 * `CustomerAddress`; every CUSTOMER metafield; the customer's own timeline, whose messages and
 * `arguments` quote the very addresses and names it recorded being changed; the email, phone, note
 * and address snapshot of every checkout they left behind — theirs whether they were signed in for it
 * or not; the address every past campaign delivery kept in `CampaignDelivery.recipient`, every email
 * the store logged **sending them** kept in `NotificationDelivery.recipient`, the address in the
 * subject of any delivery that names them, and every discount code they redeemed kept in
 * `DiscountUsage.email`; the link to their storefront login; and the reviewer's name and address on
 * every review they left.
 *
 * **What a delivery row keeps, and why.** The three staff kinds carry the buyer's `customerId` and
 * address the *store's* own notification recipients, so their `recipient` is not this person's data
 * and survives: erasing it would delete the store's record of which of its people were told about
 * this person's order. Their subject is another matter — the staff alert's default subject prints
 * `{{customer_email}}` — and it is rewritten, so Settings › Notifications holds no address of theirs
 * on either line.
 *
 * **Keeps**: the orders — their line items, their name/address snapshots and `Order.email`, which is
 * the address that order was placed with and is never touched here — and the rating, title and body
 * of every review, because what was said about a product is the store's record of that product. An
 * order's own timeline is kept with it, so an entry that quotes the address the order was placed with
 * stays; only the customer-subject timeline goes.
 *
 * **What that leaves reachable, exactly.** `emailMarketingState` REDACTED beside a null email is what
 * makes the person unreachable *as a customer*: the campaign audience is
 * `{ emailMarketingState: "SUBSCRIBED", email: { not: null } }` ANDed last and unconditionally
 * (src/server/modules/campaigns/audience.ts), and the abandoned-checkout mailer has no cart of theirs
 * left with an address on it. Mail **about an existing order** had to be stopped somewhere else:
 * every transactional order mailer addresses `Order.email`, which this deliberately keeps, so
 * emptying the customer row could never silence it. The guard is in `prepare()` instead
 * (`REASON_CUSTOMER_REDACTED`, src/server/modules/notifications/index.tsx) — it reads the order's
 * customer and answers SUPPRESSED for every customer-facing kind, leaving the staff's own mail about
 * the same order alone. So the dialog's promise is the whole one: no email from the store reaches
 * them again, by any route.
 *
 * **One enforcement is given up with the address, knowingly.** A discount with
 * `appliesOncePerCustomer` re-checks what was already redeemed by customer id *or* address
 * (src/server/modules/checkout/context.ts, src/server/modules/orders/place.ts). Emptying
 * `DiscountUsage.email` leaves the customer-id half — which still holds for a buyer who signs in —
 * and takes the address half, so the same person checking out as a guest could use a
 * once-per-customer code a second time. Keeping the address to enforce a discount limit is keeping
 * the address, and the store has answered a deletion request instead.
 *
 * Nothing here writes `EmailSuppression`: that list is for addresses that bounced, and a redacted
 * customer has no address to put on it. The unique indexes tolerate the nulls — Postgres treats NULLs
 * as distinct, and `Customer_storeId_email_lower_key` is partial on a non-null email — so any number
 * of redacted customers coexist in one store.
 */
export async function redactCustomer(storeId: string, customerId: string, userId: string | null): Promise<{ name: string; reviews: number }> {
  let queued = 0;
  let productIds: string[] = [];
  const redacted = await db.$transaction(async (tx) => {
    await lockCustomer(tx, storeId, customerId);
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: customerId },
      select: { firstName: true, lastName: true, email: true, phone: true, userId: true, emailMarketingState: true },
    });
    if (customer.emailMarketingState === "REDACTED") throw new UserError("This customer's personal data has already been redacted.");
    // read before anything is emptied: it is the only thing this function returns about the person,
    // for the toast the staff member who asked for it sees, and it is written nowhere
    const name = customerDisplayName(customer);

    const reviews = await redactReviewsOf(tx, storeId, { customerId, email: customer.email });
    productIds = reviews.productIds;

    // The checkouts they walked away from: the recovery mailer addresses `Cart.email`, and the
    // address snapshot on the cart is theirs as well. A cart that became an order loses nothing the
    // order does not already hold its own copy of.
    //
    // Matched by address as well as by customer, the same rule redactReviewsOf follows and for the
    // same reason: `Cart.customerId` is written only by `syncCheckoutCustomer`, from a storefront
    // session, so a shopper who typed their address at checkout without logging in leaves a cart with
    // an email and no customer — and `scheduleAbandonedCheckoutEmails` selects those carts on the
    // email column alone, with no customer join at all. Raw `lower()` equality rather than Prisma's
    // `mode: "insensitive"`, which compiles to ILIKE and would read `_` or `%` in an address as a
    // wildcard over other people's carts.
    const email = customer.email?.trim().toLowerCase() || null;
    const carts = await tx.$queryRaw<{ id: string; shippingAddressId: string | null; billingAddressId: string | null }[]>`
      SELECT "id", "shippingAddressId", "billingAddressId"
        FROM "Cart"
       WHERE "storeId" = ${storeId}
         AND ("customerId" = ${customerId} OR lower("email") = ${email}::text)`;
    if (carts.length) {
      await tx.cart.updateMany({ where: { storeId, id: { in: carts.map((c) => c.id) } }, data: { email: null, phone: null, note: null, shippingAddressId: null, billingAddressId: null } });
      const addressIds = [...new Set(carts.flatMap((c) => [c.shippingAddressId, c.billingAddressId]).filter((id): id is string => id !== null))];
      // every back-relation guarded, the rule setShippingAddress and the retention sweep both
      // follow: only a snapshot nothing points at any more may go
      if (addressIds.length) {
        await tx.mailingAddress.deleteMany({
          where: {
            id: { in: addressIds },
            storeId,
            ordersBilling: { none: {} },
            ordersShipping: { none: {} },
            draftsBilling: { none: {} },
            draftsShipping: { none: {} },
            cartsBilling: { none: {} },
            cartsShipping: { none: {} },
            fulfillmentOrders: { none: {} },
          },
        });
      }
    }

    // The delivery log of every campaign they were ever sent keeps the address it mailed, in a column
    // no retention sweep ages out, and the campaign report prints it one row per recipient. The row
    // stays — it is the store's record that this customer was mailed, and it still points at them —
    // but the address on it goes with the rest.
    await tx.campaignDelivery.updateMany({ where: { storeId, customerId }, data: { recipient: "" } });

    // The same address again, in two more logs — one of which is on screen, at Settings ›
    // Notifications. `DiscountUsage.email` is the one nothing displays: it is copied from
    // `Order.email` when a code is redeemed (src/server/modules/orders/place.ts) and no sweep
    // ages that table out at all; the row itself stays, with its discount, its order and its
    // customer, because it is the store's record that the code was used. Matched by address as well
    // as by customer for the reason the carts above are: an order placed with this person's address
    // under somebody else's customer id carries it just the same. Raw `lower()` equality rather than
    // `mode: "insensitive"`, which compiles to ILIKE and would read `_` or `%` in an address as a
    // wildcard over other people's rows.
    await tx.$executeRaw`
      UPDATE "DiscountUsage"
         SET "email" = NULL
       WHERE "storeId" = ${storeId}
         AND ("customerId" = ${customerId} OR lower("email") = ${email}::text)`;
    // And the delivery log of every email the store sent *them*, which keeps its recipient for 90
    // days (NOTIFICATION_DELIVERY_RETENTION_DAYS, src/server/modules/maintenance/retention.ts). The
    // row stays as the record that it was sent; `recipient` is NOT NULL, so it is emptied rather
    // than nulled — the convention the campaign line above already uses. Settings › Notifications
    // draws this column, and prints "Redacted" where it is empty, the way the campaign report does.
    //
    // `kind` is the scope that matters, not just `customerId`. The three STAFF_* kinds carry the
    // *buyer's* customerId while their recipient holds the store's own notification addresses
    // (src/server/modules/notifications/index.tsx: STAFF_NEW_ORDER shares `refs` with the
    // confirmation beside it), so matching on the customer alone would erase the store's record of
    // which of its own people were told about this person's orders — data that was never theirs,
    // and not what the dialog promises. By customer id within that: a delivery the notifications
    // module could not attach to anybody (a guest's abandoned checkout) carries no customerId, and
    // the sweep is what takes that one out.
    await tx.notificationDelivery.updateMany({ where: { storeId, customerId, kind: { notIn: STAFF_NOTIFICATION_KINDS } }, data: { recipient: "" } });

    // The address again, one line higher on the same screen: a subject is rendered from the
    // notification's template and the staff alert's default subject interpolates `{{customer_email}}`
    // ("Order #1001 placed by ada@example.com"). Those rows keep their recipient, above, because the
    // recipient is the store's — but the address in the subject is this person's, and the delivery
    // log prints it. Rewritten rather than blanked: the subject is what tells a merchant which email
    // the row is, and every row that is not about this person keeps its own subject untouched.
    if (email) {
      const named = await tx.notificationDelivery.findMany({ where: { storeId, customerId }, select: { id: true, subject: true } });
      for (const row of named) {
        const cleaned = withoutAddress(row.subject, email);
        if (cleaned !== row.subject) await tx.notificationDelivery.update({ where: { id: row.id }, data: { subject: cleaned } });
      }
    }

    // the default address is `ON DELETE SET NULL`, but clearing it first keeps the order of writes
    // the same as deleteCustomer's
    await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: null } });
    await tx.customerAddress.deleteMany({ where: { storeId, customerId } });
    await deleteOwnerMetafields(tx, storeId, "CUSTOMER", [customerId]);
    await tx.event.deleteMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: customerId } });

    await tx.customer.update({
      where: { id: customerId },
      data: {
        email: null,
        phone: null,
        firstName: null,
        lastName: null,
        note: null,
        locale: null,
        verifiedEmail: false,
        state: "DISABLED",
        emailMarketingState: "REDACTED",
        emailMarketingUpdatedAt: new Date(),
        // a storefront account logs in with the customer's email, which is gone
        ...(customer.userId ? { user: { disconnect: true } } : {}),
      },
    });

    // the one entry the timeline keeps, and it names nobody: this row is what is left of the person
    await logCustomerEvent(
      tx,
      storeId,
      customerId,
      "redacted",
      `Redacted this customer's personal data. Removed ${REDACTION_REMOVES}. Kept ${REDACTION_KEEPS}. This can't be undone.`,
      { userId, critical: true, arguments: { reviews: reviews.count } },
    );
    // emitted after the row is empty, so the payload a receiver stores is the redacted customer and
    // never the one that was there a statement ago
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
    return { name, reviews: reviews.count };
  }, TX);
  kickWebhooks(queued);
  invalidateReviews(storeId, productIds);
  return redacted;
}

export async function addCustomerComment(storeId: string, customerId: string, message: string, userId: string): Promise<void> {
  const text = message.trim().slice(0, COMMENT_MAX);
  if (!text) throw new UserError("Write a comment first");
  const customer = await db.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true } });
  if (!customer) throw new UserError("Customer not found");
  await db.event.create({ data: { storeId, subjectType: "CUSTOMER", subjectId: customerId, type: "COMMENT", action: "comment", message: text, userId, attributeToUser: true } });
}
