import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { loadDashboard } from "@/server/modules/analytics/dashboard";
import { formatChange, formatValue } from "@/lib/analytics/format";
import { COMPARE_LABELS, rangeTitle, resolveRange } from "@/lib/analytics/dates";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { RangePicker } from "./_components/range-picker";
import { RankedBarChart, TimeSeriesChart } from "./_components/charts";

export const metadata = { title: "Analytics" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default suspended(async function AnalyticsPage({ params, searchParams }: PageProps<"/store/[handle]/analytics">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { analytics: ["read"] });
  const { range, compare, comparison, problem } = resolveRange({ range: str(sp.range), since: str(sp.since), until: str(sp.until), compare: str(sp.compare) }, store.ianaTimezone);
  const data = await loadDashboard(store.id, range, comparison);
  const currency = store.currencyCode;
  const money = (n: number) => formatValue(n, "money", currency);

  return (
    <AdminPage
      title="Analytics"
      subtitle={rangeTitle(range)}
      actions={
        <Link href={`/store/${handle}/analytics/reports`} className="text-[13px] text-[var(--p-link)] hover:underline">
          View reports
        </Link>
      }
    >
      <div className="space-y-4">
        <Card>
          <RangePicker kind={range.kind} since={range.since} until={range.until} compare={compare} problem={problem} />
        </Card>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.metrics.map((m) => (
            <Card key={m.key}>
              <p className="text-[13px] text-[var(--p-text-subdued)]">{m.label}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatValue(m.value, m.format, currency)}</p>
              {comparison && (
                <p className="mt-1 text-xs text-[var(--p-text-subdued)]">
                  <span className={m.change === null ? "" : m.change > 0 ? "text-[var(--p-success-text,var(--p-text))]" : m.change < 0 ? "text-[var(--p-critical)]" : ""}>{formatChange(m.change)}</span>{" "}
                  vs {formatValue(m.previous ?? 0, m.format, currency)} ({COMPARE_LABELS[compare].toLowerCase()})
                </p>
              )}
            </Card>
          ))}
        </div>

        <Card title="Total sales over time">
          <TimeSeriesChart data={data.series} series={[{ key: "totalSales", label: "Total sales" }]} format="money" currency={currency} />
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Sessions over time">
            <TimeSeriesChart data={data.series} series={[{ key: "sessions", label: "Sessions" }]} format="count" currency={currency} />
          </Card>
          <Card title="Conversion funnel">
            {data.funnel[0].sessions === 0 ? (
              <p className="text-[13px] text-[var(--p-text-subdued)]">No sessions in this range yet. Visits to your online store are counted here.</p>
            ) : (
              <ul className="space-y-3">
                {data.funnel.map((step) => (
                  <li key={step.key}>
                    <div className="flex items-baseline justify-between text-[13px]">
                      <span>{step.label}</span>
                      <span className="tabular-nums">
                        {formatValue(step.sessions, "count", currency)} <span className="text-[var(--p-text-subdued)]">({formatValue(step.rate, "percent", currency)})</span>
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-[var(--p-surface-secondary)]">
                      <div className="h-2 rounded-full bg-[var(--p-primary)]" style={{ width: `${Math.max(step.rate, step.sessions > 0 ? 2 : 0)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Top products by net sales">
            {data.topProducts.length === 0 ? (
              <p className="text-[13px] text-[var(--p-text-subdued)]">No sales in this range.</p>
            ) : (
              <>
                <RankedBarChart
                  data={data.topProducts.slice(0, 10).map((p) => ({ product: p.title, netSales: p.netSales }))}
                  dataKey="netSales"
                  labelKey="product"
                  label="Net sales"
                  format="money"
                  currency={currency}
                />
                <ul className="mt-3 space-y-1.5 text-[13px]">
                  {data.topProducts.slice(0, 5).map((p) => (
                    <li key={p.productId ?? p.title} className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate">
                        {p.productId ? (
                          <Link href={`/store/${handle}/products/${p.productId}`} className="hover:underline">
                            {p.title}
                          </Link>
                        ) : (
                          p.title
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {p.quantity - p.refundedQuantity} sold · {money(p.netSales)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <Card title="Where sessions come from">
            {data.referrers.length === 0 ? (
              <p className="text-[13px] text-[var(--p-text-subdued)]">No sessions in this range yet.</p>
            ) : (
              <dl className="space-y-1.5 text-[13px]">
                {data.referrers.slice(0, 6).map((r) => (
                  <div key={r.label} className="flex items-baseline justify-between gap-3">
                    <dt className="min-w-0 truncate">{r.label}</dt>
                    <dd className="shrink-0 tabular-nums">
                      {formatValue(r.sessions, "count", currency)} · {formatValue(r.conversionRate, "percent", currency)} converted
                    </dd>
                  </div>
                ))}
                {data.devices.length > 0 && (
                  <div className="border-t border-[var(--p-border)] pt-2">
                    {data.devices.map((d) => (
                      <div key={d.label} className="flex items-baseline justify-between gap-3">
                        <dt className="text-[var(--p-text-subdued)]">{d.label}</dt>
                        <dd className="tabular-nums">
                          {formatValue(d.sessions, "count", currency)} · {formatValue(d.share, "percent", currency)}
                        </dd>
                      </div>
                    ))}
                  </div>
                )}
              </dl>
            )}
          </Card>
        </div>
      </div>
    </AdminPage>
  );
});
