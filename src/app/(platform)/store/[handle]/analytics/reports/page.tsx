import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { REPORTS } from "@/lib/analytics/reports";
import { rangeSearchParams, resolveRange } from "@/lib/analytics/dates";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Reports" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default suspended(async function ReportsPage({ params, searchParams }: PageProps<"/store/[handle]/analytics/reports">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { analytics: ["read"] });
  const { range, compare } = resolveRange({ range: str(sp.range), since: str(sp.since), until: str(sp.until), compare: str(sp.compare) }, store.ianaTimezone);
  const query = rangeSearchParams(range, compare).toString();
  const categories = [...new Set(REPORTS.map((r) => r.category))];

  return (
    <AdminPage title="Reports" subtitle="Every figure here uses the same definitions as the dashboard." backHref={`/store/${handle}/analytics`}>
      <div className="space-y-4">
        {categories.map((category) => (
          <Card key={category} title={category} padded={false}>
            <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
              {REPORTS.filter((r) => r.category === category).map((report) => (
                <li key={report.slug}>
                  <Link href={`/store/${handle}/analytics/reports/${report.slug}?${query}`} className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-[var(--p-surface-hover)]">
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium">{report.title}</span>
                      <span className="block text-xs text-[var(--p-text-subdued)]">{report.description}</span>
                    </span>
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </AdminPage>
  );
});
