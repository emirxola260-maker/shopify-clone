import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs";
import type { EmailJobPayload } from "./index";

/**
 * Arm one notification email at most once for its key, ever.
 *
 * `enqueue()`'s own uniqueKey upsert deliberately *re-arms* a finished job — that is what lets a
 * scan retry something — and for the three writers added by this item that is exactly wrong. Each
 * of them can be reached more than once for the same fact: Stripe redelivers an event after a 500
 * on our side or `runStripeEventMaintenance` replays it, a customer's first sign-in is handled
 * twice, a delivery-update job is claimed again. Re-arming there means the customer is told twice
 * that their parcel arrived. So the key is checked first and a key that has ever been used is left
 * alone, whatever state its job reached.
 *
 * Which makes the *choice* of key the whole design: it has to name the fact, not the thing the fact
 * happened to. A key naming the fulfillment and its status could never be armed again, so a parcel
 * marked "in transit" a second time (back at the depot) told nobody; a key naming the PaymentIntent
 * reported the first decline on a checkout and swallowed every later one, because a retry reuses the
 * intent. Both now name the row that records the one event — the `FulfillmentEvent`, the Stripe
 * event — and a repeat of the same event is the only thing this drops.
 *
 * Call it inside the transaction that records the fact, so the mail and the fact commit together:
 * the read then sees the same snapshot, and two concurrent writers race on `Job.uniqueKey`'s unique
 * index rather than on this read — the loser's transaction rolls back and neither mail goes twice.
 *
 * Returns whether this call is the one that armed it.
 */
export async function enqueueEmailOnce(
  client: Prisma.TransactionClient | typeof db,
  payload: EmailJobPayload,
  opts: { storeId: string; uniqueKey: string },
): Promise<boolean> {
  const existing = await client.job.findUnique({ where: { uniqueKey: opts.uniqueKey }, select: { id: true } });
  if (existing) return false;
  await enqueue(client, "SEND_EMAIL", payload, opts);
  return true;
}
