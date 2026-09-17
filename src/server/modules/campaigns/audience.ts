import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { resolveCustomerFilter, type CustomerStoreContext } from "@/server/modules/customers";

/**
 * Who a campaign is allowed to reach.
 *
 * One rule decides everything here: **the consent filter is ANDed last and unconditionally.**
 *
 *   { emailMarketingState: "SUBSCRIBED", email: { not: null } }
 *
 * A segment is a query a merchant wrote; it can say anything, including things that would widen the
 * audience. Putting the consent filter outside it means no segment, however written, can ever reach
 * a customer who did not subscribe.
 *
 * PENDING is deliberately not mailed, even though acceptsEmailMarketing() in the customer-accounts
 * module counts it as consent for the account checkbox. That helper answers "did they say yes";
 * a campaign asks "may I send bulk mail to this address", and only a confirmed SUBSCRIBED does.
 * Nothing in this area moves a customer *into* SUBSCRIBED — the account page, the admin and
 * checkout are still the only ways in.
 */

export type AudienceCampaign = { audience: "ALL_SUBSCRIBED" | "SEGMENT"; segmentId: string | null };

const SUBSCRIBED = { emailMarketingState: "SUBSCRIBED", email: { not: null } } satisfies Prisma.CustomerWhereInput;

/**
 * The `Customer` where for this campaign, or a refusal a merchant can act on.
 *
 * A SEGMENT campaign re-parses and re-compiles the saved query every time, through the same
 * resolveCustomerFilter() the Customers screen uses — so a segment that was deleted, or whose query
 * stopped compiling, is an honest error at send time rather than a campaign that silently reaches
 * nobody.
 */
export async function audienceWhere(store: CustomerStoreContext, campaign: AudienceCampaign, now = new Date()): Promise<Prisma.CustomerWhereInput> {
  if (campaign.audience !== "SEGMENT") return { storeId: store.id, ...SUBSCRIBED };

  // Campaign.segmentId is ON DELETE SET NULL, so a segment deleted after the campaign was written
  // leaves the id null rather than a dangling one: both shapes mean the same thing to a merchant
  const segment = campaign.segmentId ? await db.customerSegment.findFirst({ where: { id: campaign.segmentId, storeId: store.id }, select: { name: true, query: true } }) : null;
  if (!segment) throw new UserError("The segment this campaign goes to has been deleted. Choose another audience.");

  const filter = await resolveCustomerFilter(store, { query: segment.query }, now);
  if (!filter.ok) throw new UserError(`The segment “${segment.name}” can no longer be used: ${filter.error.message}`);
  return { AND: [filter.where, SUBSCRIBED] };
}

/** How many customers the campaign would reach if it went out now. */
export async function countAudience(store: CustomerStoreContext, campaign: AudienceCampaign, now = new Date()): Promise<number> {
  return db.customer.count({ where: await audienceWhere(store, campaign, now) });
}

export type AudienceMember = { id: string; email: string };

/**
 * The next page of the audience, walked by keyset over `Customer.id` the way customersForExport()
 * walks an export — `id > cursor`, ordered, taking one batch. A keyset walk is what makes the send
 * resumable across job runs without an offset that shifts under it.
 *
 * The consequence, which the appendix records: the audience is a live query, not a frozen list. A
 * customer who subscribes while the campaign is sending is picked up if the cursor has not passed
 * their id and missed if it has. Who received a campaign is the delivery log, and only that.
 */
export async function nextAudienceBatch(store: CustomerStoreContext, campaign: AudienceCampaign, cursor: string | null, take: number): Promise<AudienceMember[]> {
  const where = await audienceWhere(store, campaign);
  const rows = await db.customer.findMany({
    where: cursor ? { AND: [where, { id: { gt: cursor } }] } : where,
    orderBy: { id: "asc" },
    take,
    select: { id: true, email: true },
  });
  // email is non-null by the filter above; the select can't tell TypeScript that
  return rows.flatMap((r) => (r.email ? [{ id: r.id, email: r.email }] : []));
}
