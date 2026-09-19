import * as z from "zod";

/**
 * The shapes the order-edit service accepts. They live here rather than next to the service because
 * the edit screen is a client component: a schema it shares must not drag "server-only" into the
 * browser bundle. The service still parses every one of them itself.
 *
 * Removals are an explicit delta list ("take 1 of this line off"), not a new absolute quantity.
 * That makes "does this edit remove anything?" decidable from the raw input, which is what lets the
 * save action ask for orders:refund only when money has to go back — the built-in "staff" role has
 * orders:write but not orders:refund, and must still be able to add items.
 */

const lineQuantity = z.number().int("Enter a whole number").min(1, "Enter at least 1").max(100_000, "That's too many");

export const orderEditRequestSchema = z.object({
  additions: z
    .array(z.object({ variantId: z.string().min(1).max(64), quantity: lineQuantity }))
    .max(100, "You can add up to 100 items in one edit")
    .default([]),
  removals: z
    .array(z.object({ lineItemId: z.string().min(1).max(64), quantity: lineQuantity }))
    .max(250)
    .default([]),
  /**
   * One postage charge to put on the order, at a price the merchant types. It belongs here rather
   * than on `orderEditInputSchema` below so that the PREVIEW prices it too: the preview action
   * parses this schema alone, and a field only the save could see would be money the merchant
   * approves without ever being shown it. The engine refuses the orders that can't carry one.
   */
  shippingAdditions: z
    .array(
      z.object({
        title: z.string().trim().min(1, "Name the shipping charge").max(255),
        // The project's money ceiling (src/lib/schemas/product.ts), and it is a ceiling for a
        // reason: every column this lands in is an INTEGER — `ShippingLine.originalPrice`,
        // `Order.totalPrice` — so anything above 2,147,483,647 previews a price and a tax happily
        // and then fails the save with a raw Prisma P2020 that `guarded()` rethrows: an unexplained
        // server-action failure after the merchant was shown a number, rather than a field message.
        price: z.number().int("Enter a whole amount").min(0, "A shipping charge can't be negative").max(1_000_000_000, "Amount is too large"),
      }),
    )
    .max(1, "You can add one shipping charge in one edit")
    .default([]),
});
export type OrderEditRequestInput = z.infer<typeof orderEditRequestSchema>;

export const orderEditInputSchema = orderEditRequestSchema.extend({
  /**
   * One per submission (the form generates it with crypto.randomUUID()). It becomes OrderEdit.id and
   * the linked Refund's id, so a repeated submit returns the first edit and changes nothing. A UUID
   * because `createRefund` parses its idempotency key with z.uuid() and a ZodError thrown there
   * would reach the merchant as a crash, not as a message.
   */
  id: z.uuid(),
  reason: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => (v ? v : null)),
  notifyCustomer: z.boolean().default(false),
});
