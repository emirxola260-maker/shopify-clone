import "server-only";
import { cache } from "react";
import { marketPricing, pickMarket, type MarketPricing } from "@/lib/commerce/markets";
import { countryFor, marketRouting } from "@/server/modules/markets";

/**
 * The market a storefront request is priced and printed in, resolved once per request.
 *
 * Shaped like isLocked() in src/server/storefront/lock.ts, and for the same reason: the cached read
 * comes first and answers on its own for a store whose only market is the primary one. Only a store
 * that actually routes countries somewhere else reaches for cookies() and the edge header — so
 * markets cost the rest of the platform no dynamism at all.
 */
export const storefrontMarket = cache(async (storeId: string, currencyCode: string, countryCode: string | null): Promise<MarketPricing> => {
  const markets = await marketRouting(storeId);
  const country = await countryFor({ id: storeId, currencyCode, countryCode }, markets);
  return marketPricing(pickMarket(markets, country), currencyCode);
});
