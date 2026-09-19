/**
 * The checkout contract between the checkout service and the storefront checkout page.
 * Everything is JSON-serializable; money is integer minor units.
 */
import type { AddressInput } from "@/server/modules/orders/core";

export type CheckoutLine = {
  id: string;
  title: string;
  variantTitle: string | null;
  imageUrl: string | null;
  quantity: number;
  unitPrice: number;
  originalTotal: number;
  /** after product-level discounts */
  discountedTotal: number;
  available: boolean;
};

export type CheckoutDeliveryOption = {
  handle: string;
  type: "SHIPPING" | "PICK_UP" | "NONE";
  title: string;
  description: string | null;
  price: number;
  pickupLocationId: string | null;
};

export type CheckoutPaymentMethod = {
  id: string;
  kind: "STRIPE" | "MANUAL";
  name: string;
  /** shown under the method at checkout (manual methods) */
  details: string | null;
};

export type CheckoutSettingsView = {
  nameRequirement: "LAST_NAME" | "FULL_NAME";
  company: "HIDDEN" | "OPTIONAL" | "REQUIRED";
  address2: "HIDDEN" | "OPTIONAL" | "REQUIRED";
  phone: "HIDDEN" | "OPTIONAL" | "REQUIRED";
  showMarketingOption: boolean;
  marketingConsentPrechecked: boolean;
};

export type CheckoutView = {
  cartId: string;
  storeName: string;
  currencyCode: string;
  /**
   * The market this checkout is priced in. Every amount below is in `currencyCode`, always — the
   * display currency is only what the catalogue printed, so the page can say so once at the top.
   */
  market: { name: string; displayCurrencyCode: string | null };
  taxesIncluded: boolean;
  email: string | null;
  acceptsMarketing: boolean;
  /** the logged-in customer this checkout belongs to (email is then fixed) */
  customer: { email: string | null; name: string | null } | null;
  /**
   * The store's customer-accounts setting, carried whole: the contact section shows "Log in" on
   * anything but DISABLED, and on REQUIRED it warns before logging out, because the buyer cannot
   * pay as a guest afterwards (`assertReadyToPay` refuses a cart with no customer).
   */
  accounts: "DISABLED" | "OPTIONAL" | "REQUIRED";
  shippingAddress: AddressInput | null;
  requiresShipping: boolean;
  deliveryMode: "SHIP" | "PICKUP";
  pickupAvailable: boolean;
  lines: CheckoutLine[];
  deliveryOptions: CheckoutDeliveryOption[];
  /** no rate matches the address */
  unshippable: boolean;
  selectedDeliveryHandle: string | null;
  discountCodes: { code: string; applicable: boolean; reason: string | null }[];
  automaticDiscounts: { title: string; amount: number }[];
  /** applied gift cards: what each pays now (0 with a problem, e.g. deactivated since it was applied) */
  giftCards: { id: string; lastCharacters: string; amount: number; balance: number; problem: string | null }[];
  /** the store takes gift cards (the code field then reads "Discount code or gift card") */
  giftCardsAccepted: boolean;
  totals: {
    subtotal: number;
    lineDiscounts: number;
    orderDiscount: number;
    shipping: number | null;
    shippingDiscount: number;
    tax: number;
    total: number;
    /** paid by gift cards */
    giftCards: number;
    /** total minus gift cards: what the buyer still pays */
    amountDue: number;
  };
  paymentMethods: CheckoutPaymentMethod[];
  stripePublishableKey: string | null;
  settings: CheckoutSettingsView;
  /** blocking problems (e.g. an item sold out) the buyer must fix before paying */
  problems: string[];
  /**
   * Changes whenever what would be charged changes (items, prices, discounts, delivery, contact).
   * The page requests a new card payment when it changes: the server cancels intents on every change.
   */
  paymentKey: string;
  countries: { code: string; name: string }[];
};

/** view is null after a completed purchase (the cart is closed); data then carries the order token. */
export type CheckoutActionResult<T = null> = { ok: true; view: CheckoutView | null; data?: T } | { ok: false; error: string; fieldErrors?: Record<string, string[]>; view: CheckoutView | null };
