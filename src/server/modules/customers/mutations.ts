import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { COUNTRIES } from "@/lib/countries";
import { provinceLabel, provinceName, provincesFor } from "@/lib/provinces";
import { addressInputSchema, type AddressInput } from "@/server/modules/orders/core";
import { customerDisplayName, joinWords, locationLabel, MARKETING_STATE_LABELS, OPT_IN_LEVEL_LABELS } from "@/lib/customers/format";
import { COMMENT_MAX, dedupeTags, TAGS_MAX, type CustomerCreateInput, type CustomerUpdateInput, type MarketingConsentInput } from "@/lib/customers/schemas";
import { CustomerFieldError, logCustomerEvent, uniqueViolationField } from "./events";
import type { ActorInput } from "@/server/modules/staff/actor";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { customerPayload, deletePayload } from "@/server/modules/webhooks/payloads";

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

/** Emails (case-insensitive) and phones are unique per store. */
async function assertUniqueContact(tx: Tx, storeId: string, contact: { email?: string | null; phone?: string | null }, exceptId: string | null) {
  const notSelf = exceptId ? { id: { not: exceptId } } : {};
  if (contact.email) {
    const clash = await tx.customer.findFirst({ where: { storeId, email: { equals: contact.email, mode: "insensitive" }, ...notSelf }, select: { id: true } });
    if (clash) throw new CustomerFieldError("email", EMAIL_TAKEN);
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

function consentLabel(state: string, level: string) {
  const label = MARKETING_STATE_LABELS[state as keyof typeof MARKETING_STATE_LABELS] ?? state;
  return state === "SUBSCRIBED" || state === "PENDING" ? `${label} (${(OPT_IN_LEVEL_LABELS[level as keyof typeof OPT_IN_LEVEL_LABELS] ?? level).toLowerCase()})` : label;
}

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
          email: input.email,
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
        const next = patch[field];
        if (next === undefined || next === cur[field]) continue;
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
 * Where a consent change came from, when it was not a staff member on the customer's own screen.
 * It changes the timeline message and the Event arguments and nothing else — the lock, the refusal
 * to subscribe a customer with no email and the customers/update emit are the same whoever asks.
 */
export type MarketingConsentOrigin = { campaignId: string; campaignTitle: string };

/** Set the email marketing consent (state + opt-in level); the consent date moves to now on every change. */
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
    const cur = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { email: true, emailMarketingState: true, emailMarketingOptInLevel: true } });
    if ((input.state === "SUBSCRIBED" || input.state === "PENDING") && !cur.email) {
      throw new CustomerFieldError("state", "Add an email address before subscribing this customer to email marketing");
    }
    if (cur.emailMarketingState === input.state && cur.emailMarketingOptInLevel === input.optInLevel) return { changed: false };
    await tx.customer.update({ where: { id: customerId }, data: { emailMarketingState: input.state, emailMarketingOptInLevel: input.optInLevel, emailMarketingUpdatedAt: new Date() } });
    const message =
      cur.emailMarketingState === input.state
        ? `Email marketing opt-in level changed from ${OPT_IN_LEVEL_LABELS[cur.emailMarketingOptInLevel]} to ${OPT_IN_LEVEL_LABELS[input.optInLevel]}`
        : `Email marketing status changed from ${consentLabel(cur.emailMarketingState, cur.emailMarketingOptInLevel)} to ${consentLabel(input.state, input.optInLevel)}`;
    // the reader clicked a link in one particular email: say which, so the timeline explains itself
    const note = origin ? `${message}, from a link in the campaign “${origin.campaignTitle}”` : message;
    await logCustomerEvent(tx, storeId, customerId, "email_marketing_consent", note, {
      userId,
      arguments: { from: { state: cur.emailMarketingState, optInLevel: cur.emailMarketingOptInLevel }, to: input, ...(origin ? { campaignId: origin.campaignId } : {}) },
    });
    queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
    return { changed: true };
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

// ───────────── delete, comments ─────────────

/**
 * Delete a customer with no orders (orders keep their customer for the store's records, so a
 * customer with orders is refused). Addresses go with the customer; drafts, carts and gift cards
 * are unlinked by their foreign keys; metafields and timeline events are removed here.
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
    await tx.metafield.deleteMany({ where: { storeId, ownerType: "CUSTOMER", ownerId: customerId } });
    await tx.event.deleteMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: customerId } });
    await tx.customer.update({ where: { id: customerId }, data: { defaultAddressId: null } });
    await tx.customer.delete({ where: { id: customerId } });
    return { name: customerDisplayName(customer) };
  }, TX);
  kickWebhooks(queued);
  return deleted;
}

export async function addCustomerComment(storeId: string, customerId: string, message: string, userId: string): Promise<void> {
  const text = message.trim().slice(0, COMMENT_MAX);
  if (!text) throw new UserError("Write a comment first");
  const customer = await db.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true } });
  if (!customer) throw new UserError("Customer not found");
  await db.event.create({ data: { storeId, subjectType: "CUSTOMER", subjectId: customerId, type: "COMMENT", action: "comment", message: text, userId, attributeToUser: true } });
}
