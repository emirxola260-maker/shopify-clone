import "server-only";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { invalidate, tags } from "@/server/cache";
import { UserError } from "@/lib/action";
import { formatMoney, minorUnitDigits } from "@/lib/money";
import { deleteProducts, saveProduct } from "@/server/modules/products";
import type { ProductInput } from "@/lib/schemas/product";
import {
  creditGiftCard,
  debitGiftCard,
  decryptGiftCardCode,
  findGiftCardByCode,
  formatGiftCardCode,
  getGiftCard,
  issueGiftCard,
  normalizeGiftCardCode,
  setGiftCardEnabled,
  updateGiftCard,
} from "./index";

/**
 * Gift cards admin (Products › Gift cards): the staff-facing operations on top of the gift card
 * service in ./index — issuing from the admin (with the optional email), editing, deactivating,
 * balance adjustments with a reason, re-sending, and gift card products. Every function takes the
 * store id and only ever reads or writes rows of that store; callers check the staff permission.
 */

type Tx = Prisma.TransactionClient;

/** Most a card may hold (the issuing schema's limit), so credits can't overflow the balance column. */
export const GIFT_CARD_MAX_VALUE = 100_000_000;
const DAY_MS = 86_400_000;

/** A user-facing error about one input field; the gift card actions return it as fieldErrors. */
export class GiftCardFieldError extends UserError {
  fieldErrors: Record<string, string[]>;
  constructor(field: string, message: string) {
    super(message);
    this.fieldErrors = { [field]: [message] };
  }
}

function prismaCode(e: unknown) {
  return e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : null;
}

/** Midnight UTC of today: expiry dates are calendar dates, valid through the end of that day (UTC). */
function startOfTodayUtc(now = new Date()) {
  return Math.floor(now.getTime() / DAY_MS) * DAY_MS;
}

function logEvent(client: Tx | typeof db, storeId: string, giftCardId: string, action: string, message: string, userId: string | null) {
  return client.event.create({ data: { storeId, subjectType: "GIFT_CARD", subjectId: giftCardId, action, message, userId, attributeToUser: Boolean(userId) } });
}

// ───────────────────────── schemas ─────────────────────────

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use ${max} characters or fewer`)
    .nullish()
    .transform((v) => v || null);

const optionalId = z
  .string()
  .trim()
  .max(64)
  .nullish()
  .transform((v) => v || null);

/** "YYYY-MM-DD" (or empty/null for no date) → a Date at midnight UTC. */
const optionalDate = z
  .union([z.literal(""), z.iso.date("Enter a valid date")])
  .nullish()
  .transform((v) => (v ? new Date(`${v}T00:00:00.000Z`) : null));

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Use 254 characters or fewer")
  .refine((v) => v === "" || z.email().safeParse(v).success, "Enter a valid email")
  .nullish()
  .transform((v) => v || null);

const amountSchema = z
  .number({ error: "Enter an amount" })
  .int("Enter an amount")
  .min(1, "Enter an amount greater than zero")
  .max(GIFT_CARD_MAX_VALUE, "That amount is too large for a gift card");

export const adminIssueGiftCardSchema = z.object({
  initialValue: amountSchema,
  /** empty: a code is generated */
  code: z
    .string()
    .trim()
    .max(64, "Codes use 8 to 32 letters and numbers")
    .nullish()
    .transform((v) => (v ? normalizeGiftCardCode(v) : null))
    .refine((v) => v === null || /^[A-Z0-9]{8,32}$/.test(v), "Codes use 8 to 32 letters and numbers"),
  customerId: optionalId,
  expiresOn: optionalDate,
  recipientEmail: optionalEmail,
  recipientPreferredName: optionalText(255),
  recipientMessage: optionalText(1000),
  note: optionalText(1000),
  /** email the card (to the recipient, else the customer) once it is issued */
  notify: z.boolean().default(false),
});
export type AdminIssueGiftCardInput = z.output<typeof adminIssueGiftCardSchema>;

export const editGiftCardSchema = z.object({
  note: optionalText(1000),
  expiresOn: optionalDate,
  customerId: optionalId,
});
export type EditGiftCardInput = z.output<typeof editGiftCardSchema>;

export const adjustGiftCardSchema = z.object({
  direction: z.enum(["CREDIT", "DEBIT"], { error: "Choose whether to add or remove" }),
  amount: amountSchema,
  reason: z.string().trim().min(1, "Enter a reason for the adjustment").max(500, "Use 500 characters or fewer"),
});
export type AdjustGiftCardInput = z.output<typeof adjustGiftCardSchema>;

export const resendGiftCardSchema = z.object({ to: optionalEmail });

export const giftCardProductSchema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(255, "Use 255 characters or fewer"),
  denominations: z
    .array(amountSchema, { error: "Add at least one denomination" })
    .min(1, "Add at least one denomination")
    .max(20, "Use up to 20 denominations")
    .refine((list) => new Set(list).size === list.length, "Each denomination can only be listed once"),
});
export type GiftCardProductInput = z.output<typeof giftCardProductSchema>;

// ───────────────────────── issuing ─────────────────────────

/**
 * Issue a card from the admin. Returns the full code once (formatted in groups of four) for the
 * issuer to copy; only its hash, encrypted copy and last four characters are stored. With
 * `notify`, the GIFT_CARD_CREATED email is queued in the same transaction.
 */
export async function issueGiftCardFromAdmin(storeId: string, input: AdminIssueGiftCardInput, userId: string | null) {
  if (input.expiresOn && input.expiresOn.getTime() < startOfTodayUtc()) throw new GiftCardFieldError("expiresOn", "Choose today or a later date");
  const customer = input.customerId ? await db.customer.findFirst({ where: { id: input.customerId, storeId }, select: { id: true, email: true } }) : null;
  if (input.customerId && !customer) throw new GiftCardFieldError("customerId", "That customer doesn't exist");
  // the email job sends to the recipient first, then the customer
  const sendTo = input.recipientEmail ?? customer?.email ?? null;
  if (input.notify && !sendTo) throw new GiftCardFieldError("notify", "Add a recipient email or a customer with an email to send the gift card");
  if (input.code && (await findGiftCardByCode(db, storeId, input.code))) throw new GiftCardFieldError("code", "A gift card with this code already exists");

  let result: { id: string; code: string; lastCharacters: string; sentTo: string | null };
  try {
    result = await db.$transaction(async (tx) => {
      const { giftCard, code } = await issueGiftCard(
        tx,
        storeId,
        {
          initialValue: input.initialValue,
          code: input.code,
          customerId: input.customerId,
          note: input.note,
          expiresOn: input.expiresOn,
          recipientEmail: input.recipientEmail,
          recipientPreferredName: input.recipientPreferredName,
          recipientMessage: input.recipientMessage,
        },
        { userId },
      );
      if (input.notify && sendTo) {
        await enqueue(tx, "SEND_EMAIL", { kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, { storeId, uniqueKey: `gift-card-created:${giftCard.id}` });
        await logEvent(tx, storeId, giftCard.id, "notification_sent", `Gift card emailed to ${sendTo}`, userId);
      }
      return { id: giftCard.id, code: formatGiftCardCode(code), lastCharacters: giftCard.lastCharacters, sentTo: input.notify ? sendTo : null };
    });
  } catch (e) {
    // the same custom code issued at the same moment by someone else
    if (prismaCode(e) === "P2002") throw new GiftCardFieldError("code", "A gift card with this code already exists");
    throw e;
  }
  if (result.sentTo) kickJobs();
  return result;
}

// ───────────────────────── reading ─────────────────────────

/** The card with its ledger, timeline events and who issued it (null when not in this store). */
export async function getGiftCardDetail(storeId: string, id: string) {
  const card = await getGiftCard(storeId, id);
  if (!card) return null;
  const events = await db.event.findMany({ where: { storeId, subjectType: "GIFT_CARD", subjectId: id, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 });
  const userIds = [...new Set([card.createdByUserId, ...events.map((e) => e.userId)].filter((x): x is string => Boolean(x)))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return {
    card,
    createdByName: card.createdByUserId ? (userName.get(card.createdByUserId) ?? null) : null,
    events: events.map((e) => ({ id: e.id, action: e.action, message: e.message, createdAt: e.createdAt, critical: e.criticalAlert, userName: e.userId ? (userName.get(e.userId) ?? null) : null })),
  };
}

/** Store customers matching every word of `q` in their name, email or phone (customer picker). */
export async function searchGiftCardCustomers(storeId: string, q: string, take = 8) {
  const words = q.trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 3);
  const rows = await db.customer.findMany({
    where: {
      storeId,
      ...(words.length
        ? {
            AND: words.map((w) => ({
              OR: [{ email: { contains: w, mode: "insensitive" as const } }, { firstName: { contains: w, mode: "insensitive" as const } }, { lastName: { contains: w, mode: "insensitive" as const } }, { phone: { contains: w } }],
            })),
          }
        : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take,
    select: { id: true, firstName: true, lastName: true, email: true, phone: true },
  });
  return rows;
}

// ───────────────────────── changes ─────────────────────────

/** Expiry, internal note and customer (all three are written, as the form shows them). */
export async function editGiftCard(storeId: string, id: string, input: EditGiftCardInput, userId: string | null) {
  const current = await db.giftCard.findFirst({ where: { id, storeId }, select: { expiresOn: true } });
  if (!current) throw new UserError("Gift card not found");
  // an expired card may keep its date while its note changes, but a new date can't be in the past
  const unchanged = input.expiresOn?.getTime() === current.expiresOn?.getTime();
  if (input.expiresOn && !unchanged && input.expiresOn.getTime() < startOfTodayUtc()) throw new GiftCardFieldError("expiresOn", "Choose today or a later date");
  if (input.customerId && !(await db.customer.findFirst({ where: { id: input.customerId, storeId }, select: { id: true } }))) throw new GiftCardFieldError("customerId", "That customer doesn't exist");
  await updateGiftCard(storeId, id, { note: input.note, expiresOn: input.expiresOn, customerId: input.customerId }, userId);
}

/** Deactivate or reactivate. A card already in that state is left alone (no duplicate timeline entry). */
export async function setGiftCardActive(storeId: string, id: string, active: boolean, userId: string | null) {
  const card = await db.giftCard.findFirst({ where: { id, storeId }, select: { enabled: true, deactivatedAt: true } });
  if (!card) throw new UserError("Gift card not found");
  const isActive = card.enabled && !card.deactivatedAt;
  if (isActive === active) return { changed: false };
  await setGiftCardEnabled(storeId, id, active, userId);
  return { changed: true };
}

/**
 * Credit or debit the balance by hand, with the reason on the ledger row and the timeline. Runs under
 * the card's row lock (like checkout debits), so the balance never goes below zero.
 */
export async function adjustGiftCardBalance(storeId: string, id: string, input: AdjustGiftCardInput, userId: string | null) {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ balance: number; currencyCode: string }[]>`SELECT "balance", "currencyCode" FROM "GiftCard" WHERE "id" = ${id} AND "storeId" = ${storeId} FOR UPDATE`;
    const card = rows[0];
    if (!card) throw new UserError("Gift card not found");
    const money = (n: number) => formatMoney(n, card.currencyCode);
    const note = `Adjustment: ${input.reason}`;
    let balance: number;
    if (input.direction === "DEBIT") {
      if (input.amount > card.balance) throw new GiftCardFieldError("amount", `The balance is ${money(card.balance)}. A gift card's balance can't go below zero.`);
      const taken = await debitGiftCard(tx, storeId, id, input.amount, { note });
      if (taken !== input.amount) throw new Error(`Gift card ${id}: debited ${taken} instead of ${input.amount}`);
      balance = card.balance - input.amount;
    } else {
      if (card.balance + input.amount > GIFT_CARD_MAX_VALUE) throw new GiftCardFieldError("amount", `A gift card can hold up to ${money(GIFT_CARD_MAX_VALUE)}`);
      await creditGiftCard(tx, storeId, id, input.amount, { note });
      balance = card.balance + input.amount;
    }
    const verb = input.direction === "CREDIT" ? "increased" : "reduced";
    await logEvent(tx, storeId, id, "balance_adjusted", `Balance ${verb} by ${money(input.amount)} to ${money(balance)}. Reason: ${input.reason}`, userId);
    return { balance, currencyCode: card.currencyCode };
  });
}

/**
 * Email the card again: to `to`, else its recipient, customer or the buyer of its order (where the
 * email job would send it). Returns the address it went to.
 */
export async function resendGiftCard(storeId: string, id: string, to: string | null, userId: string | null) {
  const card = await db.giftCard.findFirst({
    where: { id, storeId },
    select: {
      id: true,
      enabled: true,
      deactivatedAt: true,
      codeEncrypted: true,
      recipientEmail: true,
      customer: { select: { email: true } },
      order: { select: { email: true, customer: { select: { emailMarketingState: true } } } },
    },
  });
  if (!card) throw new UserError("Gift card not found");
  if (!card.enabled || card.deactivatedAt) throw new UserError("Reactivate the gift card before sending it");
  if (!decryptGiftCardCode(card.codeEncrypted)) throw new UserError("This gift card's code can't be recovered, so it can't be sent again. Issue a new gift card instead.");
  // `Order.email` survives a redaction because it is the record of the sale, which makes it the one
  // address an erased customer must never be written to again. Falling through to it here would be
  // the store mailing someone who asked never to hear from it: the resend asks for an address
  // instead, and the send path suppresses it too if one is typed.
  const orderEmail = card.order?.customer?.emailMarketingState === "REDACTED" ? null : card.order?.email;
  const target = to ?? card.recipientEmail ?? card.customer?.email ?? orderEmail ?? null;
  if (!target) throw new GiftCardFieldError("to", "Enter an email to send the gift card to");
  await db.$transaction(async (tx) => {
    // one pending send per address: a double click doesn't send twice, a later resend sends again
    await enqueue(tx, "SEND_EMAIL", { kind: "GIFT_CARD_CREATED", giftCardId: id, to: target }, { storeId, uniqueKey: `gift-card-resend:${id}:${target}` });
    await logEvent(tx, storeId, id, "notification_resent", `Gift card emailed to ${target}`, userId);
  });
  kickJobs();
  return { to: target };
}

/** Store-level "Accept gift cards at checkout" (Store.giftCardsEnabled). */
export async function setGiftCardsAccepted(storeId: string, accepted: boolean, userId: string | null) {
  await db.$transaction(async (tx) => {
    await tx.store.update({ where: { id: storeId }, data: { giftCardsEnabled: accepted } });
    await tx.event.create({
      data: { storeId, subjectType: "STORE", subjectId: storeId, action: "gift_cards_setting", message: accepted ? "Gift cards turned on at checkout" : "Gift cards turned off at checkout", userId, attributeToUser: Boolean(userId) },
    });
  });
  invalidate(tags.store(storeId));
}

// ───────────────────────── gift card products ─────────────────────────

/** "$25" for whole amounts, "$12.50" otherwise: the storefront's denomination labels. */
export function denominationLabel(amount: number, currency: string) {
  const digits = minorUnitDigits(currency);
  const whole = amount % 10 ** digits === 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: whole ? 0 : digits, maximumFractionDigits: digits }).format(amount / 10 ** digits);
}

export async function listGiftCardProducts(storeId: string) {
  return db.product.findMany({
    where: { storeId, isGiftCard: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 100,
    select: {
      id: true,
      title: true,
      handle: true,
      status: true,
      publishedAt: true,
      featuredMedia: { select: { alt: true, mediaFile: { select: { url: true, alt: true } } } },
      variants: { orderBy: { position: "asc" }, select: { price: true } },
    },
  });
}

/**
 * A gift card product: one "Denomination" option with a variant per amount (not tracked, no
 * shipping, not taxable), saved through the products service as a draft, then flagged as a gift
 * card and published in one step so it is never on sale as an ordinary product.
 */
export async function createGiftCardProduct(storeId: string, input: GiftCardProductInput, userId: string | null) {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { name: true, currencyCode: true, weightUnit: true } });
  const amounts = [...input.denominations].sort((a, b) => a - b);
  const labels = amounts.map((a) => denominationLabel(a, store.currencyCode));
  if (new Set(labels).size !== labels.length) throw new GiftCardFieldError("denominations", "Each denomination can only be listed once");
  const product: ProductInput = {
    title: input.title,
    handle: "",
    descriptionHtml: "",
    status: "DRAFT",
    vendor: store.name,
    productType: "Gift card",
    tags: [],
    seoTitle: null,
    seoDescription: null,
    templateSuffix: null,
    options: [{ name: "Denomination", values: labels.map((name) => ({ name })) }],
    variants: amounts.map((price, i) => ({
      optionValues: [labels[i]],
      price,
      compareAtPrice: null,
      unitCost: null,
      sku: null,
      barcode: null,
      taxable: false,
      inventoryPolicy: "DENY",
      tracked: false,
      requiresShipping: false,
      weightGrams: 0,
      weightUnit: store.weightUnit,
      mediaFileId: null,
      inventory: [],
    })),
    mediaFileIds: [],
    collectionIds: [],
  };
  const saved = await saveProduct(storeId, null, product, userId);
  try {
    await db.$transaction(async (tx) => {
      await tx.product.update({ where: { id: saved.id }, data: { isGiftCard: true, status: "ACTIVE", publishedAt: new Date() } });
      await tx.event.create({
        data: { storeId, subjectType: "PRODUCT", subjectId: saved.id, action: "gift_card_product", message: `Gift card product "${input.title}" was published`, userId, attributeToUser: Boolean(userId) },
      });
    });
  } catch (e) {
    // don't leave a half-made draft behind
    await deleteProducts(storeId, [saved.id], userId).catch(() => {});
    throw e;
  }
  invalidate(tags.products(storeId), tags.product(saved.id), tags.collections(storeId));
  return { id: saved.id, handle: saved.handle };
}
