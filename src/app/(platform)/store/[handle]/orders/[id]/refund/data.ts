import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";
import type { SuggestedRefund } from "@/lib/commerce/refunds";
import { byShipmentAge, refundedFulfilledUnits, restockableFulfilledUnits, restockedByReturns, shipmentLocations, takeFromShipments, type LineShipment } from "@/lib/commerce/returns";
import { returnStatesOf } from "@/server/modules/orders/returns";
import { lineItemImages } from "../../_lib/line-images";
import type { RefundGatewayView, RefundLineView, RefundPageData } from "./types";

type Order = OrderDetail["order"];

/** Units of a line that can still be refunded (same rule as the refund engine). */
function refundableQuantity(li: Order["lineItems"][number]) {
  return Math.max(0, Math.min(li.currentQuantity, li.quantity - li.refundedQuantity));
}

/**
 * How many units of each line a refund from this return should offer: what has arrived and has not
 * been paid for yet, capped by what the order still allows to be refunded. Refunding units that
 * have not arrived is allowed (a customer with proof of postage), it is just not the default.
 */
export function returnRefundSeed(ret: Order["returns"][number], order: Order) {
  return ret.lineItems
    .map((l) => {
      const li = order.lineItems.find((x) => x.id === l.lineItemId);
      const refundable = li ? refundableQuantity(li) : 0;
      return {
        lineItemId: l.lineItemId,
        defaultQuantity: Math.max(0, Math.min(l.receivedQuantity - l.refundedQuantity, refundable)),
        maxQuantity: Math.max(0, Math.min(l.quantity - l.refundedQuantity, refundable)),
      };
    })
    .filter((l) => l.maxQuantity > 0);
}

/**
 * Captured payments with what is left to send back on each (same rule as createRefund),
 * oldest capture first: the refund engine treats later list entries as newer.
 */
function refundGateways(order: Order): RefundGatewayView[] {
  const sentBack = new Map<string, number>();
  for (const t of order.transactions) {
    if (t.parentTransactionId && t.kind === "REFUND" && t.status !== "FAILURE" && t.status !== "ERROR") {
      sentBack.set(t.parentTransactionId, (sentBack.get(t.parentTransactionId) ?? 0) + t.amount);
    }
  }
  return order.transactions
    .filter((t) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS")
    .sort((a, b) => a.processedAt.getTime() - b.processedAt.getTime())
    .map((t) => ({
      id: t.id,
      gateway: t.gateway,
      name: t.formattedGateway || t.gateway,
      refundable: Math.max(0, t.amount - (sentBack.get(t.id) ?? 0)),
      processedAt: t.processedAt.toISOString(),
    }));
}

/** Everything the refund screen needs, as plain serializable data (storeId-scoped). */
export async function loadRefundPageData(storeId: string, order: Order, initialSuggestion: SuggestedRefund, returnId: string | null = null): Promise<RefundPageData> {
  const [locations, images] = await Promise.all([
    db.location.findMany({
      where: { storeId, isActive: true },
      select: { id: true, name: true },
      orderBy: [{ isDefault: "desc" }, { fulfillmentPriority: "asc" }, { name: "asc" }],
    }),
    lineItemImages(storeId, order.lineItems),
  ]);
  const returnStates = returnStatesOf(order.returns);
  const settling = returnId ? (order.returns.find((r) => r.id === returnId) ?? null) : null;
  // the parcels each line left in, oldest first — the same list, in the same order, the refund
  // service walks to decide where restocked units go back (orders/operations.ts)
  const shipped = new Map<string, (LineShipment & { locationName: string })[]>();
  for (const f of order.fulfillments.filter((f) => f.status === "SUCCESS").sort(byShipmentAge)) {
    for (const fl of f.lineItems) {
      shipped.set(fl.lineItemId, [...(shipped.get(fl.lineItemId) ?? []), { id: f.id, locationId: f.locationId, locationName: f.location.name, quantity: fl.quantity }]);
    }
  }

  const lines: RefundLineView[] = order.lineItems.map((li) => {
    const refundable = refundableQuantity(li);
    // the fulfillment order holding this line decides where unshipped units go back
    const fos = order.fulfillmentOrders.filter((fo) => fo.lineItems.some((x) => x.lineItemId === li.id));
    const fo = fos.find((f) => f.status !== "CLOSED" && f.status !== "CANCELLED") ?? fos[0];
    const open = fos.filter((f) => f.status !== "CLOSED" && f.status !== "CANCELLED").reduce((sum, f) => sum + f.lineItems.filter((x) => x.lineItemId === li.id).reduce((s, x) => s + x.remainingQuantity, 0), 0);
    const engineLine = { lineItemId: li.id, quantity: li.quantity, fulfilledQuantity: li.fulfilledQuantity, refundedQuantity: li.refundedQuantity, openRemaining: open };
    const alreadyBack = restockedByReturns(li.id, returnStates);
    // what each parcel still owes back: everything it carried that no refund has taken yet, kept
    // parcel by parcel so the screen can take from it in the order createRefund takes from it
    const parcels = shipped.get(li.id) ?? [];
    const names = new Map(parcels.map((p) => [p.locationId, p.locationName]));
    const shipments: RefundLineView["shipments"] = takeFromShipments(
      parcels,
      parcels.reduce((sum, p) => sum + p.quantity, 0),
      refundedFulfilledUnits(engineLine),
    ).map((s) => ({ ...s, locationName: names.get(s.locationId) ?? "" }));
    // one shelf or several: what decides whether a single location can answer for this line
    const shelves = shipmentLocations(shipments);
    // a refund that settles a return never restocks: the receipt already decided where those units went
    const onSettlingReturn = Boolean(settling?.lineItems.some((l) => l.lineItemId === li.id));
    return {
      id: li.id,
      name: li.name,
      title: li.title,
      variantTitle: li.variantTitle,
      sku: li.sku,
      imageUrl: images.get(li.id)?.url ?? null,
      refundable,
      refundedQuantity: li.refundedQuantity,
      // the same count createRefund uses: what is still on an open fulfillment order, not
      // currentQuantity − fulfilledQuantity, which stops being the unshipped count once a refund has
      // taken shipped units off the line. A line this refund settles a return for is shipped units
      // only, so none of it comes off a fulfillment order.
      unfulfilled: onSettlingReturn ? 0 : Math.min(refundable, open),
      unitPrice: li.quantity > 0 ? Math.round(li.discountedTotal / li.quantity) : 0,
      originalUnitPrice: li.originalUnitPrice,
      canRestock: Boolean(li.variant?.inventoryItem.tracked) && !onSettlingReturn,
      restockableUnits: onSettlingReturn ? 0 : restockableFulfilledUnits(engineLine, returnStates),
      restockBlockedReason: onSettlingReturn
        ? `Stock was dealt with when ${settling!.name} was received`
        : alreadyBack > 0
          ? `${alreadyBack} came back on a return and ${alreadyBack === 1 ? "is" : "are"} already in stock`
          : null,
      shipments,
      // the one shelf these units came off, when there is one: the parcel's own location, not the
      // fulfillment order's (a split line's first fulfillment order is not where every unit shipped
      // from). With nothing shipped yet, the fulfillment order still answers for the unshipped units.
      locationId: shelves.length === 1 ? shelves[0].locationId : (fo?.assignedLocation.id ?? locations[0]?.id ?? null),
      locationName: shelves.length === 1 ? (names.get(shelves[0].locationId) ?? "") : (fo?.assignedLocation.name ?? locations[0]?.name ?? null),
    };
  });

  return {
    orderId: order.id,
    orderName: order.name,
    currency: order.currencyCode,
    financialStatus: order.financialStatus,
    email: order.email,
    taxesIncluded: order.taxesIncluded,
    totalRefunded: order.totalRefunded,
    lines,
    shippingTitle: order.shippingLines.map((s) => s.title).join(", ") || null,
    hasShipping: order.shippingLines.length > 0,
    gateways: refundGateways(order),
    locations,
    initialSuggestion,
    fromReturn: settling ? { id: settling.id, name: settling.name, lines: returnRefundSeed(settling, order) } : null,
  };
}
