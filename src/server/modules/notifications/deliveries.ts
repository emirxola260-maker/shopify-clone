import "server-only";
import type { NotificationDeliveryStatus, NotificationKind } from "@/generated/prisma/client";
import { db } from "@/server/db";

/**
 * The delivery log (NotificationDelivery): one row per email the store sent or decided not to
 * send. Rows are written by the sender in index.tsx; this file only reads them.
 */

export type DeliveryView = {
  id: string;
  kind: NotificationKind;
  recipient: string;
  subject: string;
  status: NotificationDeliveryStatus;
  /** why it wasn't sent (SUPPRESSED) or what went wrong (FAILED) */
  reason: string | null;
  createdAt: Date;
  sentAt: Date | null;
  order: { id: string; name: string } | null;
};

/** The store's most recent deliveries, newest first, with the name of the order each one is about. */
export async function listRecentDeliveries(storeId: string, take = 50): Promise<DeliveryView[]> {
  const rows = await db.notificationDelivery.findMany({
    where: { storeId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: { id: true, kind: true, recipient: true, subject: true, status: true, error: true, createdAt: true, sentAt: true, orderId: true },
  });
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((id): id is string => Boolean(id)))];
  const orders = orderIds.length ? await db.order.findMany({ where: { storeId, id: { in: orderIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(orders.map((o) => [o.id, o.name]));
  return rows.map((r) => {
    const name = r.orderId ? names.get(r.orderId) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      recipient: r.recipient,
      subject: r.subject,
      status: r.status,
      reason: r.error,
      createdAt: r.createdAt,
      sentAt: r.sentAt,
      order: r.orderId && name ? { id: r.orderId, name } : null,
    };
  });
}
