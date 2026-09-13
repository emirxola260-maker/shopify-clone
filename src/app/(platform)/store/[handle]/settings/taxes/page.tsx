import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { getTaxSettings, ppmToPercent } from "@/server/modules/taxes";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { TaxOptionsForm } from "./tax-options-form";
import { TaxRatesCard } from "./tax-rates-card";
import { TaxOverridesCard } from "./tax-overrides-card";

export const metadata = { title: "Taxes and duties" };

export default suspended(async function TaxesSettingsPage({ params }: PageProps<"/store/[handle]/settings/taxes">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const tax = await getTaxSettings(store.id);
  const defaultCountry = tax.countryCode ?? "US";

  // country names resolved once on the server so SSR and hydration agree
  const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
  const countryName = (code: string) => {
    try {
      return regionNames.of(code) ?? code;
    } catch {
      return code;
    }
  };

  const rates = tax.rates.map((r) => ({ id: r.id, countryCode: r.countryCode, countryName: countryName(r.countryCode), provinceCode: r.provinceCode, title: r.title, percent: ppmToPercent(r.ratePpm) }));
  const overrides = tax.overrides
    .map((o) => ({
      id: o.id,
      isShipping: o.isShipping,
      collectionId: o.collectionId,
      collectionTitle: o.collection?.title ?? null,
      countryCode: o.countryCode,
      countryName: countryName(o.countryCode),
      provinceCode: o.provinceCode,
      percent: ppmToPercent(o.ratePpm),
    }))
    .sort((a, b) => a.countryCode.localeCompare(b.countryCode) || (a.provinceCode ?? "").localeCompare(b.provinceCode ?? "") || Number(a.isShipping) - Number(b.isShipping) || (a.collectionTitle ?? "").localeCompare(b.collectionTitle ?? ""));

  return (
    <AdminPage title="Taxes and duties" subtitle="How your store charges sales tax, VAT and GST at checkout.">
      <div className="space-y-4">
        <TaxOptionsForm key={`${tax.taxesIncluded}:${tax.taxShipping}`} handle={handle} currency={store.currencyCode} initial={{ taxesIncluded: tax.taxesIncluded, taxShipping: tax.taxShipping }} />
        <TaxRatesCard handle={handle} defaultCountry={defaultCountry} rates={rates} />
        <TaxOverridesCard handle={handle} defaultCountry={defaultCountry} overrides={overrides} collections={tax.collections} />
        <Card title="Tax exemptions">
          <ul className="divide-y divide-[var(--p-border)]">
            <li className="flex flex-wrap items-start justify-between gap-3 pb-3">
              <div className="min-w-0 max-w-xl space-y-0.5">
                <p className="text-[13px] font-medium">Products</p>
                <p className="text-xs text-[var(--p-text-subdued)]">
                  Products are taxed by default. To exempt one, clear <span className="font-medium text-[var(--p-text)]">Charge tax</span> on the product, or on each variant, on its product page.
                </p>
              </div>
              <Button asChild variant="outline" size="sm">
                <Link href={`/store/${handle}/products`}>View products</Link>
              </Button>
            </li>
            <li className="flex flex-wrap items-start justify-between gap-3 pt-3">
              <div className="min-w-0 max-w-xl space-y-0.5">
                <p className="text-[13px] font-medium">Customers</p>
                <p className="text-xs text-[var(--p-text-subdued)]">Tax-exempt customers are set on the customer&apos;s page. They pay listed prices with no tax at checkout, wherever they ship.</p>
              </div>
              <Button asChild variant="outline" size="sm">
                <Link href={`/store/${handle}/customers`}>View customers</Link>
              </Button>
            </li>
          </ul>
        </Card>
      </div>
    </AdminPage>
  );
});
