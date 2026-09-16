/**
 * Plain serializable views for the return screens (the same discipline as refund/types.ts):
 * built on the server, passed to client forms, so everything here is strings, numbers and booleans.
 * Money is integer minor units in the order's currency.
 */

/** One order line on the "Return items" screen. */
export type ReturnableLineView = {
  /** LineItem id */
  id: string;
  name: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  /** units the customer can still be recorded as sending back */
  returnable: number;
  /** units that shipped, for context next to the cap */
  fulfilledQuantity: number;
  unitPrice: number;
  /** a tracked inventory item exists, so receiving these units can move stock */
  tracked: boolean;
};

/** One return line on the "Receive items" screen. */
export type ReceiveLineView = {
  /** ReturnLineItem id — what the form posts */
  id: string;
  name: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  /** units the customer said they would send back */
  quantity: number;
  receivedQuantity: number;
  /** units still to arrive (the cap on this receipt) */
  outstanding: number;
  reasonLabel: string | null;
  /** untracked lines take no disposition: there is no stock to put anywhere */
  tracked: boolean;
};
