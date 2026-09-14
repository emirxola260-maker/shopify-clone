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
  selectDelivery,
  setContact,
  setDeliveryMode,
  setShippingAddress,
  startCheckout,
} from "./service";
export { convertStripePayment, handleStripeEvent, type WebhookOutcome } from "./stripe-orders";
export { runCheckoutMaintenance } from "./maintenance";
