"use client";

import { useState } from "react";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";

const stripePromises = new Map<string, Promise<Stripe | null>>();
const stripeFor = (key: string) => {
  if (!stripePromises.has(key)) stripePromises.set(key, loadStripe(key));
  return stripePromises.get(key)!;
};

/** Intent statuses where the money is already moving: the order is (or will be) placed from it. */
const GOING_THROUGH = new Set(["processing", "succeeded", "requires_capture"]);

type Handlers = {
  /** Shown under the payment section; null clears it. */
  onError: (message: string | null) => void;
  /** The intent was cancelled on the server because the checkout changed after it was created. */
  onOrderChanged: () => void;
  /** Turn a confirmed intent into an order; resolves true when the page is navigating away. */
  onFinalize: (paymentIntentId: string) => Promise<boolean>;
};

/**
 * Stripe Payment Element + "Pay now" for one PaymentIntent. Keyed by the client secret: the Element
 * can't switch intents after it mounts, so a new intent (the server creates one whenever the price
 * changes) remounts it. Redirect-based methods come back through /checkout/processing.
 */
export function CardPaymentForm({ publishableKey, clientSecret, base, total, disabled, ...handlers }: { publishableKey: string; clientSecret: string; base: string; total: string; disabled: boolean } & Handlers) {
  return (
    <Elements key={clientSecret} stripe={stripeFor(publishableKey)} options={{ clientSecret, appearance: { theme: "stripe" } }}>
      <CardPayment base={base} total={total} disabled={disabled} {...handlers} />
    </Elements>
  );
}

/** `disabled` while another checkout change is on its way: paying then would use an intent that change cancels. */
function CardPayment({ base, total, disabled, onError, onOrderChanged, onFinalize }: { base: string; total: string; disabled: boolean } & Handlers) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);

  const pay = async () => {
    if (!stripe || !elements || busy || disabled) return;
    setBusy(true);
    onError(null);
    let navigating = false;
    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: `${window.location.origin}${base}/checkout/processing` },
        redirect: "if_required",
      });
      if (!error) {
        if (paymentIntent) navigating = await onFinalize(paymentIntent.id);
      } else if (error.payment_intent && GOING_THROUGH.has(error.payment_intent.status)) {
        // confirmed already (a second click, another tab): place the order from it
        navigating = await onFinalize(error.payment_intent.id);
      } else if (error.payment_intent?.status === "canceled" || error.code === "payment_intent_unexpected_state") {
        onOrderChanged();
      } else {
        onError(error.message ?? "Your payment could not be processed. Try again or use another payment method.");
      }
    } catch {
      onError("Something went wrong while processing your payment. Check your connection and try again.");
    } finally {
      if (!navigating) setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PaymentElement options={{ layout: "tabs" }} />
      <button type="button" disabled={!stripe || !elements || busy || disabled} className="sf-button h-14 w-full text-base disabled:opacity-50" onClick={pay}>
        {busy ? "Processing…" : `Pay now · ${total}`}
      </button>
    </div>
  );
}
