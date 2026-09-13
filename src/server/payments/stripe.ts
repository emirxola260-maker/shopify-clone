import "server-only";
import Stripe from "stripe";
import { UserError } from "@/lib/action";

let client: Stripe | null = null;

/** Stripe is optional: without keys the store sells with manual payment methods only. */
export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);
}

export function stripeTestMode() {
  return (process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_test_");
}

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new UserError("Card payments are not set up for this store");
  client ??= new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: "Shopcraft" } });
  return client;
}

/** Verify a webhook payload against STRIPE_WEBHOOK_SECRET (throws on a bad signature). */
export function constructWebhookEvent(rawBody: string, signature: string | null): Stripe.Event {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
  if (!signature) throw new Error("Missing Stripe-Signature header");
  // a verification-only client works even when no API key is configured
  const verifier = client ?? new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_verification_only");
  return verifier.webhooks.constructEvent(rawBody, signature, secret);
}

/** Our integer minor units already match Stripe's smallest-currency-unit amounts (yen stays yen, cents stay cents). */
