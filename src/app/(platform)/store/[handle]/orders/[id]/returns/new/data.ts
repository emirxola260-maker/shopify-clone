import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";
import { returnableUnits } from "@/server/modules/orders/returns";
import { lineItemImages } from "../../../_lib/line-images";
import type { ReturnableLineView } from "../types";

type Order = OrderDetail["order"];

/**
 * The lines the "Return items" screen offers, with how many units of each are still returnable.
 * The cap comes from the returns engine, and the service applies it again on the write.
 */
export async function loadReturnableLines(storeId: string, order: Order): Promise<ReturnableLineView[]> {
  const variantIds = order.lineItems.map((l) => l.variant?.id).filter((x): x is string => Boolean(x));
  const [variants, images] = await Promise.all([
    variantIds.length
      ? db.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, inventoryItem: { select: { tracked: true } } } })
      : Promise.resolve([]),
    lineItemImages(storeId, order.lineItems),
  ]);
  const tracked = new Map(variants.map((v) => [v.id, v.inventoryItem.tracked]));
  // the order page's returns include carries everything the engine needs; no second read
  const returnable = returnableUnits(order);

  return order.lineItems
    .map((li) => ({
      id: li.id,
      name: li.name,
      title: li.title,
      variantTitle: li.variantTitle,
      sku: li.sku,
      imageUrl: images.get(li.id)?.url ?? null,
      returnable: returnable.get(li.id) ?? 0,
      fulfilledQuantity: li.fulfilledQuantity,
      unitPrice: li.quantity > 0 ? Math.round(li.discountedTotal / li.quantity) : li.originalUnitPrice,
      tracked: Boolean(li.variant && tracked.get(li.variant.id)),
    }))
    .filter((l) => l.returnable > 0);
}
