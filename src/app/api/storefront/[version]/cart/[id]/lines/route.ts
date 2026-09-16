import * as z from "zod";
import { addToCart, getCart } from "@/server/modules/cart";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { authenticateStorefront } from "@/server/api/auth";
import { checkoutHandoffUrl } from "@/server/api/checkout-link";
import { ApiError, apiOk, assertApiVersion, corsPreflight, readRawJson, withApiRoute } from "@/server/api/http";
import { storefrontCart } from "@/server/api/serialize";

/**
 * Add one line. The stock rules are the storefront's own, so "Only 2 of Blue Tee available" comes
 * back as a 422 carrying exactly the sentence a shopper would read on the cart page.
 */

const addLineSchema = z.object({ variantId: z.string().trim().min(1).max(64), quantity: z.number().int().min(1).max(999) });

export const POST = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/cart/[id]/lines">) => {
    const { version, id } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const cartId = idParamSchema.parse(id);
    if (!(await getCart(store.id, cartId))) throw new ApiError("not_found", "Cart not found");
    const input = addLineSchema.parse(await readRawJson(request));
    await addToCart(store.id, cartId, input.variantId, input.quantity);
    const cart = await getCart(store.id, cartId);
    if (!cart) throw new ApiError("not_found", "Cart not found");
    return apiOk(storefrontCart(cart, await checkoutHandoffUrl(store.id, cart.id)), { headers: rateHeaders });
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
