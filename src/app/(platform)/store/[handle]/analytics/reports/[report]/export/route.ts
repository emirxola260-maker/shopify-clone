import { AuthError, requireStore } from "@/server/session";
import { loadReport } from "@/server/modules/analytics/reports";
import { csvLine } from "@/lib/customers/csv";
import { csvValue } from "@/lib/analytics/format";
import { rangeTitle, resolveRange } from "@/lib/analytics/dates";

/**
 * GET /store/{handle}/analytics/reports/{report}/export?range=… — the report's rows as a CSV
 * download, the same rows the page shows. Needs analytics:read.
 */
export async function GET(request: Request, { params }: RouteContext<"/store/[handle]/analytics/reports/[report]/export">) {
  const { handle, report: slug } = await params;
  let store;
  try {
    ({ store } = await requireStore(handle, { analytics: ["read"] }));
  } catch (e) {
    if (e instanceof AuthError) {
      const status = e.code === "UNAUTHENTICATED" ? 401 : e.code === "NOT_FOUND" ? 404 : 403;
      return new Response(e.code === "UNAUTHENTICATED" ? "Log in to export reports" : e.message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    throw e;
  }

  const url = new URL(request.url);
  const get = (key: string) => url.searchParams.get(key) ?? undefined;
  const { range } = resolveRange({ range: get("range"), since: get("since"), until: get("until"), compare: get("compare") }, store.ianaTimezone);
  const result = await loadReport(store.id, slug.slice(0, 64), range);
  if (!result) return new Response("Report not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });

  const { definition, rows } = result;
  const currency = store.currencyCode;
  const lines = [
    csvLine(definition.columns.map((c) => c.label)),
    ...rows.map((row) => csvLine(definition.columns.map((c) => csvValue(row[c.key], c.format, currency)))),
  ];
  // a BOM so spreadsheets read the accents right
  const body = `﻿${lines.join("")}`;
  const filename = `${definition.slug}-${range.since}-to-${range.until}.csv`;
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Report-Range": rangeTitle(range),
    },
  });
}
