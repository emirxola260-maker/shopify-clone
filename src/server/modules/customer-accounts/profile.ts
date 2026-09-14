import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";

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

/** The customer edits their own name and email marketing consent. */
export async function updateCustomerProfile(storeId: string, customerId: string, input: CustomerProfileInput) {
  await db.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true, emailMarketingState: true, emailMarketingOptInLevel: true } });
    if (!customer) throw new UserError("Your account couldn't be found. Log in again.");
    const subscribed = acceptsEmailMarketing(customer.emailMarketingState);
    const now = new Date();
    const marketing =
      input.acceptsMarketing && !subscribed
        ? { emailMarketingState: "SUBSCRIBED" as const, emailMarketingOptInLevel: "SINGLE_OPT_IN" as const, emailMarketingUpdatedAt: now }
        : !input.acceptsMarketing && subscribed
          ? { emailMarketingState: "UNSUBSCRIBED" as const, emailMarketingUpdatedAt: now }
          : {};
    await tx.customer.update({ where: { id: customer.id, storeId }, data: { firstName: input.firstName, lastName: input.lastName, ...marketing } });
    if ("emailMarketingState" in marketing) {
      const subscribedNow = marketing.emailMarketingState === "SUBSCRIBED";
      const from = { state: customer.emailMarketingState, optInLevel: customer.emailMarketingOptInLevel };
      // same action and arguments as consent changes made in the admin (src/server/modules/customers)
      await tx.event.create({
        data: {
          storeId,
          subjectType: "CUSTOMER",
          subjectId: customer.id,
          action: "email_marketing_consent",
          message: subscribedNow ? "Customer subscribed to email marketing from their account" : "Customer unsubscribed from email marketing from their account",
          arguments: { from, to: { state: marketing.emailMarketingState, optInLevel: "emailMarketingOptInLevel" in marketing ? marketing.emailMarketingOptInLevel : from.optInLevel } },
        },
      });
    }
  });
}
