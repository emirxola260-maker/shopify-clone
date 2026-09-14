import Link from "next/link";
import { Download, Users } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { customerTagSuggestions, listCustomers, listSegments } from "@/server/modules/customers";
import { parseCustomerSort } from "@/lib/customers/list";
import { customerDisplayName, locationLabel } from "@/lib/customers/format";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { customerPermissions } from "./_lib/access";
import { CustomersIndex, type CustomerRow } from "./customers-index";

export const metadata = { title: "Customers" };

export default suspended(async function CustomersPage({ params, searchParams }: PageProps<"/store/[handle]/customers">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { customers: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const q = str("q")?.trim().slice(0, 200) ?? "";
  const sort = parseCustomerSort(str("sort"));
  const page = Math.max(1, Math.floor(Number(str("page") ?? 1)) || 1);
  const segments = await listSegments(store.id);
  const requestedSegment = str("segment") ?? null;
  const active = requestedSegment ? (segments.find((s) => s.id === requestedSegment) ?? null) : null;
  // ?query= carries a query that isn't saved (a new filter, or unsaved edits to the active segment)
  const queryParam = str("query") ?? null;
  const query = queryParam ?? active?.query ?? "";

  const [storeTotal, result, { canWrite }, tagSuggestions] = await Promise.all([
    db.customer.count({ where: { storeId: store.id } }),
    listCustomers(store, { q, query, page, sort }),
    customerPermissions(handle),
    customerTagSuggestions(store.id),
  ]);

  const addCustomer = canWrite ? (
    <Button asChild>
      <Link href={`/store/${handle}/customers/new`}>Add customer</Link>
    </Button>
  ) : undefined;

  if (storeTotal === 0) {
    return (
      <AdminPage title="Customers">
        <Card padded={false}>
          <EmptyState
            heading="Everything customers-related in one place"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Users className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={addCustomer}
          >
            Keep contact details, order history and marketing preferences together, and group customers into segments. Customers show up here when they place an order or when you add them.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const exportParams = new URLSearchParams();
  if (q) exportParams.set("q", q);
  if (query.trim()) exportParams.set("query", query);
  const exportHref = `/store/${handle}/customers/export${exportParams.size ? `?${exportParams}` : ""}`;

  const rows: CustomerRow[] = result.rows.map((c) => ({
    id: c.id,
    name: customerDisplayName(c),
    email: c.email,
    marketing: c.emailMarketingState,
    location: locationLabel(c.defaultAddress),
    orders: c.numberOfOrders,
    amountSpent: c.amountSpent,
  }));

  return (
    <AdminPage
      title="Customers"
      actions={
        <>
          <Button asChild variant="outline">
            <a href={exportHref} download>
              <Download aria-hidden /> Export
            </a>
          </Button>
          {addCustomer}
        </>
      }
    >
      <CustomersIndex
        handle={handle}
        canWrite={canWrite}
        currency={store.currencyCode}
        rows={rows}
        total={result.total}
        storeTotal={storeTotal}
        page={result.page}
        pageSize={result.pageSize}
        q={q}
        sort={sort}
        query={query}
        queryParam={queryParam}
        queryError={result.error}
        segments={segments.map((s) => ({ id: s.id, name: s.name, query: s.query }))}
        activeSegmentId={active?.id ?? null}
        tagSuggestions={tagSuggestions}
      />
    </AdminPage>
  );
});
