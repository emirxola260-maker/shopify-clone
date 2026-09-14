import "server-only";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import { formatMoney } from "@/lib/money";
import { logOrderEvent } from "@/server/modules/orders/core";
import { createFulfillment } from "@/server/modules/orders/operations";
import { issueGiftCard } from "./index";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/**
 * Issue the gift cards bought on a paid order (job GIFT_CARD_ISSUE): one card per unit of each
 * gift card line, emailed to the buyer, then the gift card lines are fulfilled. Idempotent: the
 * order row lock and the per-line count of issued cards make re-runs issue only what is missing.
 */
export async function issueGiftCardsForOrder(orderId: string) {
  const issued = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, storeId: true, name: true, currencyCode: true, customerId: true, cancelledAt: true, financialStatus: true, lineItems: { where: { isGiftCard: true }, include: { _count: { select: { giftCards: true } } } } },
    });
    if (!order || order.cancelledAt || order.financialStatus !== "PAID") return [];
    const cards: { id: string; value: number }[] = [];
    for (const line of order.lineItems) {
      const missing = line.currentQuantity - line._count.giftCards;
      for (let i = 0; i < missing; i++) {
        const { giftCard } = await issueGiftCard(tx, order.storeId, { initialValue: line.originalUnitPrice, customerId: order.customerId }, { orderId: order.id, lineItemId: line.id, currencyCode: order.currencyCode });
        await enqueue(tx, "SEND_EMAIL", { kind: "GIFT_CARD_CREATED", giftCardId: giftCard.id }, { storeId: order.storeId, uniqueKey: `gift-card-created:${giftCard.id}` });
        cards.push({ id: giftCard.id, value: line.originalUnitPrice });
      }
    }
    if (cards.length) {
      const total = cards.reduce((s, c) => s + c.value, 0);
      await logOrderEvent(tx, order.storeId, order.id, "gift_cards_issued", `${cards.length} gift card${cards.length === 1 ? "" : "s"} worth ${formatMoney(total, order.currencyCode)} issued and emailed to the customer`);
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
