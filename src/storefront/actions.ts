"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import * as z from "zod";
import { addToCart, getCart, updateCartLine, updateCartNote, type CartView } from "@/server/modules/cart";
import { giftCardRecipientAttributes, giftCardRecipientSchema } from "@/server/modules/cart/attributes";
import { UserError } from "@/lib/action";

const cookieName = (storeId: string) => `cart_${storeId}`;
const idSchema = z.string().min(1).max(64);

async function currentCartId(storeId: string) {
  return (await cookies()).get(cookieName(storeId))?.value ?? null;
}

type CartResult = { ok: true; cart: CartView } | { ok: false; error: string; cart: CartView };

async function run(storeId: string, fn: (cartId: string | null) => Promise<string | null | void>): Promise<CartResult> {
  idSchema.parse(storeId);
  const jar = await cookies();
  let cartId = await currentCartId(storeId);
  try {
    const next = await fn(cartId);
    if (typeof next === "string" && next !== cartId) {
      cartId = next;
      jar.set(cookieName(storeId), next, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
    }
    refresh();
    return { ok: true, cart: await getCart(storeId, cartId) };
  } catch (e) {
    if (e instanceof UserError || (e instanceof Error && e.name === "UserError")) return { ok: false, error: e.message, cart: await getCart(storeId, cartId) };
    throw e;
  }
}

/** Who a gift card is being bought for; the shape, the limits and the folding live with the keys. */
export type GiftRecipientInput = z.input<typeof giftCardRecipientSchema>;

/**
 * Buyer-typed text, so a bad value is an answer on the page and not a crashed action: the caller
 * runs this inside `run`, whose catch turns a UserError into `{ ok: false, error }`. Whether the
 * *product* may take a recipient at all is the cart module's call — it is the one holding the
 * product row, so the rule covers the Storefront HTTP API's cart routes too, not just this form.
 */
function giftAttributes(gift: GiftRecipientInput | null | undefined) {
  if (!gift) return [];
  const parsed = giftCardRecipientSchema.safeParse(gift);
  if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? "Check the gift details");
  return giftCardRecipientAttributes(parsed.data);
}

export async function addToCartAction(storeId: string, variantId: string, quantity: number, gift?: GiftRecipientInput | null) {
  idSchema.parse(variantId);
  return run(storeId, (cartId) => addToCart(storeId, cartId, variantId, z.number().int().min(1).max(999).parse(quantity), giftAttributes(gift)));
}

export async function updateCartLineAction(storeId: string, lineId: string, quantity: number) {
  idSchema.parse(lineId);
  return run(storeId, async (cartId) => {
    if (!cartId) throw new UserError("Your cart is empty");
    await updateCartLine(storeId, cartId, lineId, z.number().int().min(0).max(999).parse(quantity));
  });
}

export async function updateCartNoteAction(storeId: string, note: string) {
  return run(storeId, async (cartId) => {
    if (cartId) await updateCartNote(storeId, cartId, String(note));
  });
}

export async function fetchCartAction(storeId: string) {
  idSchema.parse(storeId);
  return getCart(storeId, await currentCartId(storeId));
}
