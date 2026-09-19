import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";

export type OrderListQuery = {
  tab?: "all" | "unfulfilled" | "unpaid" | "open" | "archived";
  q?: string;
  financialStatus?: string;
  fulfillmentStatus?: string;
  page?: number;
  pageSize?: number;
};

/** Admin order list with Shopify's default tabs. */
export async function listOrders(storeId: string, query: OrderListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? 50, 250);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const number = q && /^#?\d+$/.test(q) ? Number(q.replace("#", "")) : null;
  const tabWhere: Prisma.OrderWhereInput =
    query.tab === "unfulfilled"
      ? { fulfillmentStatus: { in: ["UNFULFILLED", "PARTIALLY_FULFILLED", "ON_HOLD", "SCHEDULED"] }, cancelledAt: null, archivedAt: null }
      : query.tab === "unpaid"
        ? { financialStatus: { in: ["PENDING", "AUTHORIZED", "PARTIALLY_PAID"] }, cancelledAt: null }
        : query.tab === "open"
          ? { closedAt: null, cancelledAt: null, archivedAt: null }
          : query.tab === "archived"
            ? { archivedAt: { not: null } }
            : {};
  const where: Prisma.OrderWhereInput = {
    storeId,
    ...tabWhere,
    ...(query.financialStatus ? { financialStatus: query.financialStatus as never } : {}),
    ...(query.fulfillmentStatus ? { fulfillmentStatus: query.fulfillmentStatus as never } : {}),
    ...(q
      ? {
          OR: [
            ...(number != null ? [{ number }] : []),
            { email: { contains: q, mode: "insensitive" as const } },
            { name: { contains: q, mode: "insensitive" as const } },
            { customer: { OR: [{ firstName: { contains: q, mode: "insensitive" as const } }, { lastName: { contains: q, mode: "insensitive" as const } }] } },
            { tags: { has: q } },
            { lineItems: { some: { OR: [{ title: { contains: q, mode: "insensitive" as const } }, { sku: { contains: q, mode: "insensitive" as const } }] } } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      orderBy: { number: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        name: true,
        number: true,
        createdAt: true,
        email: true,
        totalPrice: true,
        currentTotalPrice: true,
        currencyCode: true,
        financialStatus: true,
        fulfillmentStatus: true,
        cancelledAt: true,
        archivedAt: true,
        closedAt: true,
        tags: true,
        sourceName: true,
        customer: { select: { id: true, firstName: true, lastName: true, email: true } },
        // oldest first: an edit can add a second shipping line, and "the delivery method" is the first
        shippingLines: { select: { title: true, deliveryMethodType: true }, orderBy: { id: "asc" }, take: 1 },
        _count: { select: { lineItems: true } },
        lineItems: { select: { quantity: true } },
      },
    }),
  ]);
  return {
    total,
    page,
    pageSize,
    rows: rows.map((o) => ({
      ...o,
      itemCount: o.lineItems.reduce((s, l) => s + l.quantity, 0),
      // the order's own email last, so a customer whose personal data was redacted — no name, no
      // address on the row — is still named by the address the order was placed with, which is kept
      // as the record of the sale. The order detail page has always read it that way.
      customerName: o.customer ? [o.customer.firstName, o.customer.lastName].filter(Boolean).join(" ") || o.customer.email || o.email : o.email,
      deliveryMethod: o.shippingLines[0]?.title ?? null,
    })),
  };
}

/** Everything the admin order page shows. */
export async function getOrderDetail(storeId: string, orderId: string) {
  const order = await db.order.findFirst({
    where: { id: orderId, storeId },
    include: {
      customer: { include: { _count: { select: { orders: true } } } },
      billingAddress: true,
      shippingAddress: true,
      lineItems: {
        orderBy: { createdAt: "asc" },
        include: {
          // whether a removed unit can go back into stock at all (the refund screen's restock
          // choice). Where it goes back is the fulfillment order's business, so no levels are read.
          variant: {
            select: {
              id: true,
              inventoryItemId: true,
              product: { select: { id: true, title: true } },
              inventoryItem: { select: { tracked: true } },
            },
          },
          discountAllocations: true,
          taxLines: true,
          refundLineItems: true,
        },
      },
      // oldest first (ids are UUIDv7): every `shippingLines[0]` reader means the line the order was
      // placed with, and an order edit can add a second one
      shippingLines: { orderBy: { id: "asc" }, include: { taxLines: true, discountAllocations: true } },
      taxLines: true,
      discountApplications: { orderBy: { index: "asc" } },
      transactions: { orderBy: { createdAt: "asc" } },
      fulfillmentOrders: {
        orderBy: { createdAt: "asc" },
        include: { assignedLocation: { select: { id: true, name: true } }, lineItems: { include: { lineItem: true } }, holds: { where: { releasedAt: null } } },
      },
      fulfillments: {
        orderBy: { createdAt: "asc" },
        include: { trackingInfo: true, lineItems: { include: { lineItem: true } }, location: { select: { name: true } }, events: { orderBy: { happenedAt: "desc" } } },
      },
      refunds: { orderBy: { createdAt: "asc" }, include: { lineItems: { include: { lineItem: true } }, shippingLines: { orderBy: { id: "asc" } }, transactions: true } },
      // what each edit changed, so the order page can mark the lines an edit added
      orderEdits: { orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, createdByUserId: true, addedSubtotal: true, addedTax: true, addedTotal: true, removedSubtotal: true, removedTax: true, removedTotal: true, refundId: true } },
      // the order page is the detail view of a return: its cards, the "Return items" button and the
      // returnable quantities all come from here, so no screen needs a second query
      returns: {
        orderBy: { number: "asc" },
        include: { lineItems: { orderBy: { lineItem: { createdAt: "asc" } }, include: { lineItem: true } }, refunds: { select: { id: true, totalRefunded: true } } },
      },
    },
  });
  if (!order) return null;
  const events = await db.event.findMany({ where: { storeId, subjectType: "ORDER", subjectId: orderId, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
  const userIds = [...new Set(events.map((e) => e.userId).filter((x): x is string => Boolean(x)))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return { order, events: events.map((e) => ({ ...e, userName: e.userId ? (userName.get(e.userId) ?? null) : null })) };
}

export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getOrderDetail>>>;

/** Order status page (storefront): token is unguessable, so no login is required. */
export async function getOrderByStatusToken(storeId: string, token: string) {
  return db.order.findFirst({
    where: { storeId, statusPageToken: token },
    include: {
      lineItems: { orderBy: { createdAt: "asc" } },
      // oldest first: the status page names shippingLines[0] as how the order is being delivered
      shippingLines: { orderBy: { id: "asc" } },
      shippingAddress: true,
      billingAddress: true,
      fulfillments: { where: { status: "SUCCESS" }, orderBy: { createdAt: "asc" }, include: { trackingInfo: true, lineItems: true } },
      transactions: { orderBy: { createdAt: "asc" } },
      discountApplications: { orderBy: { index: "asc" } },
      // what the buyer may see of a return: never a declined one, and never who decided what
      returns: {
        where: { status: { not: "DECLINED" } },
        orderBy: { number: "asc" },
        select: {
          id: true,
          name: true,
          status: true,
          createdAt: true,
          lineItems: { select: { lineItemId: true, quantity: true, receivedQuantity: true } },
          refunds: { select: { totalRefunded: true } },
        },
      },
    },
  });
}

/** Checkouts that collected an email but never became orders. */
export async function listAbandonedCheckouts(storeId: string, opts: { page?: number; pageSize?: number } = {}) {
  const pageSize = opts.pageSize ?? 50;
  const page = Math.max(opts.page ?? 1, 1);
  const where: Prisma.CartWhereInput = { storeId, status: "ACTIVE", checkoutStartedAt: { not: null }, email: { not: null }, order: null };
  const [total, rows] = await Promise.all([
    db.cart.count({ where }),
    db.cart.findMany({
      where,
      orderBy: { checkoutStartedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { lines: { include: { variant: { select: { price: true, title: true, product: { select: { title: true } } } } } }, shippingAddress: { select: { firstName: true, lastName: true, countryCode: true } } },
    }),
  ]);
  return {
    total,
    page,
    pageSize,
    rows: rows.map((c) => ({
      id: c.id,
      email: c.email,
      name: c.shippingAddress ? [c.shippingAddress.firstName, c.shippingAddress.lastName].filter(Boolean).join(" ") : null,
      country: c.shippingAddress?.countryCode ?? null,
      startedAt: c.checkoutStartedAt,
      total: c.totalAmount || c.lines.reduce((s, l) => s + l.variant.price * l.quantity, 0),
      currencyCode: c.currencyCode,
      recoveryEmailState: c.recoveryEmailState,
      recoveredAt: c.recoveredAt,
      items: c.lines.map((l) => `${l.variant.product.title}${l.variant.title === "Default Title" ? "" : ` (${l.variant.title})`} × ${l.quantity}`),
    })),
  };
}
