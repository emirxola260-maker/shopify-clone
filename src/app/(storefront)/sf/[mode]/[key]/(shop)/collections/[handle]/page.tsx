import type { Metadata } from "next";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { resolveStorefront } from "@/server/storefront/context";
import { defaultSortFor, getCollectionByHandle, SORT_OPTIONS, type ProductFilters, type SortKey } from "@/server/storefront/queries";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";
import { parseMoney } from "@/lib/money";
import { isPresenting, toBaseAmount } from "@/lib/commerce/markets";

export async function generateMetadata({ params }: PageProps<"/sf/[mode]/[key]/collections/[handle]">): Promise<Metadata> {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const c = await getCollectionByHandle(sf.store.id, handle);
  return c ? { title: c.seoTitle ?? c.title, description: c.seoDescription ?? undefined } : {};
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);

export default suspended(async function CollectionPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/collections/[handle]">) {
  const { handle } = await params;
  const sp = await searchParams;
  const sf = await resolveStorefront(params);
  const collection = await getCollectionByHandle(sf.store.id, handle);
  if (!collection) return redirectOrNotFound(sf.store.id, sf.base, `/collections/${handle}`);

  const requested = one(sp.sort);
  const sort = (SORT_OPTIONS.some((o) => o.value === requested) ? requested : defaultSortFor(collection.sortOrder)) as SortKey;
  const page = Math.max(1, Math.min(1000, Number(one(sp.page)) || 1));
  const available = one(sp.available);
  const min = one(sp.min);
  const max = one(sp.max);
  // the shopper types bounds in whatever the toolbar printed; the cached query only knows catalogue
  // prices, so they go back through the market's rate and adjustment before they reach it
  const bound = (text: string | undefined) => {
    if (!text) return undefined;
    const typed = parseMoney(text, isPresenting(sf.market) ? sf.market.displayCurrency! : sf.store.currencyCode);
    return typed == null ? undefined : toBaseAmount(typed, sf.market);
  };
  const filters: ProductFilters = {
    available: available === "1" || available === "0" ? available : undefined,
    priceMin: bound(min),
    priceMax: bound(max),
    types: many(sp.type).slice(0, 20),
    vendors: many(sp.vendor).slice(0, 20),
  };
  return <RenderTemplate kind="COLLECTION" sf={sf} page={{ collection, listing: { sort, page, filters } }} />;
}, null);
