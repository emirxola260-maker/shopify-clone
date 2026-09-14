import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from "node:crypto";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { formatMoney } from "@/lib/money";

/**
 * Gift cards (docs/PLAN.md A.12, Appendix C "gift cards" and E "refunds to gift cards").
 *
 * A code is 16 characters from an alphabet without look-alikes (80 bits of entropy). The database
 * keeps its sha256 for lookups and an AES-256-GCM copy (key derived from the server secret) so the
 * code can be re-sent to its recipient; the admin only ever shows the last four characters.
 * Every balance change goes through debitGiftCard/creditGiftCard under a row lock and leaves a
 * GiftCardTransaction, so the balance always equals the ledger.
 */

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 16;

export function generateGiftCardCode() {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** Codes are typed with spaces or dashes and in any case: compare them without those. */
export function normalizeGiftCardCode(raw: string) {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** "ABCD EFGH JKLM NPQR" */
export function formatGiftCardCode(code: string) {
  return normalizeGiftCardCode(code).replace(/(.{4})(?=.)/g, "$1 ");
}

/** True when an entered code has the shape of a gift card code (checked before looking it up). */
export function looksLikeGiftCardCode(raw: string) {
  return /^[A-Z0-9]{8,32}$/.test(normalizeGiftCardCode(raw));
}

export function hashGiftCardCode(code: string) {
  return createHash("sha256").update(normalizeGiftCardCode(code)).digest("hex");
}

function encryptionKey() {
  const secret = process.env.GIFT_CARD_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("GIFT_CARD_SECRET or BETTER_AUTH_SECRET must be set to issue gift cards");
  return createHash("sha256").update(`shopcraft:gift-card:${secret}`).digest();
}

export function encryptGiftCardCode(code: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(normalizeGiftCardCode(code), "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

export function decryptGiftCardCode(payload: string | null) {
  if (!payload) return null;
  const [version, iv, tag, data] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function logGiftCardEvent(client: Client, storeId: string, giftCardId: string, action: string, message: string, userId: string | null = null) {
  await client.event.create({ data: { storeId, subjectType: "GIFT_CARD", subjectId: giftCardId, action, message, userId, attributeToUser: Boolean(userId) } });
}

// ───────────────────────── issuing ─────────────────────────

export const issueGiftCardSchema = z.object({
  initialValue: z.number().int().min(1, "Enter an amount").max(100_000_000),
  code: z
    .string()
    .trim()
    .transform(normalizeGiftCardCode)
    .refine((c) => c === "" || /^[A-Z0-9]{8,32}$/.test(c), "Codes use 8 to 32 letters and numbers")
    .nullish(),
  customerId: z.string().nullish(),
  note: z.string().trim().max(1000).nullish(),
  expiresOn: z.coerce.date().nullish(),
  recipientEmail: z.email("Enter a valid email").nullish().or(z.literal("").transform(() => null)),
  recipientPreferredName: z.string().trim().max(255).nullish(),
  recipientMessage: z.string().trim().max(1000).nullish(),
});
export type IssueGiftCardInput = z.input<typeof issueGiftCardSchema>;

/**
 * Create a gift card with its opening CREDIT. Returns the code in clear once (for the issuer to
 * show or email); only its hash, last four characters and encrypted copy are stored.
 */
export async function issueGiftCard(
  client: Client,
  storeId: string,
  raw: IssueGiftCardInput,
  opts: { userId?: string | null; orderId?: string | null; lineItemId?: string | null; currencyCode?: string } = {},
) {
  const input = issueGiftCardSchema.parse(raw);
  const store = await client.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true } });
  if (input.customerId && !(await client.customer.findFirst({ where: { id: input.customerId, storeId }, select: { id: true } }))) throw new UserError("That customer doesn't exist");
  const chosen = input.code || null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = chosen ?? generateGiftCardCode();
    const codeHash = hashGiftCardCode(code);
    if (await client.giftCard.findUnique({ where: { storeId_codeHash: { storeId, codeHash } }, select: { id: true } })) {
      if (chosen) throw new UserError("A gift card with this code already exists");
      continue;
    }
    const card = await client.giftCard.create({
      data: {
        storeId,
        codeHash,
        codeEncrypted: encryptGiftCardCode(code),
        lastCharacters: code.slice(-4),
        initialValue: input.initialValue,
        balance: input.initialValue,
        currencyCode: opts.currencyCode ?? store.currencyCode,
        customerId: input.customerId ?? null,
        note: input.note ?? null,
        expiresOn: input.expiresOn ?? null,
        orderId: opts.orderId ?? null,
        lineItemId: opts.lineItemId ?? null,
        recipientEmail: input.recipientEmail ?? null,
        recipientPreferredName: input.recipientPreferredName ?? null,
        recipientMessage: input.recipientMessage ?? null,
        createdByUserId: opts.userId ?? null,
      },
    });
    await client.giftCardTransaction.create({ data: { storeId, giftCardId: card.id, kind: "CREDIT", amount: input.initialValue, note: opts.orderId ? "Purchased" : "Issued", orderId: opts.orderId ?? null } });
    await logGiftCardEvent(client, storeId, card.id, "issued", `Gift card issued for ${formatMoney(input.initialValue, card.currencyCode)}`, opts.userId ?? null);
    return { giftCard: card, code };
  }
  throw new Error("Could not generate a unique gift card code");
}

// ───────────────────────── redemption ─────────────────────────

export type GiftCardRejection = "NOT_FOUND" | "DISABLED" | "EXPIRED" | "EMPTY" | "CURRENCY";

export function giftCardRejectionMessage(reason: GiftCardRejection) {
  switch (reason) {
    case "NOT_FOUND":
      return "Enter a valid discount code or gift card";
    case "DISABLED":
      return "This gift card has been deactivated";
    case "EXPIRED":
      return "This gift card has expired";
    case "EMPTY":
      return "This gift card has no balance left";
    case "CURRENCY":
      return "This gift card can't be used in this currency";
  }
}

/** Why a card can't be spent right now (null when it can). */
export function giftCardProblem(card: { enabled: boolean; deactivatedAt: Date | null; expiresOn: Date | null; balance: number; currencyCode: string }, currencyCode: string, now: Date): GiftCardRejection | null {
  if (!card.enabled || card.deactivatedAt) return "DISABLED";
  // expiresOn is a calendar date: the card works through the end of that day (UTC)
  if (card.expiresOn && card.expiresOn.getTime() + 86_400_000 <= now.getTime()) return "EXPIRED";
  if (card.balance <= 0) return "EMPTY";
  if (card.currencyCode !== currencyCode) return "CURRENCY";
  return null;
}

export async function findGiftCardByCode(client: Client, storeId: string, code: string) {
  return client.giftCard.findUnique({ where: { storeId_codeHash: { storeId, codeHash: hashGiftCardCode(code) } } });
}

/**
 * Take up to `amount` from a card under a row lock. Returns what was actually taken (the balance
 * may have dropped since the checkout priced it); records a DEBIT for that amount.
 */
export async function debitGiftCard(tx: Tx, storeId: string, giftCardId: string, amount: number, ref: { orderId?: string | null; note?: string | null } = {}) {
  const rows = await tx.$queryRaw<{ balance: number }[]>`SELECT "balance" FROM "GiftCard" WHERE "id" = ${giftCardId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) return 0;
  const used = Math.max(0, Math.min(rows[0].balance, amount));
  if (used === 0) return 0;
  await tx.giftCard.update({ where: { id: giftCardId }, data: { balance: { decrement: used } } });
  await tx.giftCardTransaction.create({ data: { storeId, giftCardId, kind: "DEBIT", amount: used, orderId: ref.orderId ?? null, note: ref.note ?? null } });
  return used;
}

/**
 * Spend a card on an order under a row lock: re-checks that it can still be spent (a checkout
 * priced it earlier) and takes up to `amount`. Returns what was taken and why it fell short.
 */
export async function spendGiftCard(tx: Tx, storeId: string, giftCardId: string, amount: number, ref: { orderId: string; orderName: string; currencyCode: string; now: Date }) {
  const rows = await tx.$queryRaw<{ id: string; balance: number; enabled: boolean; deactivatedAt: Date | null; expiresOn: Date | null; currencyCode: string; lastCharacters: string }[]>`
    SELECT "id", "balance", "enabled", "deactivatedAt", "expiresOn", "currencyCode", "lastCharacters" FROM "GiftCard" WHERE "id" = ${giftCardId} AND "storeId" = ${storeId} FOR UPDATE`;
  const card = rows[0];
  if (!card) return { used: 0, lastCharacters: null, problem: "NOT_FOUND" as GiftCardRejection };
  const problem = giftCardProblem(card, ref.currencyCode, ref.now);
  if (problem && problem !== "EMPTY") return { used: 0, lastCharacters: card.lastCharacters, problem };
  const used = Math.max(0, Math.min(card.balance, amount));
  if (used > 0) {
    await tx.giftCard.update({ where: { id: giftCardId }, data: { balance: { decrement: used } } });
    await tx.giftCardTransaction.create({ data: { storeId, giftCardId, kind: "DEBIT", amount: used, orderId: ref.orderId, note: `Used on order ${ref.orderName}` } });
  }
  return { used, lastCharacters: card.lastCharacters, problem: used < amount ? ("EMPTY" as GiftCardRejection) : null };
}

/** Put money back on a card (refunds, cancellations, admin adjustments). */
export async function creditGiftCard(tx: Tx, storeId: string, giftCardId: string, amount: number, ref: { orderId?: string | null; refundId?: string | null; note?: string | null } = {}) {
  if (amount <= 0) return;
  await tx.$queryRaw`SELECT "id" FROM "GiftCard" WHERE "id" = ${giftCardId} AND "storeId" = ${storeId} FOR UPDATE`;
  await tx.giftCard.update({ where: { id: giftCardId }, data: { balance: { increment: amount } } });
  await tx.giftCardTransaction.create({ data: { storeId, giftCardId, kind: "CREDIT", amount, orderId: ref.orderId ?? null, refundId: ref.refundId ?? null, note: ref.note ?? null } });
}

// ───────────────────────── admin ─────────────────────────

export type GiftCardListQuery = { q?: string; status?: "all" | "enabled" | "disabled" | "expired" | "empty"; page?: number; pageSize?: number };

export async function listGiftCards(storeId: string, query: GiftCardListQuery = {}) {
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const now = new Date();
  const where: Prisma.GiftCardWhereInput = {
    storeId,
    ...(q
      ? {
          OR: [
            { lastCharacters: { equals: normalizeGiftCardCode(q).slice(-4), mode: "insensitive" } },
            ...(looksLikeGiftCardCode(q) ? [{ codeHash: hashGiftCardCode(q) }] : []),
            { customer: { OR: [{ email: { contains: q, mode: "insensitive" } }, { firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }] } },
            { recipientEmail: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
    ...(query.status === "enabled" ? { enabled: true, deactivatedAt: null } : {}),
    ...(query.status === "disabled" ? { OR: [{ enabled: false }, { deactivatedAt: { not: null } }] } : {}),
    ...(query.status === "expired" ? { expiresOn: { lt: now } } : {}),
    ...(query.status === "empty" ? { balance: 0 } : {}),
  };
  const [total, rows] = await Promise.all([
    db.giftCard.count({ where }),
    db.giftCard.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { customer: { select: { id: true, firstName: true, lastName: true, email: true } }, order: { select: { id: true, name: true } } },
    }),
  ]);
  return { total, page, pageSize, rows };
}

export async function getGiftCard(storeId: string, id: string) {
  return db.giftCard.findFirst({
    where: { id, storeId },
    include: {
      customer: { select: { id: true, firstName: true, lastName: true, email: true } },
      order: { select: { id: true, name: true } },
      transactions: { orderBy: { createdAt: "desc" }, include: { order: { select: { id: true, name: true } } } },
    },
  });
}

export const updateGiftCardSchema = z.object({
  note: z.string().trim().max(1000).nullish(),
  expiresOn: z.coerce.date().nullish(),
  customerId: z.string().nullish(),
});

export async function updateGiftCard(storeId: string, id: string, raw: unknown, userId: string | null) {
  const input = updateGiftCardSchema.parse(raw);
  const card = await db.giftCard.findFirst({ where: { id, storeId }, select: { id: true } });
  if (!card) throw new UserError("Gift card not found");
  if (input.customerId && !(await db.customer.findFirst({ where: { id: input.customerId, storeId }, select: { id: true } }))) throw new UserError("That customer doesn't exist");
  await db.$transaction(async (tx) => {
    await tx.giftCard.update({ where: { id }, data: { note: input.note ?? null, expiresOn: input.expiresOn ?? null, customerId: input.customerId ?? null } });
    await logGiftCardEvent(tx, storeId, id, "updated", "Gift card details updated", userId);
  });
}

export async function setGiftCardEnabled(storeId: string, id: string, enabled: boolean, userId: string | null) {
  const card = await db.giftCard.findFirst({ where: { id, storeId }, select: { id: true } });
  if (!card) throw new UserError("Gift card not found");
  await db.$transaction(async (tx) => {
    await tx.giftCard.update({ where: { id }, data: enabled ? { enabled: true, deactivatedAt: null } : { enabled: false, deactivatedAt: new Date() } });
    await logGiftCardEvent(tx, storeId, id, enabled ? "enabled" : "disabled", enabled ? "Gift card reactivated" : "Gift card deactivated", userId);
  });
}

/** The code in clear for re-sending it to the recipient (never shown in the admin). */
export async function revealGiftCardCode(storeId: string, id: string) {
  const card = await db.giftCard.findFirst({ where: { id, storeId }, select: { codeEncrypted: true } });
  return decryptGiftCardCode(card?.codeEncrypted ?? null);
}
