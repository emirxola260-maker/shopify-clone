import "server-only";
import { db } from "@/server/db";
import type { OrderDetail } from "@/server/modules/orders/queries";

/**
 * Read-side helpers for the Fulfill items page. Everything is scoped to the store; the
 * order itself comes from getOrderDetail.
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

export const HOLD_REASON_LABELS: Record<DetailFulfillmentOrder["holds"][number]["reason"], string> = {
  AWAITING_PAYMENT: "Awaiting payment",
  INVENTORY_OUT_OF_STOCK: "Inventory out of stock",
  INCORRECT_ADDRESS: "Incorrect address",
  HIGH_RISK_OF_FRAUD: "High risk of fraud",
  OTHER: "Other",
};

export function deliveryMethodLabel(fo: Pick<DetailFulfillmentOrder, "deliveryMethodType" | "deliveryMethodName">, fallbackTitle: string | null) {
  const name = fo.deliveryMethodName ?? fallbackTitle;
  switch (fo.deliveryMethodType) {
    case "PICK_UP":
      return name ? `Pickup (${name})` : "Pickup";
    case "LOCAL":
      return name ? `Local delivery (${name})` : "Local delivery";
    case "NONE":
      return "No delivery required";
    default:
      return name ?? "Shipping";
  }
}

type ImageSource = { id: string; imageUrl: string | null; variantId: string | null; productId: string | null };
type Media = { alt: string | null; mediaFile: { url: string; alt: string | null } } | null;

/** Thumbnail per line item: the snapshot taken at checkout, else the variant image, else the product's featured image. */
export async function lineItemImages(storeId: string, lines: ImageSource[]) {
  const variantIds = [...new Set(lines.flatMap((l) => (l.imageUrl || !l.variantId ? [] : [l.variantId])))];
  const productIds = [...new Set(lines.flatMap((l) => (l.imageUrl || !l.productId ? [] : [l.productId])))];
  const mediaSelect = { select: { alt: true, mediaFile: { select: { url: true, alt: true } } } } as const;
  const [variants, products] = await Promise.all([
    variantIds.length ? db.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, media: mediaSelect } }) : Promise.resolve([]),
    productIds.length ? db.product.findMany({ where: { storeId, id: { in: productIds } }, select: { id: true, featuredMedia: mediaSelect } }) : Promise.resolve([]),
  ]);
  const byVariant = new Map<string, Media>(variants.map((v) => [v.id, v.media]));
  const byProduct = new Map<string, Media>(products.map((p) => [p.id, p.featuredMedia]));
  return new Map(
    lines.map((l) => {
      if (l.imageUrl) return [l.id, { url: l.imageUrl, alt: null }] as const;
      const media = (l.variantId ? byVariant.get(l.variantId) : null) ?? (l.productId ? byProduct.get(l.productId) : null) ?? null;
      return [l.id, media ? { url: media.mediaFile.url, alt: media.alt ?? media.mediaFile.alt } : null] as const;
    }),
  );
}

/** Address and pickup details of the location a fulfillment order ships from. */
export async function fulfillmentLocation(storeId: string, locationId: string) {
  return db.location.findFirst({
    where: { id: locationId, storeId },
    select: { name: true, address1: true, address2: true, city: true, provinceCode: true, zip: true, countryCode: true, localPickupInstructions: true },
  });
}
