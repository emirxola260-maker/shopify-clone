import { UserError } from "@/lib/action";
import "server-only";
import { randomBytes } from "node:crypto";
import * as z from "zod";
import type { Customer, Prisma } from "@/generated/prisma/client";
import { normalizeEmail } from "@/lib/customers/schemas";
import { applyMarketingConsent, findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { logCustomerEvent } from "@/server/modules/customers/events";
import { actorEventColumns, type ActorInput } from "@/server/modules/staff/actor";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { customerPayload } from "@/server/modules/webhooks/payloads";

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
 * The store's customer for this order, by id or by email, created if there is none.
 *
 * The address is folded with normalizeEmail() — the one fold every writer shares — and looked up
 * through `findCustomerIdByEmail` (`customers/consent.ts`), which compares `lower("email")`, the
 * expression the unique index behind it is built on. It is deliberately not Prisma's
 * `mode: "insensitive"`: that compiles to ILIKE, and an address is allowed to contain `_` and `%`,
 * which ILIKE would read as wildcards and attach the order to somebody else. This function is where
 * that lookup was first written; it now calls the shared one rather than keeping its own copy, so
 * the rule has one implementation and the id is re-read into a full row here, where the columns are
 * known.
 *
 * A customer created here leaves the same trail the admin's new-customer form leaves: the `created`
 * timeline entry and a `customers/create`. Without the second one a receiver that syncs new
 * customers would hear about this buyer for the first time in a `customers/update` for an id it
 * holds no record of. Whatever it queues is drained by the caller's own post-commit kick
 * (afterOrderPlaced), which runs the queue whether or not anything was queued.
 *
 * The ticked opt-in box is *not* recorded here — see recordCheckoutOptIn, which placeOrder calls
 * after the order's own writes.
 */
export async function findOrCreateCustomer(
  tx: Tx,
  storeId: string,
  input: { email: string | null; firstName?: string | null; lastName?: string | null; phone?: string | null; userId?: string | null; customerId?: string | null },
) {
  if (input.customerId) {
    const byId = await tx.customer.findFirst({ where: { id: input.customerId, storeId } });
    if (byId) return byId;
  }
  const email = normalizeEmail(input.email);
  if (!email) return null;

  const matchId = await findCustomerIdByEmail(tx, storeId, email);
  const existing = matchId ? await tx.customer.findUniqueOrThrow({ where: { id: matchId } }) : null;
  if (existing) {
    return tx.customer.update({
      where: { id: existing.id },
      data: {
        firstName: existing.firstName ?? input.firstName ?? null,
        lastName: existing.lastName ?? input.lastName ?? null,
        userId: existing.userId ?? input.userId ?? null,
      },
    });
  }

  // created with no consent and subscribed after, so an opt-in at checkout leaves the same
  // created-then-consented pair on the timeline that the admin's new-customer form leaves
  const created = await tx.customer.create({
    data: { storeId, email, firstName: input.firstName ?? null, lastName: input.lastName ?? null, userId: input.userId ?? null },
  });
  await logCustomerEvent(tx, storeId, created.id, "created", "Customer was created");
  await emitWebhook(tx, storeId, "CUSTOMERS_CREATE", () => customerPayload(tx, storeId, created.id));
  return created;
}

/**
 * Record the buyer's opt-in, if they gave one and it says something new.
 *
 * Called from placeOrder *after* the order and the customer's own order statistics are written, for
 * two reasons. The `customers/update` applyMarketingConsent queues is built inside the transaction,
 * so run any earlier it would carry the counters from before this order and a receiver's first
 * sight of a customer created at checkout would be "0 orders, 0 spent" forever. And the row lock
 * below would then be taken *ahead* of the stock locks, which is the one ordering that lets two
 * signed-in checkouts deadlock; placed here, every order takes stock first and the customer second.
 *
 * The early return on the row already in hand is what keeps the lock off the common case — a repeat
 * buyer who is already SUBSCRIBED and leaves the box ticked writes nothing, so it must also wait
 * for nothing. The `SELECT … FOR UPDATE` after it is the same lock updateMarketingConsent takes for
 * the admin, and doubles as the authoritative re-read: two genuine first opt-ins still serialize
 * here, so one of them sees SUBSCRIBED and leaves a single entry and a single delivery behind.
 * (By the time placeOrder calls this the customer row is already locked by its own statistics
 * update, so this is free in practice and correct for any caller that has not written the row.)
 */
export async function recordCheckoutOptIn(tx: Tx, storeId: string, customer: Customer, acceptsMarketing: boolean | undefined): Promise<void> {
  // no address is nobody to mail
  if (!acceptsMarketing || !customer.email) return;
  // an already-subscribed buyer has nothing to re-announce, and ticking a box is not the confirmed
  // opt-in a double opt-in earned: SUBSCRIBED is left exactly as it stands, at whatever level
  if (customer.emailMarketingState === "SUBSCRIBED") return;
  const locked = await tx.$queryRaw<{ state: string }[]>`
    SELECT "emailMarketingState"::text AS state FROM "Customer" WHERE "id" = ${customer.id} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!locked[0] || locked[0].state === "SUBSCRIBED") return;
  await applyMarketingConsent(tx, storeId, customer.id, { state: "SUBSCRIBED", optInLevel: "SINGLE_OPT_IN" }, null, { source: "checkout" });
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
