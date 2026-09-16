import { db } from "@/server/db";
import { Card } from "@/components/admin/page";
import { bpsToPercent } from "@/lib/schemas/market";

type OrderMarket = {
  currencyCode: string;
  marketId: string | null;
  marketPriceAdjustmentBps: number;
  presentmentCurrencyCode: string | null;
  presentmentExchangeRate: { toString(): string } | null;
};

/**
 * What the buyer was shown. Nothing on this page is converted — every amount is in the order's own
 * currency, which is the one it was charged in — so this card says the two things that currency
 * alone can't: how far the market moved the prices, and what the storefront printed for them.
 *
 * The adjustment and the presentment pair live on the order itself, so it still explains its own
 * prices after the market is edited or deleted; only the market's *name* is looked up.
 */
export async function MarketNote({ storeId, order }: { storeId: string; order: OrderMarket }) {
  const shown = order.presentmentCurrencyCode && order.presentmentCurrencyCode !== order.currencyCode ? order.presentmentCurrencyCode : null;
  if (!order.marketId && !order.marketPriceAdjustmentBps && !shown) return null;
  const market = order.marketId ? await db.market.findFirst({ where: { id: order.marketId, storeId }, select: { name: true } }) : null;
  const percent = bpsToPercent(order.marketPriceAdjustmentBps);
  const rate = order.presentmentExchangeRate?.toString() ?? null;
  return (
    <Card title="Market">
      <dl className="space-y-2 text-[13px]">
        <div>
          <dt className="text-[var(--p-text-subdued)]">Priced in</dt>
          <dd>{market?.name ?? "A market that has since been removed"}</dd>
        </div>
        <div>
          <dt className="text-[var(--p-text-subdued)]">Price adjustment</dt>
          <dd>{percent === 0 ? `Base prices, in ${order.currencyCode}` : `${percent > 0 ? "+" : ""}${percent}% on every item, in ${order.currencyCode}`}</dd>
        </div>
        {shown && rate && (
          <div>
            <dt className="text-[var(--p-text-subdued)]">Shown to the buyer</dt>
            <dd>
              {shown} at 1 {order.currencyCode} = {rate} {shown}. Every amount on this page is {order.currencyCode}, which is what was charged.
            </dd>
          </div>
        )}
      </dl>
    </Card>
  );
}
