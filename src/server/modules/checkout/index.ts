import "server-only";

/**
 * Checkout service (docs/PLAN.md Appendix C). The storefront calls these through
 * src/storefront/checkout-actions.ts; the Stripe webhook route uses handleStripeEvent.
 */
export {
  FREE_PAYMENT_METHOD_ID,
  applyDiscountCode,
  beginCardPayment,
  completeWithManualPayment,
  finalizeCardPayment,
  getCheckoutView,
  onCartChanged,
  removeDiscountCode,
  removeGiftCard,
  selectDelivery,
  setContact,
  setDeliveryMode,
  setShippingAddress,
  settleCartPayment,
  startCheckout,
  syncCheckoutCustomer,
} from "./service";
export { convertStripePayment, handleStripeEvent, type WebhookOutcome } from "./stripe-orders";
export { runCheckoutMaintenance } from "./maintenance";
export { reprocessStripeEvent, runStripeEventMaintenance, type StripeEventMaintenanceResult } from "./stripe-maintenance";
