import { UserError } from "@/lib/action";
import "server-only";
import { randomBytes } from "node:crypto";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { actorEventColumns, type ActorInput } from "@/server/modules/staff/actor";

type Tx = Prisma.TransactionClient;

/**
 * Allocate the next order number for a store. The UPDATE takes a row lock on the store,
 * so concurrent checkouts serialize here and numbers stay gapless (a rolled-back
 * transaction releases the number with it).
 */
export async function allocateOrderNumber(tx: Tx, storeId: string) {
  const rows = await tx.$queryRaw<{ number: number; prefix: string; suffix: string }[]>`
    UPDATE "Store" SET "nextOrderNumber" = "nextOrderNumber" + 1, "updatedAt" = (now() at time zone 'UTC')
    WHERE "id" = ${storeId}
    RETURNING "nextOrderNumber" - 1 AS "number", "orderNumberFormatPrefix" AS "prefix", "orderNumberFormatSuffix" AS "suffix"`;
  const row = rows[0];
  if (!row) throw new Error(`Store ${storeId} not found`);
  return { number: row.number, name: `${row.prefix}${row.number}${row.suffix}` };
}

export async function allocateDraftOrderNumber(tx: Tx, storeId: string) {
  const rows = await tx.$queryRaw<{ number: number }[]>`
    UPDATE "Store" SET "nextDraftOrderNumber" = "nextDraftOrderNumber" + 1, "updatedAt" = (now() at time zone 'UTC')
    WHERE "id" = ${storeId} RETURNING "nextDraftOrderNumber" - 1 AS "number"`;
  if (!rows[0]) throw new Error(`Store ${storeId} not found`);
  return { number: rows[0].number, name: `#D${rows[0].number}` };
}

/** Short human confirmation code shown to buyers (no ambiguous characters). */
export function confirmationNumber() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(9);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

// ───────────── addresses ─────────────

const opt = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export const addressInputSchema = z.object({
  firstName: opt(100),
  lastName: z.string().trim().min(1, "Enter a last name").max(100),
  company: opt(100),
  address1: z.string().trim().min(1, "Enter an address").max(255),
  address2: opt(255),
  city: z.string().trim().min(1, "Enter a city").max(100),
  province: opt(100),
  provinceCode: z.string().trim().max(10).toUpperCase().nullish().transform((v) => (v ? v : null)),
  country: opt(100),
  countryCode: z.string().trim().length(2, "Choose a country").toUpperCase(),
  zip: opt(20),
  phone: opt(30),
});
export type AddressInput = z.infer<typeof addressInputSchema>;

/** Immutable snapshot row used by orders/carts/fulfillment orders. */
export function snapshotAddress(tx: Tx, storeId: string, a: AddressInput) {
  return tx.mailingAddress.create({ data: { storeId, ...a } });
}

type AddressLike = { [K in keyof AddressInput]?: string | null };

export function formatAddressLines(a: AddressLike | null | undefined): string[] {
  if (!a) return [];
  return [
    [a.firstName, a.lastName].filter(Boolean).join(" "),
    a.company,
    a.address1,
    a.address2,
    [a.city, a.provinceCode ?? a.province, a.zip].filter(Boolean).join(" "),
    a.country ?? a.countryCode,
    a.phone,
  ].filter((x): x is string => Boolean(x && String(x).trim()));
}

// ───────────── customers ─────────────

/**
 * Find the store's customer by email (case-insensitive) or create one. Updates names
 * and marketing consent when the buyer opted in; never downgrades an existing opt-in.
 */
export async function findOrCreateCustomer(
  tx: Tx,
  storeId: string,
  input: { email: string | null; firstName?: string | null; lastName?: string | null; phone?: string | null; acceptsMarketing?: boolean; userId?: string | null; customerId?: string | null },
) {
  if (input.customerId) {
    const byId = await tx.customer.findFirst({ where: { id: input.customerId, storeId } });
    if (byId) return byId;
  }
  const email = input.email?.trim().toLowerCase() || null;
  if (!email) return null;
  const existing = await tx.customer.findFirst({ where: { storeId, email: { equals: email, mode: "insensitive" } } });
  const marketing = input.acceptsMarketing ? { emailMarketingState: "SUBSCRIBED" as const, emailMarketingOptInLevel: "SINGLE_OPT_IN" as const, emailMarketingUpdatedAt: new Date() } : {};
  if (existing) {
    return tx.customer.update({
      where: { id: existing.id },
      data: {
        firstName: existing.firstName ?? input.firstName ?? null,
        lastName: existing.lastName ?? input.lastName ?? null,
        userId: existing.userId ?? input.userId ?? null,
        ...(input.acceptsMarketing && existing.emailMarketingState !== "SUBSCRIBED" ? marketing : {}),
      },
    });
  }
  return tx.customer.create({
    data: { storeId, email, firstName: input.firstName ?? null, lastName: input.lastName ?? null, userId: input.userId ?? null, ...marketing },
  });
}

// ───────────── locking ─────────────

/** Transaction limits shared by every order mutation (payments, fulfillments, refunds, returns, edits). */
export const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/** Lock the order row for the rest of the transaction, so concurrent operations on one order serialize. */
export async function lockOrder(tx: Tx, storeId: string, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Order" WHERE "id" = ${orderId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) throw new UserError("Order not found");
}

// ───────────── timeline ─────────────

/**
 * `userId` is the staff user id most callers have; `actor` is for the callers that know whether a
 * person or an app did it (see src/server/modules/staff/actor.ts). Pass one or the other.
 */
export function logOrderEvent(
  tx: Tx,
  storeId: string,
  orderId: string,
  action: string,
  message: string,
  opts: { userId?: string | null; actor?: ActorInput; critical?: boolean; arguments?: Prisma.InputJsonValue } = {},
) {
  return tx.event.create({
    data: {
      storeId,
      subjectType: "ORDER",
      subjectId: orderId,
      action,
      message,
      ...actorEventColumns(opts.actor ?? opts.userId),
      criticalAlert: opts.critical ?? false,
      arguments: opts.arguments ?? [],
    },
  });
}
