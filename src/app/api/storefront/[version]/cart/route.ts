import * as z from "zod";
import { addToCart, getCart, updateCartNote } from "@/server/modules/cart";
import { authenticateStorefront } from "@/server/api/auth";
import { assertLinesSellable } from "@/server/api/cart-lines";
import { checkoutHandoffUrl } from "@/server/api/checkout-link";
import { ApiError, apiOk, assertApiVersion, corsPreflight, readRawJson, withApiRoute } from "@/server/api/http";
import { storefrontCart } from "@/server/api/serialize";

/**
 * Create a cart. Every line is checked for sellability *before* anything is written, so a basket
 * the store can't fill is a 422 and no cart exists afterwards — a client that retries never
 * double-adds a line it was never told about.
 */

const createCartSchema = z.object({
  lines: z.array(z.object({ variantId: z.string().trim().min(1).max(64), quantity: z.number().int().min(1).max(999) })).min(1, "Add at least one line").max(100),
  note: z.string().max(5000).optional(),
});

export const POST = withApiRoute(
  async (request: Request, ctx: RouteContext<"/api/storefront/[version]/cart">) => {
    assertApiVersion((await ctx.params).version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const input = createCartSchema.parse(await readRawJson(request));

    await assertLinesSellable(store.id, input.lines);

    let cartId: string | null = null;
    for (const line of input.lines) cartId = await addToCart(store.id, cartId, line.variantId, line.quantity);
    if (input.note !== undefined && cartId) await updateCartNote(store.id, cartId, input.note);

    const cart = await getCart(store.id, cartId);
    if (!cart) throw new ApiError("server_error", "The cart could not be created");
    return apiOk(storefrontCart(cart, await checkoutHandoffUrl(store.id, cart.id)), { status: 201, headers: rateHeaders });
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
