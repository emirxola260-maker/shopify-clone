"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import * as z from "zod";
import { addToCart, getCart, updateCartLine, updateCartNote, type CartView } from "@/server/modules/cart";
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

export async function addToCartAction(storeId: string, variantId: string, quantity: number) {
  idSchema.parse(variantId);
  return run(storeId, (cartId) => addToCart(storeId, cartId, variantId, z.number().int().min(1).max(999).parse(quantity)));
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
