import type { OrderEditPlan } from "@/lib/commerce/order-edit";
import type { OrderFinancialStatus } from "@/lib/commerce/order-status";

/**
 * Client-safe view of the "Edit items" screen. Everything here is plain strings, numbers and
 * booleans; money is integer minor units in `currency`.
 */

export type OrderEditLineView = {
  id: string;
  name: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  /** units still on the order */
  quantity: number;
  /** units that have shipped: they can never be edited */
  fulfilledQuantity: number;
  /** units this edit may take off */
  removable: number;
  /** price per unit after the discounts the line was given at checkout */
  unitPrice: number;
  /** a tracked item, so removing a unit puts it back into stock */
  tracked: boolean;
  /** where a removed unit goes back */
  locationName: string | null;
  /** an earlier edit added this line */
  addedByEdit: boolean;
  /** why some units can't be removed (shipped, or promised to a return) */
  lockedReason: string | null;
};

export type OrderEditPageData = {
  orderId: string;
  orderName: string;
  currency: string;
  financialStatus: OrderFinancialStatus;
  email: string | null;
  taxesIncluded: boolean;
  /** the staff member may send money back, so removing items is offered */
  canRefund: boolean;
  /** this order's market adjustment, so the screen can say added items are priced for that market */
  marketPriceAdjustmentBps: number;
  totalPrice: number;
  /** what the order could still refund at all (received − already refunded) */
  refundable: number;
  gatewayName: string | null;
  lines: OrderEditLineView[];
  /** the plan for an empty request, so the summary starts on the order as it is */
  initialPlan: OrderEditPlan;
};

/** What the screen sends to preview and save (mirrors orderEditInputSchema). */
export type OrderEditDraftInput = {
  additions: { variantId: string; quantity: number }[];
  removals: { lineItemId: string; quantity: number }[];
  id?: string;
  reason?: string | null;
  notifyCustomer?: boolean;
};
