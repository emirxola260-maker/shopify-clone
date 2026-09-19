import "server-only";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { formatMoney } from "@/lib/money";
import { logOrderEvent } from "@/server/modules/orders/core";
import { createFulfillment } from "@/server/modules/orders/operations";
import { giftCardRecipientFrom } from "@/server/modules/cart/attributes";
import { issueGiftCard } from "./index";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/**
 * Who the merchant's timeline says the cards went to, which is not always the buyer.
 *
 * Counted by address, not by card: one recipient can receive several cards (a gift card line of
 * quantity two is two identical cards to one person), and "their recipients" for a single named
 * person would be the timeline telling the merchant something that did not happen.
 */
function emailedTo(cards: { toRecipient: boolean; recipientEmail: string | null }[]) {
  const named = cards.filter((c) => c.toRecipient);
  if (named.length === 0) return "the customer";
  const people = new Set(named.map((c) => c.recipientEmail)).size;
  if (named.length === cards.length) return people === 1 ? "the recipient" : "their recipients";
  return people === 1 ? "the customer and the named recipient" : "the customer and the named recipients";
}

/**
 * Issue the gift cards bought on a paid order (job GIFT_CARD_ISSUE): one card per unit of each
 * gift card line, emailed to whoever the line is addressed to, then the gift card lines are
 * fulfilled. Idempotent: the order row lock and the per-line count of issued cards make re-runs
 * issue only what is missing.
 *
 * A line bought for somebody else carries their address, name and message in `customAttributes`,
 * written by the storefront's add-to-cart and frozen into the order by the checkout snapshot. They
 * go straight onto the card, and from there the mailer does the rest: `GiftCard.recipientEmail` is
 * what it addresses and what makes it print the sender's message. One recipient per line — a line
 * of two sends two identical cards to one person, and buying for two people is two lines, which is
 * what the cart's `(cartId, variantId, attributesKey)` unique is for.
 */
export async function issueGiftCardsForOrder(orderId: string) {
  const issued = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, storeId: true, name: true, currencyCode: true, customerId: true, cancelledAt: true, financialStatus: true, lineItems: { where: { isGiftCard: true }, include: { _count: { select: { giftCards: true } } } } },
    });
    if (!order || order.cancelledAt || order.financialStatus !== "PAID") return [];
    const cards: { id: string; value: number; toRecipient: boolean; recipientEmail: string | null }[] = [];
    for (const line of order.lineItems) {
      const missing = line.currentQuantity - line._count.giftCards;
      // null when the buyer kept the card: `customerId` alone then decides where it is emailed
      const recipient = giftCardRecipientFrom(line.customAttributes);
      for (let i = 0; i < missing; i++) {
        const { giftCard } = await issueGiftCard(
          tx,
          order.storeId,
          {
            initialValue: line.originalUnitPrice,
            // the card stays the buyer's record of what they bought; only where it is *sent* moves
            customerId: order.customerId,
            recipientEmail: recipient?.recipientEmail ?? null,
            recipientPreferredName: recipient?.recipientPreferredName ?? null,
            recipientMessage: recipient?.recipientMessage ?? null,
          },
          { orderId: order.id, lineItemId: line.id, currencyCode: order.currencyCode },
        );
        await enqueue(tx, "SEND_EMAIL", { kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, { storeId: order.storeId, uniqueKey: `gift-card-created:${giftCard.id}` });
        cards.push({ id: giftCard.id, value: line.originalUnitPrice, toRecipient: Boolean(recipient), recipientEmail: recipient?.recipientEmail ?? null });
      }
    }
    if (cards.length) {
      const total = cards.reduce((s, c) => s + c.value, 0);
      await logOrderEvent(
        tx,
        order.storeId,
        order.id,
        "gift_cards_issued",
        `${cards.length} gift card${cards.length === 1 ? "" : "s"} worth ${formatMoney(total, order.currencyCode)} issued and emailed to ${emailedTo(cards)}`,
      );
    }
    return cards;
  }, TX_OPTIONS);

  await fulfillGiftCardLines(orderId);
  return issued.length;
}

/** Gift cards are delivered by email, so their lines are fulfilled as soon as the cards exist. */
async function fulfillGiftCardLines(orderId: string) {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      cancelledAt: true,
      fulfillmentOrders: {
        where: { status: { in: ["OPEN", "IN_PROGRESS"] } },
        select: { id: true, lineItems: { where: { remainingQuantity: { gt: 0 }, lineItem: { isGiftCard: true } }, select: { id: true, remainingQuantity: true, lineItem: { select: { currentQuantity: true, _count: { select: { giftCards: true } } } } } } },
      },
    },
  });
  if (!order || order.cancelledAt) return;
  for (const fo of order.fulfillmentOrders) {
    // only units whose card was issued
    const lines = fo.lineItems.map((l) => ({ fulfillmentOrderLineItemId: l.id, quantity: Math.min(l.remainingQuantity, l.lineItem._count.giftCards) })).filter((l) => l.quantity > 0);
    if (!lines.length) continue;
    try {
      await createFulfillment(order.storeId, orderId, { fulfillmentOrderId: fo.id, lines, notifyCustomer: false }, null);
    } catch (e) {
      // a hold or a concurrent fulfillment: the cards are issued either way; staff can fulfill by hand
      console.error(`[gift-cards] could not fulfill gift card lines of order ${orderId}`, e);
    }
  }
}
