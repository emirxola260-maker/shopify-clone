import { db } from "@/server/db";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";

/**
 * Abandoned-checkout recovery link (sent by email): puts the saved cart back in the buyer's
 * browser and sends them to checkout. Unknown or completed carts go to the cart page instead.
 */
export async function GET(_request: Request, { params }: RouteContext<"/sf/[mode]/[key]/checkouts/recover/[token]">) {
  const { mode, key, token } = await params;
  const store = mode === "domain" ? (await getStoreByDomain(decodeURIComponent(key)))?.store : mode === "sub" || mode === "path" ? await getStoreByHandle(key) : null;
  if (!store) return new Response("Not found", { status: 404 });
  const base = mode === "path" ? `/s/${key}` : "";
  const cart = await db.cart.findFirst({ where: { storeId: store.id, recoveryToken: token }, select: { id: true, status: true, recoveryEmailState: true, recoveredAt: true } });
  if (!cart || cart.status !== "ACTIVE") return new Response(null, { status: 303, headers: { Location: `${base}/cart` } });
  if (cart.recoveryEmailState === "SENT" && !cart.recoveredAt) await db.cart.update({ where: { id: cart.id }, data: { recoveredAt: new Date() } });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: { Location: `${base}/checkout`, "Set-Cookie": `cart_${store.id}=${cart.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}` },
  });
}
