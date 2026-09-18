import "server-only";
import type { EmailSuppressionReason, NotificationKind } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { normalizeEmail } from "@/lib/customers/schemas";
import { findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { actorEventColumns, actorLabel, type NamedActorInput } from "@/server/modules/staff/actor";
import type { NotificationControl } from "./catalog";

/**
 * The addresses a store must not write to again (`EmailSuppression`).
 *
 * A dead address is not a delivery problem, it is a reputation problem: mailbox providers judge a
 * sender by how much of its mail bounces or gets reported, and a campaign that mails the same dead
 * address every week spends the reputation that order confirmations depend on. So a hard bounce or
 * a spam complaint stops this store's email to that address until a person decides otherwise.
 *
 * Three rules hold everywhere in this file, and each one is a way of getting it wrong:
 *
 *  1. **Every address is folded with `normalizeEmail()` before it is written or looked up.** Two
 *     spellings of one mailbox are one mailbox. The table carries a second, case-folded unique index
 *     (`EmailSuppression_storeId_email_lower_key`, groundwork) so forgetting is loud instead of
 *     silent: a writer that skipped the fold collides rather than adding a row nobody reads.
 *  2. **A folded address is compared with `=`, never with Prisma's `mode: "insensitive"`**, which
 *     compiles to ILIKE — and `_` and `%` are ordinary characters in an email address, not
 *     wildcards. Under ILIKE one bounce for `a_b@example.com` would silence `axb@example.com` too.
 *     The one place a fold cannot be assumed on the stored side is `Customer.email` (rows predating
 *     the fold), and there the comparison is `lower("email")` in raw SQL for the same reason.
 *  3. **A suppression is per store.** One merchant's bounce says nothing about another merchant's
 *     relationship with the same person, so every read and every write here is scoped by `storeId`
 *     and the webhook resolves that store from its own delivery row, never from the payload.
 */

/** What the delivery log says when a send is stopped by the list. */
const REASON_TEXT: Record<EmailSuppressionReason, string> = {
  BOUNCED: "The address bounced permanently, so this store no longer emails it",
  COMPLAINED: "The recipient reported an earlier email as spam",
  MANUAL: "Email to this address was stopped by staff",
};

/** The sentence a skipped or suppressed delivery row carries, and the one the customer page shows. */
export function suppressionReasonText(reason: EmailSuppressionReason): string {
  return REASON_TEXT[reason];
}

export type SuppressionRow = { email: string; reason: EmailSuppressionReason; providerMessageId: string | null; createdAt: Date };

const SELECT = { email: true, reason: true, providerMessageId: true, createdAt: true } as const;

/** The suppression on one address in one store, or null. Folds before it looks. */
export async function emailSuppression(storeId: string, email: string | null | undefined): Promise<SuppressionRow | null> {
  const folded = normalizeEmail(email);
  if (!folded) return null;
  return db.emailSuppression.findUnique({ where: { storeId_email: { storeId, email: folded } }, select: SELECT });
}

/**
 * Which of these addresses this store must not write to, keyed by the *folded* address so a caller
 * holding the recipient in its original spelling can ask with `normalizeEmail()`. One query for the
 * whole recipient list: a staff notification names several addresses and a send may not cost a round
 * trip each.
 */
export async function suppressedAmong(storeId: string, emails: (string | null | undefined)[]): Promise<Map<string, EmailSuppressionReason>> {
  const folded = [...new Set(emails.map(normalizeEmail).filter((e): e is string => Boolean(e)))];
  if (!folded.length) return new Map();
  const rows = await db.emailSuppression.findMany({ where: { storeId, email: { in: folded } }, select: { email: true, reason: true } });
  return new Map(rows.map((r) => [r.email, r.reason]));
}

/**
 * Add an address to the list. Idempotent by design rather than by check: a redelivered webhook, or
 * two bounces for two messages to one address, must leave exactly one row and must not move the
 * `createdAt` that tells staff when this started. The unique constraint is the arbiter, so two
 * concurrent deliveries cannot both win.
 */
export async function suppressEmail(
  storeId: string,
  email: string | null | undefined,
  reason: EmailSuppressionReason,
  opts: { providerMessageId?: string | null } = {},
): Promise<{ email: string; created: boolean } | null> {
  const folded = normalizeEmail(email);
  if (!folded) return null;
  try {
    await db.emailSuppression.create({ data: { storeId, email: folded, reason, providerMessageId: opts.providerMessageId ?? null } });
    return { email: folded, created: true };
  } catch (e) {
    // either unique index (the Prisma-managed one or the case-folded one) means it is already known
    if (!isUniqueViolation(e)) throw e;
    // …but a hard bounce outranks a complaint, and the two no longer have the same effect: a
    // complaint says "stop sending me newsletters" while a bounce says there is nobody there at all,
    // so an address that complained and later bounced must stop receiving even the `control:
    // "always"` mail (`suppressionStopsSend`). The row keeps its `createdAt`: this is the same
    // suppression, better informed.
    if (reason === "BOUNCED") await db.emailSuppression.updateMany({ where: { storeId, email: folded, reason: "COMPLAINED" }, data: { reason } });
    return { email: folded, created: false };
  }
}

/**
 * Does a suppression with this reason stop *this* email?
 *
 * Two exceptions, and both are about an address that still works:
 *
 *  - **The login code is never withheld.** A customer cannot get into their account without it and
 *    they asked for it seconds ago, so a spam complaint must not lock somebody out of their own
 *    account. A dead address simply bounces again, at the rate the auth endpoint allows.
 *  - **A complaint does not stop the mail a customer cannot get any other way.** COMPLAINED means a
 *    working mailbox pressed "spam" — usually on a newsletter — while BOUNCED means the mailbox does
 *    not exist. Treating them the same silenced the three `control: "always"` kinds, so a customer
 *    who reported a campaign and later bought a gift card was charged for a code that was never
 *    sent, with nothing on any screen saying so. A hard bounce still stops those (there is nobody
 *    there to read them) and so does a MANUAL entry, which is a person's own decision.
 */
export function suppressionStopsSend(kind: NotificationKind, control: NotificationControl, reason: EmailSuppressionReason): boolean {
  if (kind === "CUSTOMER_LOGIN_CODE") return false;
  return !(reason === "COMPLAINED" && control === "always");
}

export type SuppressionListRow = SuppressionRow & { customerId: string | null };

/**
 * The addresses this store is not writing to, newest first, with the customer each one belongs to
 * when the store knows them.
 *
 * It exists because a suppression is not a property of a customer: it is keyed on an address, and
 * the address that matters most — the staff notification address that started bouncing — has no
 * `Customer` row at all, so the customer page can never show it. Without this list a bounce on
 * `ops@…` is invisible in the admin and can only be undone with SQL.
 */
export async function listEmailSuppressions(storeId: string, take = 50): Promise<SuppressionListRow[]> {
  const rows = await db.emailSuppression.findMany({ where: { storeId }, orderBy: [{ createdAt: "desc" }, { email: "asc" }], take, select: SELECT });
  if (!rows.length) return [];
  // one query for the whole page: the customer (if any) behind each folded address
  const customers = await db.$queryRaw<{ id: string; email: string }[]>`
    SELECT DISTINCT ON (lower("email")) "id", lower("email") AS "email"
    FROM "Customer"
    WHERE "storeId" = ${storeId} AND lower("email") = ANY(${rows.map((r) => r.email)}::text[])
    ORDER BY lower("email"), "createdAt" ASC`;
  const byEmail = new Map(customers.map((c) => [c.email, c.id]));
  return rows.map((r) => ({ ...r, customerId: byEmail.get(r.email) ?? null }));
}

/**
 * Let staff mail an address again.
 *
 * This exists because the list is written by a machine on a signal nobody in the store controls: a
 * receiving server that answers "Permanent" to a typo, a spam report from a shared mailbox, a
 * mailbox that came back. Without a way out one bad bounce would silence a paying customer — or the
 * address the store's own staff alerts go to — for ever, and the merchant would never learn why
 * their mail stopped arriving.
 *
 * The entry is written to the customer's timeline when the address belongs to one, and to the
 * store's activity log otherwise, which is the same rule the webhook's own events follow.
 */
export async function removeEmailSuppression(storeId: string, email: string | null | undefined, actor: NamedActorInput): Promise<{ removed: boolean; email: string | null }> {
  const folded = normalizeEmail(email);
  if (!folded) return { removed: false, email: null };

  const { count } = await db.emailSuppression.deleteMany({ where: { storeId, email: folded } });
  if (!count) return { removed: false, email: folded };

  const customerId = await customerIdForEmail(storeId, folded);
  await db.event.create({
    data: {
      storeId,
      subjectType: customerId ? "CUSTOMER" : "STORE",
      subjectId: customerId ?? storeId,
      action: "email_suppression_removed",
      message: `${actorLabel(actor)} allowed email to ${folded} again`,
      ...actorEventColumns(actor),
    },
  });
  return { removed: true, email: folded };
}

/**
 * The same, from a customer's page: the address is resolved from the customer row rather than taken
 * from the caller, so that screen's control can only lift a suppression on a person the store
 * already knows.
 */
export async function removeCustomerEmailSuppression(storeId: string, customerId: string, actor: NamedActorInput): Promise<{ removed: boolean; email: string | null }> {
  const customer = await db.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true, email: true } });
  if (!customer?.email) return { removed: false, email: null };
  return removeEmailSuppression(storeId, customer.email, actor);
}

/**
 * The customer in this store whose address is this one, folded on both sides (see rule 2 above).
 *
 * The query itself lives in `findCustomerIdByEmail` (`customers/consent.ts`) and this is the name
 * this file reads best under. It used to be a second copy of that query, word for word, which is
 * one copy too many: rule 2 is only worth writing down once, and two spellings of one lookup are
 * two places for a later hand to reintroduce `mode: "insensitive"` in.
 */
export async function customerIdForEmail(storeId: string, email: string | null | undefined): Promise<string | null> {
  return findCustomerIdByEmail(db, storeId, email);
}

/** P2002: one of the two unique indexes on (storeId, email) already holds this address. */
function isUniqueViolation(e: unknown): boolean {
  return Boolean(e && typeof e === "object" && "code" in e && (e as { code?: unknown }).code === "P2002");
}
