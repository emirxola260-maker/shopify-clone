import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { customersForExport, resolveCustomerFilter } from "@/server/modules/customers";
import { CUSTOMER_CSV_HEADERS, csvLine, customerCsvValues } from "@/lib/customers/csv";

/**
 * GET /store/{handle}/customers/export?q=…&query=…[&segment=…] — the customers matching the
 * current search and segment query as a CSV download, streamed in batches. Needs customers:read.
 * `segment` (a saved segment id) is used when no `query` is given.
 */
export async function GET(request: Request, { params }: RouteContext<"/store/[handle]/customers/export">) {
  const { handle } = await params;
  let store;
  try {
    ({ store } = await requireStore(handle, { customers: ["read"] }));
  } catch (e) {
    if (e instanceof AuthError) {
      const status = e.code === "UNAUTHENTICATED" ? 401 : e.code === "NOT_FOUND" ? 404 : 403;
      return new Response(e.code === "UNAUTHENTICATED" ? "Log in to export customers" : e.message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    throw e;
  }

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").slice(0, 200);
  let query = url.searchParams.get("query");
  const segmentId = url.searchParams.get("segment");
  if (query === null && segmentId) {
    const segment = await db.customerSegment.findFirst({ where: { id: segmentId.slice(0, 64), storeId: store.id }, select: { query: true } });
    if (!segment) return new Response("Segment not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    query = segment.query;
  }
  const filter = await resolveCustomerFilter(store, { q, query });
  if (!filter.ok) {
    return new Response(`The segment query has an error: ${filter.error.message}`, { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  const currency = store.currencyCode;
  const encoder = new TextEncoder();
  const batches = customersForExport(filter.where);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // the byte order mark makes spreadsheet apps read the file as UTF-8
      controller.enqueue(encoder.encode(`\uFEFF${csvLine([...CUSTOMER_CSV_HEADERS])}`));
    },
    async pull(controller) {
      try {
        const { value, done } = await batches.next();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(value.map((c) => csvLine(customerCsvValues(c, currency))).join("")));
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() {
      await batches.return(undefined);
    },
  });

  const day = new Date().toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="customers_export_${day}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
