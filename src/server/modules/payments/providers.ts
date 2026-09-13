import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { toHandle } from "@/lib/handle";
import { stripeConfigured, stripeTestMode } from "@/server/payments/stripe";

export const MANUAL_PRESETS = [
  { handle: "cash-on-delivery", name: "Cash on Delivery (COD)", instructions: "Pay with cash when your order is delivered." },
  { handle: "bank-deposit", name: "Bank Deposit", instructions: "Transfer the order total to our bank account. Your order ships when the payment arrives." },
  { handle: "money-order", name: "Money Order", instructions: "Send a money order for the order total." },
] as const;

export const manualProviderSchema = z.object({
  name: z.string().trim().min(1, "Name can't be blank").max(80),
  instructions: z.string().trim().max(1000).nullish().transform((v) => v || null),
  additionalDetails: z.string().trim().max(2000).nullish().transform((v) => v || null),
  enabled: z.boolean().default(true),
});

export async function listPaymentProviders(storeId: string) {
  const providers = await db.paymentProvider.findMany({ where: { storeId }, orderBy: [{ kind: "desc" }, { position: "asc" }, { createdAt: "asc" }] });
  return { providers, stripe: { configured: stripeConfigured(), testMode: stripeTestMode() } };
}

export async function saveManualProvider(storeId: string, providerId: string | null, raw: unknown) {
  const input = manualProviderSchema.parse(raw);
  if (providerId) {
    const existing = await db.paymentProvider.findFirst({ where: { id: providerId, storeId, kind: "MANUAL" } });
    if (!existing) throw new UserError("Payment method not found");
    return db.paymentProvider.update({ where: { id: providerId }, data: input });
  }
  const base = toHandle(input.name) || "manual";
  let handle = base;
  for (let n = 2; await db.paymentProvider.findUnique({ where: { storeId_handle: { storeId, handle } } }); n++) handle = `${base}-${n}`;
  const count = await db.paymentProvider.count({ where: { storeId } });
  return db.paymentProvider.create({ data: { storeId, kind: "MANUAL", handle, position: count, ...input } });
}

export async function deleteProvider(storeId: string, providerId: string) {
  await db.paymentProvider.deleteMany({ where: { id: providerId, storeId } });
}

/** Turn card payments (Stripe) on or off for a store; requires platform Stripe keys. */
export async function setStripeProvider(storeId: string, input: { enabled: boolean; captureMethod: "AUTOMATIC" | "MANUAL" }) {
  if (input.enabled && !stripeConfigured()) throw new UserError("Add STRIPE_SECRET_KEY and NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY to the environment first");
  const existing = await db.paymentProvider.findFirst({ where: { storeId, kind: "STRIPE" } });
  if (existing) return db.paymentProvider.update({ where: { id: existing.id }, data: { enabled: input.enabled, captureMethod: input.captureMethod, stripeLivemode: !stripeTestMode() } });
  return db.paymentProvider.create({
    data: { storeId, kind: "STRIPE", handle: "stripe", name: "Credit card", position: -1, enabled: input.enabled, captureMethod: input.captureMethod, stripeLivemode: !stripeTestMode() },
  });
}

/** Methods a shopper can pick at checkout (Stripe only when keys are present). */
export async function checkoutPaymentMethods(storeId: string) {
  const providers = await db.paymentProvider.findMany({ where: { storeId, enabled: true }, orderBy: [{ kind: "desc" }, { position: "asc" }] });
  return providers.filter((p) => p.kind === "MANUAL" || stripeConfigured());
}
