import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { loadReport } from "@/server/modules/analytics/reports";
import { formatValue } from "@/lib/analytics/format";
import { rangeSearchParams, rangeTitle, resolveRange } from "@/lib/analytics/dates";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { RangePicker } from "../../_components/range-picker";
import { RankedBarChart, TimeSeriesChart } from "../../_components/charts";

export const metadata = { title: "Report" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default suspended(async function ReportPage({ params, searchParams }: PageProps<"/store/[handle]/analytics/reports/[report]">) {
  const { handle, report: slug } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { analytics: ["read"] });
  const { range, compare, problem } = resolveRange({ range: str(sp.range), since: str(sp.since), until: str(sp.until), compare: str(sp.compare) }, store.ianaTimezone);
  const result = await loadReport(store.id, slug, range);
  if (!result) notFound();
  const { definition, rows } = result;
  const currency = store.currencyCode;
  const query = rangeSearchParams(range, compare).toString();
  const chartRows = definition.chart.kind === "bar" ? rows.slice(0, definition.chart.limit) : rows;

  return (
    <AdminPage
      title={definition.title}
      subtitle={`${definition.description} · ${rangeTitle(range)}`}
      backHref={`/store/${handle}/analytics/reports?${query}`}
      actions={
        <Button asChild variant="outline">
          <a href={`/store/${handle}/analytics/reports/${definition.slug}/export?${query}`}>
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
        </Button>
      }
    >
      <div className="space-y-4">
        <Card>
          <RangePicker kind={range.kind} since={range.since} until={range.until} compare={compare} problem={problem} />
        </Card>

        {rows.length === 0 ? (
          <Card>
            <p className="text-[13px] text-[var(--p-text-subdued)]">Nothing to show for this range yet.</p>
          </Card>
        ) : (
          <>
            <Card title={definition.chart.kind === "line" ? "Over time" : "Top rows"}>
              {definition.chart.kind === "line" ? (
                <TimeSeriesChart data={chartRows} series={definition.chart.series} format={definition.chart.format} currency={currency} />
              ) : (
                <RankedBarChart
                  data={chartRows}
                  dataKey={definition.chart.series.key}
                  labelKey={definition.columns[0].key}
                  label={definition.chart.series.label}
                  format={definition.chart.format}
                  currency={currency}
                />
              )}
            </Card>

            <Card padded={false}>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]" aria-label={definition.title}>
                  <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                    <tr>
                      {definition.columns.map((c) => (
                        <th key={c.key} className={`px-4 py-2 font-medium ${c.format === "text" ? "" : "text-right"}`}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={`${row[definition.columns[0].key]}-${i}`} className="border-t border-[var(--p-border)]">
                        {definition.columns.map((c) => (
                          <td key={c.key} className={`px-4 py-2 ${c.format === "text" ? "" : "text-right tabular-nums"}`}>
                            {formatValue(row[c.key], c.format, currency)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}

        <p className="text-xs text-[var(--p-text-subdued)]">
          Orders are counted on the day they were placed and refunds on the day they were refunded; test orders are left out.{" "}
          <Link href={`/store/${handle}/analytics`} className="text-[var(--p-link)] hover:underline">
            Back to the dashboard
          </Link>
        </p>
      </div>
    </AdminPage>
  );
});
