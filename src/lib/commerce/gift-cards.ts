/**
 * How applied gift cards pay for a checkout (docs/PLAN.md Appendix C "gift cards"). Pure.
 *
 * - Gift cards pay after discounts, shipping and taxes: they lower the amount due, never the order
 *   total (the order records one gift card payment per card next to any card/manual payment).
 * - Cards are used in the order they were applied, each up to its balance.
 * - Gift cards can't buy gift cards: the gift card lines of the order are left for another payment.
 */

export type GiftCardFunds = { id: string; balance: number };

export type GiftCardPayment = { giftCardId: string; amount: number };

export type GiftCardPlan = {
  payments: GiftCardPayment[];
  /** Σ payments */
  covered: number;
  /** what is left to pay by card or a manual method */
  amountDue: number;
  /** the part of the total gift cards may pay (total minus gift card lines) */
  payable: number;
};

export function planGiftCardPayments(total: number, giftCardLinesTotal: number, cards: GiftCardFunds[]): GiftCardPlan {
  const payable = Math.max(0, total - Math.max(0, giftCardLinesTotal));
  let left = payable;
  const payments: GiftCardPayment[] = [];
  for (const card of cards) {
    const amount = Math.max(0, Math.min(card.balance, left));
    payments.push({ giftCardId: card.id, amount });
    left -= amount;
  }
  const covered = payable - left;
  return { payments, covered, amountDue: total - covered, payable };
}
