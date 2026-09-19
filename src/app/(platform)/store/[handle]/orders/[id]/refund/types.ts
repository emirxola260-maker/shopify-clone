import type { OrderFinancialStatus } from "@/lib/commerce/order-status";
import type { SuggestedRefund } from "@/lib/commerce/refunds";

/** One order line as the refund screen shows it (plain data, safe to pass to the client). */
export type RefundLineView = {
  id: string;
  name: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  /** Units still refundable (the engine's limit). */
  refundable: number;
  /** Units refunded by earlier refunds. */
  refundedQuantity: number;
  /** Of the refundable units, how many have not shipped yet (refunded first, restocked as CANCEL). */
  unfulfilled: number;
  /** Unit price after product-level discounts. */
  unitPrice: number;
  originalUnitPrice: number;
  /** A tracked inventory item exists and nothing else has already put these units back. */
  canRestock: boolean;
  /**
   * Shipped units this refund may still put back itself. Units a return received are already on the
   * shelf, so they are not in here — a per-unit cap, not a per-line switch: the rest of the line can
   * still be restocked.
   */
  restockableUnits: number;
  /** Why fewer units can be restocked than refunded (a return already handled them). */
  restockBlockedReason: string | null;
  /**
   * Where this line's shipped units still are: one entry per parcel, oldest parcel first, carrying
   * the units that parcel still owes back (what earlier refunds took is already gone from here).
   * Empty for a line that has not shipped.
   *
   * Per parcel rather than per location, because the screen has to take from this list in the same
   * order `createRefund` does to say where *this* refund's units are going — parcels from one shelf
   * are collapsed with `shipmentLocations()` at the moment of printing, not before. More than one
   * location in here means no single location is the right answer, which is what makes the screen
   * stop pre-seeding one and the service split the restock per parcel.
   */
  shipments: { id: string; locationId: string; locationName: string; quantity: number }[];
  /**
   * Where refunded units go back into stock by default: the one location this line shipped from,
   * else its fulfillment order's. Null-seeded on the form for a line with several shipments, whose
   * units go back per parcel instead.
   */
  locationId: string | null;
  locationName: string | null;
};

/** A captured payment the refund can be sent back to. */
export type RefundGatewayView = {
  id: string;
  gateway: string;
  name: string;
  /** Captured amount minus what earlier refunds already sent back. */
  refundable: number;
  processedAt: string;
};

export type RefundPageData = {
  orderId: string;
  orderName: string;
  currency: string;
  financialStatus: OrderFinancialStatus;
  email: string | null;
  taxesIncluded: boolean;
  totalRefunded: number;
  lines: RefundLineView[];
  shippingTitle: string | null;
  hasShipping: boolean;
  gateways: RefundGatewayView[];
  locations: { id: string; name: string }[];
  /** Engine suggestion for the request the screen opens with (max refundable, shipping left). */
  initialSuggestion: SuggestedRefund;
  /**
   * The screen was opened from a return (`?return=`): it prefills that return's units, never
   * restocks them again, and sends `returnId` so the service links the money to the return.
   */
  fromReturn: {
    id: string;
    name: string;
    lines: { lineItemId: string; defaultQuantity: number; maxQuantity: number }[];
  } | null;
};

/** The request the screen sends to preview/create (mirrors refundInputSchema). */
export type RefundDraftInput = {
  lines: { lineItemId: string; quantity: number; restockType?: "CANCEL" | "RETURN" | "NO_RESTOCK"; locationId?: string | null; fromFulfilled?: boolean }[];
  shipping: { amount: number } | null;
  amount?: number | null;
  reason?: string | null;
  notifyCustomer?: boolean;
  /** one per submission: a retried submit (e.g. after a network error) can't refund twice */
  idempotencyKey?: string | null;
  /** the return this refund settles; its units are shipped units, already dealt with at receipt */
  returnId?: string | null;
};
