import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { applyMarketingConsent } from "@/server/modules/customers/consent";
import { kickWebhooks } from "@/server/modules/webhooks/kick";

const name = z
  .string()
  .trim()
  .max(100, "Use 100 characters or fewer")
  .nullish()
  .transform((v) => (v ? v : null));

export const customerProfileSchema = z.object({
  firstName: name,
  lastName: name,
  acceptsMarketing: z.boolean(),
});
export type CustomerProfileInput = z.infer<typeof customerProfileSchema>;

/** Subscribed (or waiting for a confirmation) counts as having said yes to email marketing. */
export const acceptsEmailMarketing = (state: string) => state === "SUBSCRIBED" || state === "PENDING";

/**
 * The customer edits their own name and email marketing consent.
 *
 * The consent half goes through applyMarketingConsent inside this transaction, so the customer's own
 * change leaves exactly what a staff member's change leaves: the row, the `email_marketing_consent`
 * timeline entry, and one `customers/update` for the store's receivers — which this page never sent
 * before. It passes its own `tx` rather than calling updateMarketingConsent, which would open a
 * second transaction and ask for `FOR UPDATE` on the row this one has already written: a deadlock
 * against itself until the lock times out.
 */
export async function updateCustomerProfile(storeId: string, customerId: string, input: CustomerProfileInput) {
  // read only after the transaction commits, so a rolled-back write never kicks the queue
  let queued = 0;
  await db.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true, emailMarketingState: true, emailMarketingOptInLevel: true } });
    if (!customer) throw new UserError("Your account couldn't be found. Log in again.");
    await tx.customer.update({ where: { id: customer.id, storeId }, data: { firstName: input.firstName, lastName: input.lastName } });

    const subscribed = acceptsEmailMarketing(customer.emailMarketingState);
    if (input.acceptsMarketing === subscribed) return;
    const consent = input.acceptsMarketing
      ? { state: "SUBSCRIBED" as const, optInLevel: "SINGLE_OPT_IN" as const }
      : // unsubscribing says nothing about how they originally said yes, so the level is carried over
        { state: "UNSUBSCRIBED" as const, optInLevel: customer.emailMarketingOptInLevel };
    queued = (await applyMarketingConsent(tx, storeId, customer.id, consent, null, { source: "account" })).queued;
  });
  kickWebhooks(queued);
}
