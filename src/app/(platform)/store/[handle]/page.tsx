import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { storefrontUrl } from "@/lib/hosts";
import { db } from "@/server/db";
import { getNavAccess } from "@/server/modules/staff";
import { loadTodayCard } from "@/server/modules/analytics/dashboard";
import { presetRange } from "@/lib/analytics/dates";
import { formatChange, formatValue } from "@/lib/analytics/format";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Home" };

export default suspended(async function StoreHomePage({ params }: PageProps<"/store/[handle]">) {
  const { handle } = await params;
  const { store, session } = await requireStoreOrRedirect(handle);
  const firstName = session.user.name.split(" ")[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const access = await getNavAccess(handle).catch(() => null);
  const [products, providers, rates, domains, today] = await Promise.all([
    db.product.count({ where: { storeId: store.id } }),
    db.paymentProvider.count({ where: { storeId: store.id, enabled: true } }),
    db.deliveryMethodDefinition.count({ where: { storeId: store.id, active: true } }),
    db.domain.count({ where: { storeId: store.id } }),
    access?.analytics === false ? null : loadTodayCard(store.id, presetRange("today", store.ianaTimezone), presetRange("yesterday", store.ianaTimezone)),
  ]);
  const currency = store.currencyCode;
  // only the steps this member can actually open
  const setup = [
    { label: "Add your first product", href: `/store/${handle}/products/new`, done: products > 0, allowed: access?.products !== false },
    { label: "Customize your online store", href: `/store/${handle}/online-store/themes`, done: false, allowed: access?.content !== false },
    { label: "Set up shipping rates", href: `/store/${handle}/settings/shipping`, done: rates > 0, allowed: access?.settings !== false },
    { label: "Set up a payment method", href: `/store/${handle}/settings/payments`, done: providers > 0, allowed: access?.settings !== false },
    { label: "Add a custom domain", href: `/store/${handle}/settings/domains`, done: domains > 0, allowed: access?.settings !== false },
  ].filter((step) => step.allowed);

  return (
    <AdminPage
      title={`${greeting}, ${firstName}`}
      subtitle={`Here's what's happening with ${store.name} today.`}
      actions={
        <Button asChild variant="outline" size="sm">
          <a href={storefrontUrl(handle)} target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" /> View your store
          </a>
        </Button>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Setup guide" className="lg:col-span-2">
          <p className="mb-3 text-sm text-[var(--p-text-subdued)]">Use this guide to get your store up and running.</p>
          <ol className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {setup.map((step, i) => (
              <li key={step.href} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <span className="grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-[var(--p-border-strong)] text-[10px] text-[var(--p-text-subdued)]">{i + 1}</span>
                <Link href={step.href} className="flex-1 hover:underline">{step.label}</Link>
              </li>
            ))}
          </ol>
        </Card>
        <div className="space-y-4">
          <Card title="Today">
            {today ? (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-[var(--p-text-subdued)]">Total sales</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatValue(today.totalSales.value, "money", currency)}</dd>
                  <dd className="text-xs text-[var(--p-text-subdued)]">{formatChange(today.totalSales.change)} vs yesterday</dd>
                </div>
                <div>
                  <dt className="text-[var(--p-text-subdued)]">Orders</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatValue(today.orders.value, "count", currency)}</dd>
                  <dd className="text-xs text-[var(--p-text-subdued)]">{formatChange(today.orders.change)} vs yesterday</dd>
                </div>
                <div>
                  <dt className="text-[var(--p-text-subdued)]">Sessions</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatValue(today.sessions.value, "count", currency)}</dd>
                  <dd className="text-xs text-[var(--p-text-subdued)]">{formatChange(today.sessions.change)} vs yesterday</dd>
                </div>
                <div>
                  <dt className="text-[var(--p-text-subdued)]">Conversion</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatValue(today.conversionRate.value, "percent", currency)}</dd>
                  <dd className="text-xs text-[var(--p-text-subdued)]">{formatChange(today.conversionRate.change)} vs yesterday</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-[var(--p-text-subdued)]">You don&apos;t have access to this store&apos;s analytics.</p>
            )}
            {today && (
              <Link href={`/store/${handle}/analytics`} className="mt-3 inline-block text-[13px] text-[var(--p-link)] hover:underline">
                View analytics
              </Link>
            )}
          </Card>
          <Card title="Store">
            <p className="text-sm">
              <span className="text-[var(--p-text-subdued)]">Address:</span> {storefrontUrl(handle).replace(/^https?:\/\//, "")}
            </p>
            <p className="text-sm">
              <span className="text-[var(--p-text-subdued)]">Currency:</span> {store.currencyCode}
            </p>
          </Card>
        </div>
      </div>
    </AdminPage>
  );
});
