import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";
import { financialStatusLabel, type OrderFinancialStatus } from "@/lib/commerce/order-status";
import type { SuggestedRefund } from "@/lib/commerce/refunds";
import type { RefundGatewayView, RefundLineView, RefundPageData } from "./types";

type Order = OrderDetail["order"];

/** Units of a line that can still be refunded (same rule as the refund engine). */
function refundableQuantity(li: Order["lineItems"][number]) {
  return Math.max(0, Math.min(li.currentQuantity, li.quantity - li.refundedQuantity));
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
export async function loadRefundPageData(storeId: string, order: Order, initialSuggestion: SuggestedRefund): Promise<RefundPageData> {
  const variantIds = order.lineItems.map((l) => l.variant?.id).filter((x): x is string => Boolean(x));
  const [variants, locations] = await Promise.all([
    variantIds.length
      ? db.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, inventoryItem: { select: { tracked: true } } } })
      : Promise.resolve([]),
    db.location.findMany({
      where: { storeId, isActive: true },
      select: { id: true, name: true },
      orderBy: [{ isDefault: "desc" }, { fulfillmentPriority: "asc" }, { name: "asc" }],
    }),
  ]);
  const tracked = new Map(variants.map((v) => [v.id, v.inventoryItem.tracked]));

  const lines: RefundLineView[] = order.lineItems.map((li) => {
    const refundable = refundableQuantity(li);
    // the fulfillment order holding this line decides where unshipped units go back
    const fos = order.fulfillmentOrders.filter((fo) => fo.lineItems.some((x) => x.lineItemId === li.id));
    const fo = fos.find((f) => f.status !== "CLOSED" && f.status !== "CANCELLED") ?? fos[0];
    return {
      id: li.id,
      name: li.name,
      title: li.title,
      variantTitle: li.variantTitle,
      sku: li.sku,
      imageUrl: li.imageUrl,
      refundable,
      refundedQuantity: li.refundedQuantity,
      unfulfilled: Math.min(refundable, Math.max(0, li.currentQuantity - li.fulfilledQuantity)),
      unitPrice: li.quantity > 0 ? Math.round(li.discountedTotal / li.quantity) : 0,
      originalUnitPrice: li.originalUnitPrice,
      canRestock: Boolean(li.variant && tracked.get(li.variant.id)),
      locationId: fo?.assignedLocation.id ?? locations[0]?.id ?? null,
      locationName: fo?.assignedLocation.name ?? locations[0]?.name ?? null,
    };
  });

  return {
    orderId: order.id,
    orderName: order.name,
    currency: order.currencyCode,
    financialStatus: order.financialStatus,
    financialStatusLabel: financialStatusLabel(order.financialStatus as OrderFinancialStatus),
    email: order.email,
    taxesIncluded: order.taxesIncluded,
    totalRefunded: order.totalRefunded,
    lines,
    shippingTitle: order.shippingLines.map((s) => s.title).join(", ") || null,
    hasShipping: order.shippingLines.length > 0,
    gateways: refundGateways(order),
    locations,
    initialSuggestion,
  };
}
