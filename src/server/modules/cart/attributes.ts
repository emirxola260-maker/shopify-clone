import "server-only";
import { createHash } from "node:crypto";
import * as z from "zod";

/**
 * Line attributes: the buyer's own words attached to one cart line, carried through checkout into
 * `LineItem.customAttributes`.
 *
 * `CartLine.attributes` and `CartLine.attributesKey` (prisma/schema.prisma) have existed since
 * Phase 2 with nothing writing them. Exactly one thing writes them now — a gift card bought for
 * somebody else — but the columns are general, so the shape and the identity rule live here rather
 * than inside the gift card code, and the gift card's own three keys are the only gift-card-shaped
 * thing in the file.
 */

export type LineAttribute = { key: string; value: string };

/** Caps, so a crafted request can't put a novel in a cart line. */
const MAX_ATTRIBUTES = 20;
const MAX_KEY = 100;
const MAX_VALUE = 1000;

/**
 * Trim, drop the blanks, cap the sizes. Takes `unknown` because the read side is a Prisma `Json`
 * column, which is whatever was written into it — including by a release that spelled it
 * differently — so a row that is not a list of `{key, value}` strings reads as no attributes rather
 * than as a crash on a checkout page.
 */
export function normalizeLineAttributes(input: unknown): LineAttribute[] {
  if (!Array.isArray(input)) return [];
  const out: LineAttribute[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") continue;
    const { key, value } = entry as { key?: unknown; value?: unknown };
    if (typeof key !== "string" || typeof value !== "string") continue;
    const k = key.trim().slice(0, MAX_KEY);
    const v = value.trim().slice(0, MAX_VALUE);
    if (!k || !v) continue;
    out.push({ key: k, value: v });
    if (out.length === MAX_ATTRIBUTES) break;
  }
  return out;
}

/** Plain codepoint order: `localeCompare` would hash the same pair differently on another machine. */
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The identity half of `@@unique([cartId, variantId, attributesKey])`: two adds of one variant merge
 * into a single line only when they carry exactly the same attributes.
 *
 * A line with none keeps `""` — the column's default, and what every line written before this
 * existed already has — so a plain cart behaves exactly as it always did, while two gift cards
 * addressed to two people can never collapse into one line and lose a recipient.
 *
 * Order is not identity: the pairs are sorted before they are hashed, so the same recipient typed
 * into the form in a different order is the same line. The array *stored* on the row keeps the
 * caller's order, because that is the order it gets printed in.
 */
export function lineAttributesKey(attributes: LineAttribute[]) {
  if (!attributes.length) return "";
  const sorted = [...attributes].sort((a, b) => order(a.key, b.key) || order(a.value, b.value));
  return createHash("sha256")
    .update(JSON.stringify(sorted.map((a) => [a.key, a.value])))
    .digest("hex");
}

// ───────────────────────── gift cards ─────────────────────────

/**
 * The three attributes a gift card bought for somebody else carries. They are buyer-facing labels,
 * not internal keys: they are printed as they stand wherever custom attributes are shown, and they
 * are what a merchant reads on the order.
 */
export const GIFT_CARD_RECIPIENT_EMAIL = "Recipient email";
export const GIFT_CARD_RECIPIENT_NAME = "Recipient name";
export const GIFT_CARD_MESSAGE = "Gift message";

export type GiftCardRecipientInput = { email: string; name?: string | null; message?: string | null };

/**
 * Who a gift card is being bought for, as the buyer typed it. Lives here with the keys rather than
 * in the Server Action, because a `"use server"` module may only export async functions — and the
 * one rule in it that is not obvious deserves a test of its own.
 *
 * The limits mirror `issueGiftCardSchema` (src/server/modules/gift-cards/index.ts): these three
 * values end up in exactly those three columns, and a value accepted here must not be refused at
 * the far end of the checkout.
 *
 * The address is trimmed and folded before it is validated, which the staff-facing schema does not
 * do and this one has to. It is typed by a shopper: pasting an address out of a mail client brings
 * a trailing space with it, and `z.email` alone would tell them a perfectly good address is
 * invalid. Folding is the other half — the mailer suppresses a card to an erased buyer by comparing
 * the resolved address with `Order.email` exactly (notifications/index.tsx), so a buyer who
 * addressed a card to `Sam@Example.com` while checking out as `sam@example.com` would have built an
 * address that is theirs and yet not string-equal to it. Same rule as every other buyer-typed
 * address on the storefront (src/lib/schemas/reviews.ts).
 */
export const giftCardRecipientSchema = z.object({
  email: z.string().trim().toLowerCase().max(254, "Use a shorter email address").pipe(z.email("Enter a valid email address for the person receiving this gift card")),
  name: z.string().trim().max(255, "Keep the recipient's name under 255 characters").nullish(),
  message: z.string().trim().max(1000, "Keep the gift message under 1000 characters").nullish(),
});

/**
 * The attributes for one gift card line. The email is what makes it a gift for somebody else.
 *
 * Folded here as well as in the schema above, because this is the last hand the address passes
 * through before it becomes `GiftCard.recipientEmail`, and a caller that built one without the
 * schema (a future cart route) must not be able to store a case-variant of the buyer's own address.
 */
export function giftCardRecipientAttributes(recipient: GiftCardRecipientInput): LineAttribute[] {
  return normalizeLineAttributes([
    { key: GIFT_CARD_RECIPIENT_EMAIL, value: recipient.email.trim().toLowerCase() },
    { key: GIFT_CARD_RECIPIENT_NAME, value: recipient.name ?? "" },
    { key: GIFT_CARD_MESSAGE, value: recipient.message ?? "" },
  ]);
}

/**
 * Read a recipient back off a line's attributes, in the shape `issueGiftCard` takes.
 *
 * Null when no address was named, and deliberately so: without an address there is nobody else to
 * send to, `GiftCard.recipientEmail` is what both the mailer and the erasure check key on
 * (notifications/index.tsx), and a name or a message on their own would make the card *look*
 * addressed elsewhere while still landing in the buyer's inbox.
 */
export function giftCardRecipientFrom(attributes: unknown) {
  const byKey = new Map(normalizeLineAttributes(attributes).map((a) => [a.key, a.value]));
  const recipientEmail = byKey.get(GIFT_CARD_RECIPIENT_EMAIL);
  if (!recipientEmail) return null;
  return {
    recipientEmail,
    recipientPreferredName: byKey.get(GIFT_CARD_RECIPIENT_NAME) ?? null,
    recipientMessage: byKey.get(GIFT_CARD_MESSAGE) ?? null,
  };
}
