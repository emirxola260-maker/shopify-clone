/**
 * The one decision the "Mark as paid" dialog makes: what to send, and what it may honestly say once
 * the server has answered.
 *
 * Its own module because neither end of the dialog can hold it. `order-view.ts` is `server-only`,
 * and `payment-card.tsx` is a client component wired into React — a test can import neither, and
 * this is the part with a right and a wrong answer.
 */

/**
 * `received` is what the merchant left in the box or typed over it; `outstanding` is the balance the
 * page was **rendered** with. That number is a snapshot: an order edit or a card capture can move
 * the real balance between the render and the click.
 *
 * So an untouched box sends **null** rather than the number it is showing. `markAsPaid` then settles
 * whatever is owed once it has the order's row lock — which is exactly what this button did before
 * part payments existed — and "Order marked as paid" is true whatever the balance turned out to be.
 * A number is sent only when the merchant actually typed one, and it is then what they said arrived;
 * the service re-validates it against the real balance under the lock and refuses if the balance has
 * since fallen below it.
 *
 * Choosing the message from the rendered balance alone is how a part payment came to be announced as
 * a settled order: the dialog said "Order marked as paid" while the service, reading the truth,
 * correctly left money owing.
 */
export function markAsPaidRequest(received: number, outstanding: number): { amount: number | null; success: string } {
  if (received >= outstanding) return { amount: null, success: "Order marked as paid" };
  return { amount: received, success: "Payment recorded" };
}
