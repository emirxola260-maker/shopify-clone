import "server-only";
import { db } from "@/server/db";
import { financialStatusLabel, fulfillmentStatusLabel } from "@/lib/commerce/order-status";

export type CustomerOrderRow = {
  id: string;
  name: string;
  processedAt: Date;
  statusPageToken: string;
  financialStatus: string;
  financialStatusLabel: string;
  fulfillmentStatus: string;
  fulfillmentStatusLabel: string;
  cancelled: boolean;
  itemCount: number;
  totalPrice: number;
  currencyCode: string;
};

export const CUSTOMER_ORDERS_PAGE_SIZE = 20;

/** A customer's order history in one store, newest first. Always scoped by store and customer. */
export async function listCustomerOrders(storeId: string, customerId: string, opts: { page?: number } = {}) {
  const pageSize = CUSTOMER_ORDERS_PAGE_SIZE;
  const where = { storeId, customerId };
  const total = await db.order.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(opts.page ?? 1) || 1), pageCount);
  const rows = await db.order.findMany({
    where,
    orderBy: [{ processedAt: "desc" }, { number: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      name: true,
      processedAt: true,
      statusPageToken: true,
      financialStatus: true,
      fulfillmentStatus: true,
      cancelledAt: true,
      totalPrice: true,
      currencyCode: true,
      lineItems: { select: { quantity: true } },
    },
  });
  const orders: CustomerOrderRow[] = rows.map((o) => ({
    id: o.id,
    name: o.name,
    processedAt: o.processedAt,
    statusPageToken: o.statusPageToken,
    financialStatus: o.financialStatus,
    financialStatusLabel: financialStatusLabel(o.financialStatus),
    fulfillmentStatus: o.fulfillmentStatus,
    fulfillmentStatusLabel: fulfillmentStatusLabel(o.fulfillmentStatus),
    cancelled: Boolean(o.cancelledAt),
    itemCount: o.lineItems.reduce((sum, l) => sum + l.quantity, 0),
    totalPrice: o.totalPrice,
    currencyCode: o.currencyCode,
  }));
  return { total, page, pageCount, pageSize, orders };
}
