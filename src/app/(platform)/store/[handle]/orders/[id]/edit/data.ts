import "server-only";
import { db } from "@/server/db";
import type { OrderEditPlan } from "@/lib/commerce/order-edit";
import type { OrderEditStateView } from "@/server/modules/orders/edit";
import { lineItemImages } from "../../_lib/line-images";
import type { OrderEditLineView, OrderEditPageData } from "./types";

/** Everything the edit screen needs, as plain serializable data (storeId-scoped). */
export async function loadOrderEditPageData(
  storeId: string,
  state: OrderEditStateView,
  initialPlan: OrderEditPlan,
  opts: { canRefund: boolean; gatewayName: string | null },
): Promise<OrderEditPageData> {
  const locationIds = [...new Set(state.lines.map((l) => l.locationId).filter((x): x is string => Boolean(x)))];
  const [images, locations] = await Promise.all([
    lineItemImages(storeId, state.lines),
    locationIds.length ? db.location.findMany({ where: { storeId, id: { in: locationIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);
  const locationName = new Map(locations.map((l) => [l.id, l.name]));

  const lines: OrderEditLineView[] = state.lines.map((l) => ({
    id: l.id,
    name: l.name,
    title: l.title,
    variantTitle: l.variantTitle,
    sku: l.sku,
    imageUrl: images.get(l.id)?.url ?? null,
    quantity: l.quantity,
    fulfilledQuantity: l.fulfilledQuantity,
    removable: l.removable,
    unitPrice: l.unitPrice,
    tracked: l.tracked,
    locationName: l.locationId ? (locationName.get(l.locationId) ?? null) : null,
    addedByEdit: l.addedByEdit,
    lockedReason:
      l.quantity === 0
        ? "Already off this order"
        : l.removable === 0
          ? l.fulfilledQuantity > 0
            ? "Fulfilled — can't be edited"
            : "Promised to a return"
          : l.removable < l.quantity
            ? `${l.quantity - l.removable} of these can't be edited`
            : null,
  }));

  return {
    orderId: state.orderId,
    orderName: state.orderName,
    currency: state.currencyCode,
    financialStatus: state.financialStatus,
    email: state.email,
    taxesIncluded: state.taxesIncluded,
    canRefund: opts.canRefund,
    marketPriceAdjustmentBps: state.marketPriceAdjustmentBps,
    totalPrice: state.totalPrice,
    refundable: Math.max(0, state.totalReceived - state.totalRefunded),
    gatewayName: opts.gatewayName,
    lines,
    initialPlan,
  };
}
