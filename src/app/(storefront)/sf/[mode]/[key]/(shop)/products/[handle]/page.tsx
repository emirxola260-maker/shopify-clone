import type { Metadata } from "next";
import { redirectOrNotFound } from "@/server/storefront/redirects";
import { resolveStorefront } from "@/server/storefront/context";
import { getProductByHandle } from "@/server/storefront/queries";
import { stripHtml } from "@/server/sanitize";
import { RenderTemplate } from "@/storefront/render";
import { suspended } from "@/components/suspended";
import { formatMoney } from "@/lib/money";
import { marketPrice } from "@/lib/commerce/markets";

export async function generateMetadata({ params }: PageProps<"/sf/[mode]/[key]/products/[handle]">): Promise<Metadata> {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const product = await getProductByHandle(sf.store.id, handle);
  if (!product) return {};
  const description = product.seoDescription ?? stripHtml(product.descriptionHtml).slice(0, 160);
  return {
    title: product.seoTitle ?? product.title,
    description,
    openGraph: { title: product.title, description, images: product.media[0] ? [product.media[0].url] : [] },
  };
}

export default suspended(async function ProductPage({ params }: PageProps<"/sf/[mode]/[key]/products/[handle]">) {
  const { handle } = await params;
  const sf = await resolveStorefront(params);
  const product = await getProductByHandle(sf.store.id, handle);
  if (!product) return redirectOrNotFound(sf.store.id, sf.base, `/products/${handle}`);
  const cheapest = [...product.variants].sort((a, b) => a.price - b.price)[0];
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    image: product.media.map((m) => m.url),
    description: stripHtml(product.descriptionHtml).slice(0, 500),
    brand: product.vendor ? { "@type": "Brand", name: product.vendor } : undefined,
    // structured data stays in the store's own currency — the only one anything can be charged in —
    // with this market's adjustment applied, so it names the price the page promises
    offers: product.variants.map((v) => ({
      "@type": "Offer",
      sku: v.sku ?? undefined,
      price: formatMoney(marketPrice(v.price, sf.market.priceAdjustmentBps), sf.store.currencyCode).replace(/[^0-9.]/g, ""),
      priceCurrency: sf.store.currencyCode,
      availability: v.available ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    })),
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <RenderTemplate kind="PRODUCT" sf={sf} page={{ product }} />
      {!cheapest && null}
    </>
  );
}, null);
