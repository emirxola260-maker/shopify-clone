import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { compileSegmentQuery, parseSegmentQuery, segmentTags, SegmentQueryError, type SegmentQueryErrorInfo } from "@/lib/customers/segment-query";
import { CUSTOMERS_PAGE_SIZE, DEFAULT_CUSTOMER_SORT, type CustomerSort } from "@/lib/customers/list";

/** What customer reads need to know about the store (currency for amount_spent, zone for dates). */
export type CustomerStoreContext = { id: string; currencyCode: string; ianaTimezone: string };

export type CustomerFilter = { q?: string | null; query?: string | null };
export type ResolvedCustomerFilter = { ok: true; where: Prisma.CustomerWhereInput } | { ok: false; error: SegmentQueryErrorInfo };

const ORDER_BY: Record<CustomerSort, Prisma.CustomerOrderByWithRelationInput[]> = {
  created_desc: [{ createdAt: "desc" }, { id: "desc" }],
  created_asc: [{ createdAt: "asc" }, { id: "asc" }],
  updated_desc: [{ updatedAt: "desc" }, { id: "desc" }],
  last_order_desc: [{ lastOrderAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
  amount_spent_desc: [{ amountSpent: "desc" }, { id: "desc" }],
  orders_desc: [{ numberOfOrders: "desc" }, { id: "desc" }],
  name_asc: [{ lastName: { sort: "asc", nulls: "last" } }, { firstName: { sort: "asc", nulls: "last" } }, { email: { sort: "asc", nulls: "last" } }, { id: "asc" }],
};

/**
 * Search by name, email or phone: every word must match one of them (so "jane doe" finds Jane
 * Doe). Phones are stored as digits, so a formatted number is also matched by its digits.
 */
export function customerSearchWhere(q: string | null | undefined): Prisma.CustomerWhereInput | null {
  const words = (q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) return null;
  return {
    AND: words.map((w) => {
      const digits = w.replace(/\D/g, "");
      return {
        OR: [
          { firstName: { contains: w, mode: "insensitive" as const } },
          { lastName: { contains: w, mode: "insensitive" as const } },
          { email: { contains: w, mode: "insensitive" as const } },
          { phone: { contains: w } },
          ...(digits.length >= 3 && digits !== w ? [{ phone: { contains: digits } }] : []),
        ],
      };
    }),
  };
}

/** lower-cased tag → every spelling of it on this store's customers. */
async function tagSpellings(storeId: string, lowerTags: string[]) {
  const map = new Map<string, string[]>();
  if (!lowerTags.length) return map;
  const rows = await db.$queryRaw<{ tag: string }[]>`SELECT DISTINCT t AS "tag" FROM "Customer", unnest("tags") AS t WHERE "storeId" = ${storeId} AND lower(t) = ANY(${lowerTags}::text[])`;
  for (const { tag } of rows) {
    const key = tag.toLowerCase();
    map.set(key, [...(map.get(key) ?? []), tag]);
  }
  return map;
}

/**
 * The Customer `where` for a search term and a segment query, always scoped to the store. An
 * invalid query comes back as an error with its position (nothing is listed for it).
 */
export async function resolveCustomerFilter(store: CustomerStoreContext, filter: CustomerFilter, now = new Date()): Promise<ResolvedCustomerFilter> {
  const parsed = parseSegmentQuery(filter.query ?? "");
  if (!parsed.ok) return parsed;
  let segment: Prisma.CustomerWhereInput;
  try {
    const spellings = await tagSpellings(store.id, segmentTags(parsed.ast));
    segment = compileSegmentQuery(parsed.ast, {
      currency: store.currencyCode,
      now,
      timeZone: store.ianaTimezone,
      tagVariants: (tag) => spellings.get(tag.toLowerCase()) ?? [],
    });
  } catch (e) {
    if (e instanceof SegmentQueryError) return { ok: false, error: e.toJSON() };
    throw e;
  }
  const search = customerSearchWhere(filter.q);
  const and = [segment, search].filter((w): w is Prisma.CustomerWhereInput => Boolean(w && Object.keys(w).length));
  return { ok: true, where: { storeId: store.id, ...(and.length ? { AND: and } : {}) } };
}

const listSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  emailMarketingState: true,
  numberOfOrders: true,
  amountSpent: true,
  tags: true,
  state: true,
  createdAt: true,
  defaultAddress: { select: { city: true, province: true, provinceCode: true, country: true, countryCode: true } },
} satisfies Prisma.CustomerSelect;

export type CustomerListRow = Prisma.CustomerGetPayload<{ select: typeof listSelect }>;

export type CustomerListQuery = CustomerFilter & { page?: number; pageSize?: number; sort?: CustomerSort };

/** Customers index: one page of the store's customers matching the search and segment query. */
export async function listCustomers(store: CustomerStoreContext, query: CustomerListQuery = {}) {
  const pageSize = Math.min(Math.max(Math.floor(query.pageSize ?? CUSTOMERS_PAGE_SIZE), 1), 250);
  const page = Math.max(Math.floor(query.page ?? 1) || 1, 1);
  const filter = await resolveCustomerFilter(store, query);
  if (!filter.ok) return { ok: false as const, error: filter.error, total: 0, page, pageSize, rows: [] as CustomerListRow[] };
  const [total, rows] = await Promise.all([
    db.customer.count({ where: filter.where }),
    db.customer.findMany({ where: filter.where, orderBy: ORDER_BY[query.sort ?? DEFAULT_CUSTOMER_SORT], skip: (page - 1) * pageSize, take: pageSize, select: listSelect }),
  ]);
  return { ok: true as const, error: null, total, page, pageSize, rows };
}

/** Distinct customer tags of the store, for autocompletes. */
export async function customerTagSuggestions(storeId: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ tag: string }[]>`SELECT DISTINCT t AS "tag" FROM "Customer", unnest("tags") AS t WHERE "storeId" = ${storeId} ORDER BY 1 LIMIT 500`;
  return rows.map((r) => r.tag);
}

// ───────────── profile ─────────────

/** Everything the customer page shows: the customer, addresses, recent orders, the last order's items and the timeline. */
export async function getCustomerProfile(storeId: string, customerId: string) {
  const customer = await db.customer.findFirst({
    where: { id: customerId, storeId },
    include: { addresses: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  if (!customer) return null;
  const [orders, orderCount, events] = await Promise.all([
    db.order.findMany({
      where: { storeId, customerId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 10,
      select: {
        id: true,
        name: true,
        createdAt: true,
        processedAt: true,
        sourceName: true,
        financialStatus: true,
        fulfillmentStatus: true,
        totalPrice: true,
        currentTotalPrice: true,
        currencyCode: true,
        cancelledAt: true,
        archivedAt: true,
        lineItems: { select: { quantity: true, currentQuantity: true } },
      },
    }),
    db.order.count({ where: { storeId, customerId } }),
    db.event.findMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: customerId, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 }),
  ]);
  const last = orders[0] ?? null;
  const lastOrderLines = last
    ? await db.lineItem.findMany({
        where: { storeId, orderId: last.id },
        orderBy: { createdAt: "asc" },
        take: 20,
        select: { id: true, title: true, variantTitle: true, quantity: true, currentQuantity: true, discountedTotal: true, imageUrl: true },
      })
    : [];
  const userIds = [...new Set(events.map((e) => e.userId).filter((x): x is string => Boolean(x)))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return {
    customer,
    orders,
    orderCount,
    lastOrderLines,
    events: events.map((e) => ({ ...e, userName: e.userId ? (userName.get(e.userId) ?? null) : null })),
  };
}

export type CustomerProfile = NonNullable<Awaited<ReturnType<typeof getCustomerProfile>>>;

// ───────────── segments ─────────────

export function listSegments(storeId: string) {
  return db.customerSegment.findMany({ where: { storeId }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 200, select: { id: true, name: true, query: true, createdAt: true, updatedAt: true } });
}

/** Saved segments with how many customers each matches now (null when a saved query no longer parses). */
export async function listSegmentsWithCounts(store: CustomerStoreContext) {
  const segments = await listSegments(store.id);
  const now = new Date();
  const count = async (s: (typeof segments)[number]) => {
    const filter = await resolveCustomerFilter(store, { query: s.query }, now);
    return { ...s, count: filter.ok ? await db.customer.count({ where: filter.where }) : null, error: filter.ok ? null : filter.error.message };
  };
  // a few at a time, so a store with many segments doesn't take every pooled connection
  const out: Awaited<ReturnType<typeof count>>[] = [];
  for (let i = 0; i < segments.length; i += 5) out.push(...(await Promise.all(segments.slice(i, i + 5).map(count))));
  return out;
}

// ───────────── export ─────────────

const exportSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  emailMarketingState: true,
  amountSpent: true,
  numberOfOrders: true,
  note: true,
  taxExempt: true,
  tags: true,
  createdAt: true,
  defaultAddress: { select: { company: true, address1: true, address2: true, city: true, provinceCode: true, countryCode: true, zip: true, phone: true } },
} satisfies Prisma.CustomerSelect;

/** Customers matching `where`, oldest first, in batches (keyset pagination on the time-ordered id). */
export async function* customersForExport(where: Prisma.CustomerWhereInput, batchSize = 500) {
  let cursor: string | null = null;
  for (;;) {
    const rows: Prisma.CustomerGetPayload<{ select: typeof exportSelect }>[] = await db.customer.findMany({
      where: cursor ? { AND: [where, { id: { gt: cursor } }] } : where,
      orderBy: { id: "asc" },
      take: batchSize,
      select: exportSelect,
    });
    if (rows.length) yield rows;
    if (rows.length < batchSize) return;
    cursor = rows[rows.length - 1].id;
  }
}
