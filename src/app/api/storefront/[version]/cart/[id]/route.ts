import * as z from "zod";
import { getCart, updateCartNote } from "@/server/modules/cart";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { authenticateStorefront } from "@/server/api/auth";
import { checkoutHandoffUrl } from "@/server/api/checkout-link";
import { ApiError, apiOk, assertApiVersion, corsPreflight, readRawJson, withApiRoute } from "@/server/api/http";
import { storefrontCart } from "@/server/api/serialize";

/**
 * Read or annotate a cart. The cart id is a bearer capability, exactly like the cart_{storeId}
 * cookie on the storefront: whoever holds it holds that cart. The answer carries no buyer details,
 * which is what makes that safe — and constrains what may ever be added to it.
 */

type Ctx = RouteContext<"/api/storefront/[version]/cart/[id]">;

const notePatchSchema = z.object({ note: z.string().max(5000) });

async function loadCart(storeId: string, id: string) {
  const cart = await getCart(storeId, idParamSchema.parse(id));
  if (!cart) throw new ApiError("not_found", "Cart not found");
  return cart;
}

export const GET = withApiRoute(
  async (request: Request, ctx: Ctx) => {
    const { version, id } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const cart = await loadCart(store.id, id);
    return apiOk(storefrontCart(cart, await checkoutHandoffUrl(store.id, cart.id)), { headers: rateHeaders });
  },
  { cors: true },
);

export const PATCH = withApiRoute(
  async (request: Request, ctx: Ctx) => {
    const { version, id } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const cart = await loadCart(store.id, id);
    const { note } = notePatchSchema.parse(await readRawJson(request));
    await updateCartNote(store.id, cart.id, note);
    const updated = await loadCart(store.id, cart.id);
    return apiOk(storefrontCart(updated, await checkoutHandoffUrl(store.id, updated.id)), { headers: rateHeaders });
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
