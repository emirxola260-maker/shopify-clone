import { requireStore, requireStoreOrRedirect } from "@/server/session";
import { listMarkets } from "@/server/modules/markets";
import { bpsToPercent } from "@/lib/schemas/market";
import { suspended } from "@/components/suspended";
import { MarketsManager, type MarketCard } from "./markets-manager";

export const metadata = { title: "Markets" };

export default suspended(async function MarketsSettingsPage({ params }: PageProps<"/store/[handle]/settings/markets">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [markets, canWrite] = await Promise.all([
    listMarkets(store.id),
    requireStore(handle, { settings: ["write"] }).then(
      () => true,
      () => false,
    ),
  ]);
  const cards: MarketCard[] = markets.map((m) => ({
    id: m.id,
    name: m.name,
    handle: m.handle,
    status: m.status,
    isPrimary: m.isPrimary,
    priceAdjustmentPercent: bpsToPercent(m.priceAdjustmentBps),
    displayCurrencyCode: m.currencyCode,
    displayRate: m.displayRate,
    countries: m.countries,
  }));
  return <MarketsManager handle={handle} markets={cards} storeCurrency={store.currencyCode} canWrite={canWrite} />;
});
