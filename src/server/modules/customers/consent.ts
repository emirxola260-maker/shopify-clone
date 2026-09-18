import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action";
import { MARKETING_STATE_LABELS, OPT_IN_LEVEL_LABELS } from "@/lib/customers/format";
import type { MarketingConsentInput } from "@/lib/customers/schemas";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { customerPayload } from "@/server/modules/webhooks/payloads";
import { CustomerFieldError, logCustomerEvent } from "./events";

/*
 * One consent write, four surfaces.
 *
 * Email marketing consent is asked for in four places — the admin's consent control, the
 * unsubscribe link in a campaign, the customer's own account page and the opt-in checkbox at
 * checkout — and a store's record of consent is worth nothing unless all four leave the same trail:
 * the customer row, one `email_marketing_consent` entry with `from`/`to` arguments, and one
 * `customers/update`.
 *
 * This is the body of that write with the transaction taken out of it, because two of the four
 * callers already hold one. It lives beside mutations.ts rather than inside it so that
 * orders/core.ts can call it: mutations.ts imports the address schema from orders/core.ts, and a
 * call back the other way would close an import cycle.
 *
 * It does not open a transaction and it does not kick the queue. The caller does both — it queues
 * inside the caller's transaction, so the kick belongs after *that* transaction commits, which is
 * the shape createCustomer already uses.
 */

type Tx = Prisma.TransactionClient;

/**
 * Where a consent change came from, when it was not a staff member on the customer's own screen.
 * It changes the timeline message (and, for a campaign, the Event arguments) and nothing else — the
 * refusal to subscribe a customer with no email and the customers/update emit are the same whoever
 * asks.
 */
export type MarketingConsentOrigin = { campaignId: string; campaignTitle: string } | { source: "account" } | { source: "checkout" };

export function consentLabel(state: string, level: string) {
  const label = MARKETING_STATE_LABELS[state as keyof typeof MARKETING_STATE_LABELS] ?? state;
  return state === "SUBSCRIBED" || state === "PENDING" ? `${label} (${(OPT_IN_LEVEL_LABELS[level as keyof typeof OPT_IN_LEVEL_LABELS] ?? level).toLowerCase()})` : label;
}

/** The reader clicked a link in one particular email, or said so themselves: the timeline explains itself. */
function originSuffix(origin: MarketingConsentOrigin): string {
  if ("campaignId" in origin) return `, from a link in the campaign “${origin.campaignTitle}”`;
  return origin.source === "account" ? ", from the customer's own account page" : ", from the opt-in at checkout";
}

/**
 * Apply a consent change inside the caller's transaction. Returns whether anything changed and how
 * many webhook deliveries were queued — pass that count to kickWebhooks() after the commit.
 *
 * No row lock is taken here, because by the time this runs every caller already holds one:
 * updateMarketingConsent takes it before calling in, the account page has written the customer row
 * in its own transaction, and checkout takes it explicitly in optInAtCheckout. Asking for one again
 * from inside a transaction that has already written the row is exactly the deadlock this
 * extraction exists to avoid — a second transaction waiting on a row the first has not committed.
 */
export async function applyMarketingConsent(
  tx: Tx,
  storeId: string,
  customerId: string,
  input: MarketingConsentInput,
  userId: string | null,
  origin?: MarketingConsentOrigin,
): Promise<{ changed: boolean; queued: number }> {
  const cur = await tx.customer.findFirst({ where: { id: customerId, storeId }, select: { email: true, emailMarketingState: true, emailMarketingOptInLevel: true } });
  if (!cur) throw new UserError("Customer not found");
  if ((input.state === "SUBSCRIBED" || input.state === "PENDING") && !cur.email) {
    throw new CustomerFieldError("state", "Add an email address before subscribing this customer to email marketing");
  }
  if (cur.emailMarketingState === input.state && cur.emailMarketingOptInLevel === input.optInLevel) return { changed: false, queued: 0 };

  await tx.customer.update({ where: { id: customerId }, data: { emailMarketingState: input.state, emailMarketingOptInLevel: input.optInLevel, emailMarketingUpdatedAt: new Date() } });
  const message =
    cur.emailMarketingState === input.state
      ? `Email marketing opt-in level changed from ${OPT_IN_LEVEL_LABELS[cur.emailMarketingOptInLevel]} to ${OPT_IN_LEVEL_LABELS[input.optInLevel]}`
      : `Email marketing status changed from ${consentLabel(cur.emailMarketingState, cur.emailMarketingOptInLevel)} to ${consentLabel(input.state, input.optInLevel)}`;
  await logCustomerEvent(tx, storeId, customerId, "email_marketing_consent", origin ? `${message}${originSuffix(origin)}` : message, {
    userId,
    arguments: {
      from: { state: cur.emailMarketingState, optInLevel: cur.emailMarketingOptInLevel },
      to: input,
      ...(origin && "campaignId" in origin ? { campaignId: origin.campaignId } : {}),
    },
  });
  const queued = await emitWebhook(tx, storeId, "CUSTOMERS_UPDATE", () => customerPayload(tx, storeId, customerId));
  return { changed: true, queued };
}
