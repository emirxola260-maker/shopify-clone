import * as z from "zod";
import { getCart, updateCartLine } from "@/server/modules/cart";
import { idParamSchema } from "@/lib/schemas/api-tokens";
import { authenticateStorefront } from "@/server/api/auth";
import { checkoutHandoffUrl } from "@/server/api/checkout-link";
import { ApiError, apiOk, assertApiVersion, corsPreflight, readRawJson, withApiRoute } from "@/server/api/http";
import { storefrontCart } from "@/server/api/serialize";

/** Change or remove one line. A quantity of 0 removes it, exactly as the cart page's stepper does. */

type Ctx = RouteContext<"/api/storefront/[version]/cart/[id]/lines/[lineId]">;

const quantitySchema = z.object({ quantity: z.number().int().min(0).max(999) });

async function answer(storeId: string, cartId: string, rateHeaders: Record<string, string>) {
  const cart = await getCart(storeId, cartId);
  if (!cart) throw new ApiError("not_found", "Cart not found");
  return apiOk(storefrontCart(cart, await checkoutHandoffUrl(storeId, cart.id)), { headers: rateHeaders });
}

export const PATCH = withApiRoute(
  async (request: Request, ctx: Ctx) => {
    const { version, id, lineId } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const cartId = idParamSchema.parse(id);
    if (!(await getCart(store.id, cartId))) throw new ApiError("not_found", "Cart not found");
    const { quantity } = quantitySchema.parse(await readRawJson(request));
    await updateCartLine(store.id, cartId, idParamSchema.parse(lineId), quantity);
    return answer(store.id, cartId, rateHeaders);
  },
  { cors: true },
);

export const DELETE = withApiRoute(
  async (request: Request, ctx: Ctx) => {
    const { version, id, lineId } = await ctx.params;
    assertApiVersion(version);
    const { store, rateHeaders } = await authenticateStorefront(request);
    const cartId = idParamSchema.parse(id);
    if (!(await getCart(store.id, cartId))) throw new ApiError("not_found", "Cart not found");
    await updateCartLine(store.id, cartId, idParamSchema.parse(lineId), 0);
    return answer(store.id, cartId, rateHeaders);
  },
  { cors: true },
);

export const OPTIONS = corsPreflight;
