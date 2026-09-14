import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";

/**
 * Read-side helpers for the Fulfill items page. Everything is scoped to the store; the
 * order itself comes from getOrderDetail. Labels, images and permissions come from ../../_lib.
 */
export type DetailFulfillmentOrder = OrderDetail["order"]["fulfillmentOrders"][number];
type Status = DetailFulfillmentOrder["status"];

/** Statuses that can still receive fulfillments (possibly after a hold is released or a schedule is due). */
const OPEN_STATUSES: readonly Status[] = ["OPEN", "IN_PROGRESS", "ON_HOLD", "SCHEDULED", "INCOMPLETE"];
/** Statuses the fulfillment engine accepts a fulfillment from right now. */
const FULFILLABLE_STATUSES: readonly Status[] = ["OPEN", "IN_PROGRESS"];

export const unitsRemaining = (fo: DetailFulfillmentOrder) => fo.lineItems.reduce((sum, l) => sum + l.remainingQuantity, 0);

export const isFulfillable = (fo: DetailFulfillmentOrder) => FULFILLABLE_STATUSES.includes(fo.status);

/** Fulfillment orders that still have units left to fulfill, in creation order. */
export function pendingFulfillmentOrders(list: DetailFulfillmentOrder[]) {
  return list.filter((fo) => OPEN_STATUSES.includes(fo.status) && unitsRemaining(fo) > 0);
}

/** Default selection when no ?fo= is given: the first fulfillable one, else the first pending one (to explain why). */
export function defaultFulfillmentOrder(pending: DetailFulfillmentOrder[]) {
  return pending.find(isFulfillable) ?? pending[0] ?? null;
}

/** Address and pickup details of the location a fulfillment order ships from. */
export async function fulfillmentLocation(storeId: string, locationId: string) {
  return db.location.findFirst({
    where: { id: locationId, storeId },
    select: { name: true, address1: true, address2: true, city: true, provinceCode: true, zip: true, countryCode: true, localPickupInstructions: true },
  });
}
