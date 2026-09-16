import "server-only";
import { db } from "@/server/db";
import { ROOT_DOMAIN, storefrontUrl } from "@/lib/hosts";

/**
 * Where a headless client sends a buyer to pay. The Storefront API does not reimplement checkout:
 * it hands back the abandoned-checkout recovery link the emails already use, which plants the
 * cart_{storeId} cookie and lands the buyer on /checkout.
 *
 * The origin is read with plain queries rather than through src/server/storefront/domains.ts:
 * that module is "use cache" and reads request headers, neither of which a route handler called
 * from a test can afford.
 */

const local = ROOT_DOMAIN.startsWith("localhost") || ROOT_DOMAIN.startsWith("127.");

function originFor(host: string) {
  const port = local ? `:${ROOT_DOMAIN.split(":")[1] ?? "80"}` : "";
  return `${local ? "http" : "https"}://${host}${port}`;
}

/** The store's own address: its primary verified domain, or its Shopcraft subdomain. */
export async function storefrontOriginFor(storeId: string): Promise<string | null> {
  const [primary, organization] = await Promise.all([
    db.domain.findFirst({ where: { storeId, isPrimary: true, verificationStatus: "VERIFIED" }, select: { host: true } }),
    db.organization.findUnique({ where: { id: storeId }, select: { slug: true } }),
  ]);
  if (primary) return originFor(primary.host);
  return organization ? storefrontUrl(organization.slug).replace(/\/$/, "") : null;
}

/**
 * The checkout link for a cart, or null when the cart is gone. The recovery token is a bearer
 * capability exactly like the cart cookie — whoever holds it holds that cart.
 */
export async function checkoutHandoffUrl(storeId: string, cartId: string): Promise<string | null> {
  const cart = await db.cart.findFirst({ where: { id: cartId, storeId, status: "ACTIVE" }, select: { recoveryToken: true } });
  if (!cart?.recoveryToken) return null;
  const origin = await storefrontOriginFor(storeId);
  return origin ? `${origin}/checkouts/recover/${cart.recoveryToken}` : null;
}
