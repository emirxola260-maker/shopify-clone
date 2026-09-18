import "server-only";
import { db } from "@/server/db";
import { normalizeEmail } from "@/lib/customers/schemas";
import { customerIdForEmail, suppressEmail } from "./suppression";

/**
 * What a delivery event from the email provider does to this platform's own records.
 *
 * The provider knows one thing we do not — what the receiving server said — and we know one thing it
 * does not: which store sent the message, and to whom on that store's behalf. The join is
 * `providerMessageId`, written on `NotificationDelivery` when a transactional email is accepted
 * (`notifications/index.tsx`) and on `CampaignDelivery` when a campaign email is
 * (`campaigns/send.ts`). **The store is read off that row and never off the payload**: a webhook
 * body says nothing about tenancy, and a suppression written for the wrong store would silence a
 * merchant who never had a bounce.
 *
 * Only a *permanent* bounce and a complaint cost an address its mail. Resend classifies a bounce
 * `Permanent` (the mailbox does not exist and never will), `Transient` (full mailbox, greylisting,
 * an over-eager autoresponder) or `Undetermined` (the remote server did not say). A transient bounce
 * that suppressed the address would turn a full inbox into a customer who never hears from the store
 * again, so it marks the delivery and stops there.
 *
 * Everything here is idempotent, because a webhook is redelivered on any response the provider does
 * not like: the status write is guarded on the status it is leaving, the suppression is guarded by
 * its unique index, and the timeline entry is written only when one of those two actually moved.
 */

export type ProviderEmailEvent = {
  /** the provider's id for the message, stored as `providerMessageId` when it was accepted */
  messageId: string;
  outcome: "BOUNCED" | "COMPLAINED";
  /** Resend's bounce classification — Permanent, Transient or Undetermined; absent on a complaint */
  bounceType?: string | null;
  /** what the receiving server said, for the delivery log */
  detail?: string | null;
  /** the addresses the provider says the message was for */
  addresses?: string[];
};

export type ProviderEmailEventResult =
  | { status: "IGNORED" }
  | { status: "RECORDED"; storeId: string; channel: "notification" | "campaign"; deliveryId: string; marked: boolean; suppressed: string[] };

/** A bounce for a message id this platform never sent is somebody else's business, not an error. */
export async function applyProviderEmailEvent(event: ProviderEmailEvent): Promise<ProviderEmailEventResult> {
  const notification = await db.notificationDelivery.findFirst({
    where: { providerMessageId: event.messageId },
    orderBy: { createdAt: "desc" },
    select: { id: true, storeId: true, recipient: true, customerId: true },
  });
  const campaign = notification
    ? null
    : await db.campaignDelivery.findFirst({
        where: { providerMessageId: event.messageId },
        orderBy: { createdAt: "desc" },
        select: { id: true, storeId: true, recipient: true, customerId: true },
      });

  const row = notification ?? campaign;
  if (!row) return { status: "IGNORED" };

  const channel = notification ? ("notification" as const) : ("campaign" as const);
  const error = event.detail?.slice(0, 1000) ?? null;
  // guarded on where it is coming from, so a redelivery of an event already applied moves nothing
  const marked = notification
    ? (await db.notificationDelivery.updateMany({ where: { id: row.id, status: { notIn: ["BOUNCED", "COMPLAINED"] } }, data: { status: event.outcome, error } })).count > 0
    : (await db.campaignDelivery.updateMany({ where: { id: row.id, status: { notIn: ["BOUNCED", "COMPLAINED"] } }, data: { status: event.outcome, error } })).count > 0;

  const targets = targetAddresses(row.recipient, event.addresses);
  const suppressed: string[] = [];
  if (isFinal(event)) {
    for (const address of targets) {
      const added = await suppressEmail(row.storeId, address, event.outcome, { providerMessageId: event.messageId });
      if (added?.created) suppressed.push(added.email);
    }
  }

  if (marked || suppressed.length) await logBounceEvent(row.storeId, row.customerId, event, channel, targets.length ? targets : splitAddresses(row.recipient), suppressed);
  return { status: "RECORDED", storeId: row.storeId, channel, deliveryId: row.id, marked, suppressed };
}

/** Whether this event says the address itself is finished, rather than that today went badly. */
function isFinal(event: ProviderEmailEvent): boolean {
  return event.outcome === "COMPLAINED" || (event.bounceType ?? "").trim().toLowerCase() === "permanent";
}

/**
 * Whose mail to stop: the addresses on *our* delivery row, narrowed to the ones the provider named.
 *
 * A staff notification goes to every address the store listed, and a bounce from one of them says
 * nothing about the others — so the payload's own recipient list is what picks which. When it names
 * nobody we recognise (a display name we could not parse, an address rewritten by a forwarder) a row
 * with a single recipient still leaves no ambiguity, and a row with several is left alone rather
 * than guessed at.
 */
function targetAddresses(recipientColumn: string, reported: string[] | undefined): string[] {
  const ours = splitAddresses(recipientColumn);
  if (!ours.length) return [];
  const said = new Set((reported ?? []).map(addressOf).filter((a): a is string => Boolean(a)));
  const both = ours.filter((a) => said.has(a));
  if (both.length) return both;
  return ours.length === 1 ? ours : [];
}

const splitAddresses = (column: string) =>
  [...new Set(column.split(",").map(addressOf).filter((a): a is string => Boolean(a)))];

/** `Ada Lovelace <ada@example.com>` and `ada@example.com` are the same mailbox, folded. */
function addressOf(raw: string): string | null {
  const angled = raw.match(/<([^>]+)>/);
  return normalizeEmail(angled ? angled[1] : raw);
}

/**
 * The merchant-visible trail. It lands on the customer's own timeline when the delivery names one —
 * or when the address belongs to a customer this store knows, which is how a campaign bounce reaches
 * the person's page — and on the store's activity log otherwise (staff notifications have no
 * customer, and neither does a draft invoice to an address that never bought anything).
 */
async function logBounceEvent(
  storeId: string,
  customerId: string | null,
  event: ProviderEmailEvent,
  channel: "notification" | "campaign",
  addressed: string[],
  suppressed: string[],
) {
  const addresses = suppressed.length ? suppressed : addressed;
  const who = addresses.join(", ") || "an address";
  const subject = customerId ?? (await customerIdForEmail(storeId, addresses[0]));
  /*
   * What the timeline says is what the *event* said, not whether this particular delivery was the
   * one that created the suppression row. Deriving it from `suppressed` wrote "bounced temporarily
   * (Permanent)" every time a hard bounce arrived for an address already on the list — which is the
   * normal case for the login code, the one kind the list never withholds, and for anything already
   * in flight when the first bounce landed.
   */
  const final = isFinal(event);
  const what =
    event.outcome === "COMPLAINED"
      ? `${who} reported a ${channel === "campaign" ? "campaign" : "notification"} email as spam`
      : final
        ? `Email to ${who} bounced permanently`
        : `Email to ${who} bounced temporarily (${event.bounceType ?? "no classification"})`;
  await db.event.create({
    data: {
      storeId,
      subjectType: subject ? "CUSTOMER" : "STORE",
      subjectId: subject ?? storeId,
      action: event.outcome === "COMPLAINED" ? "email_complained" : "email_bounced",
      message: suppressed.length ? `${what}, so this store stopped emailing it` : what,
      // the provider's webhook wrote this, not a person: the Phase 5 rule for non-human writers
      attributeToApp: true,
      appTitle: "Email",
      // an address this store may no longer write to is the merchant's problem whether this event is
      // the one that put it on the list or the fifth to say so
      criticalAlert: final,
    },
  });
}
