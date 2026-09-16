"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import * as z from "zod";
import {
  applyDiscountCode,
  beginCardPayment,
  completeWithManualPayment,
  finalizeCardPayment,
  getCheckoutView,
  removeDiscountCode,
  removeGiftCard,
  selectDelivery,
  setContact,
  setDeliveryMode,
  setShippingAddress,
} from "@/server/modules/checkout";
import type { CheckoutActionResult } from "@/server/modules/checkout/types";
import { UserError } from "@/lib/action";
import { marketCountryCookie } from "@/server/modules/markets";
import { addressInputSchema } from "@/server/modules/orders/core";

const idSchema = z.string().min(1).max(64);

async function cartIdFor(storeId: string) {
  idSchema.parse(storeId);
  return (await cookies()).get(`cart_${storeId}`)?.value ?? null;
}

/** Run a checkout mutation and always hand back the fresh checkout view. */
async function run<T>(storeId: string, fn: (cartId: string) => Promise<T>): Promise<CheckoutActionResult<T>> {
  const cartId = await cartIdFor(storeId);
  if (!cartId) return { ok: false, error: "Your cart is empty", view: null };
  try {
    const data = await fn(cartId);
    const view = await getCheckoutView(storeId, cartId);
    if (!view && data === undefined) return { ok: false, error: "Your cart is empty", view: null };
    return { ok: true, view, data };
  } catch (e) {
    if (e instanceof z.ZodError) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of e.issues) (fieldErrors[issue.path.join(".") || "_"] ??= []).push(issue.message);
      return { ok: false, error: "Please check the highlighted fields", fieldErrors, view: await getCheckoutView(storeId, cartId) };
    }
    if (e instanceof UserError || (e instanceof Error && e.name === "UserError")) return { ok: false, error: e.message, view: await getCheckoutView(storeId, cartId) };
    throw e;
  }
}

export async function setContactAction(storeId: string, input: { email: string; acceptsMarketing: boolean }) {
  return run(storeId, (cartId) => setContact(storeId, cartId, z.object({ email: z.email("Enter a valid email"), acceptsMarketing: z.boolean() }).parse(input)));
}

export async function setShippingAddressAction(storeId: string, input: unknown) {
  const result = await run(storeId, (cartId) => setShippingAddress(storeId, cartId, addressInputSchema.parse(input)));
  // the catalogue follows the address the buyer entered: this is the only place the cookie is written
  if (result.ok) {
    const address = addressInputSchema.safeParse(input);
    if (address.success) {
      (await cookies()).set(marketCountryCookie(storeId), address.data.countryCode, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 30 * 86_400 });
    }
  }
  return result;
}

export async function setDeliveryModeAction(storeId: string, mode: "SHIP" | "PICKUP") {
  return run(storeId, (cartId) => setDeliveryMode(storeId, cartId, z.enum(["SHIP", "PICKUP"]).parse(mode)));
}

export async function selectDeliveryAction(storeId: string, handle: string) {
  return run(storeId, (cartId) => selectDelivery(storeId, cartId, z.string().min(1).max(500).parse(handle)));
}

export async function applyDiscountCodeAction(storeId: string, code: string) {
  return run(storeId, (cartId) => applyDiscountCode(storeId, cartId, z.string().trim().min(1, "Enter a discount code or gift card").max(255).parse(code)));
}

export async function removeGiftCardAction(storeId: string, giftCardId: string) {
  return run(storeId, (cartId) => removeGiftCard(storeId, cartId, idSchema.parse(giftCardId)));
}

export async function removeDiscountCodeAction(storeId: string, code: string) {
  return run(storeId, (cartId) => removeDiscountCode(storeId, cartId, z.string().max(255).parse(code)));
}

export async function completeManualAction(storeId: string, providerId: string, paymentKey?: string | null) {
  const key = z.string().max(128).nullish().parse(paymentKey);
  const res = await run(storeId, (cartId) => completeWithManualPayment(storeId, cartId, idSchema.parse(providerId), key));
  if (res.ok) refresh();
  return res;
}

export async function beginCardPaymentAction(storeId: string) {
  return run(storeId, (cartId) => beginCardPayment(storeId, cartId));
}

export async function finalizeCardPaymentAction(storeId: string, paymentIntentId: string) {
  const res = await run(storeId, (cartId) => finalizeCardPayment(storeId, cartId, idSchema.parse(paymentIntentId)));
  if (res.ok) refresh();
  return res;
}
