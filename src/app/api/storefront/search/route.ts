import { db } from "@/server/db";
import { predictiveSearch } from "@/server/storefront/queries";
import { storefrontMarket } from "@/server/storefront/market";
import { marketPrice } from "@/lib/commerce/markets";

/**
 * Predictive search for the storefront header (public, read-only).
 *
 * It answers the header dropdown, whose prices go through the same `money()` as every other price
 * on the page — so they have to be market money too, or a $50 item would read €54.25 here and
 * €59.68 on the product page. /api sits outside src/proxy.ts's matcher, so this route has no
 * StorefrontContext and resolves the market itself from the store id it is given.
 *
 * The endpoint is public and takes a keystroke at a time, so it keeps the render path's cached,
 * tagged read of the market rows: a visitor's typing costs one uncached query, the store lookup.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const storeId = url.searchParams.get("store") ?? "";
  const q = (url.searchParams.get("q") ?? "").slice(0, 100);
  const empty = { products: [], collections: [] };
  if (!/^[0-9a-f-]{36}$/i.test(storeId) && !/^[A-Za-z0-9_-]{8,64}$/.test(storeId)) return Response.json(empty);
  const store = await db.store.findUnique({ where: { id: storeId }, select: { id: true, currencyCode: true, countryCode: true } });
  if (!store) return Response.json(empty);
  const [result, market] = await Promise.all([predictiveSearch(storeId, q), storefrontMarket(store.id, store.currencyCode, store.countryCode)]);
  return Response.json({
    products: result.products.map((p) => ({ id: p.id, title: p.title, handle: p.handle, price: marketPrice(p.price, market.priceAdjustmentBps), image: p.image })),
    collections: result.collections,
  });
}
