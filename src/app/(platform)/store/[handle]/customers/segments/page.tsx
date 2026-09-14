import Link from "next/link";
import { PieChart } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { listSegmentsWithCounts } from "@/server/modules/customers";
import { shortDateLabel } from "@/lib/customers/format";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { customerPermissions } from "../_lib/access";
import { monoStyle } from "../_lib/mono";
import { SegmentsList, type SegmentRow } from "./segments-list";

export const metadata = { title: "Segments" };

export default suspended(async function SegmentsPage({ params }: PageProps<"/store/[handle]/customers/segments">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { customers: ["read"] });
  const [segments, storeTotal, { canWrite }] = await Promise.all([listSegmentsWithCounts(store), db.customer.count({ where: { storeId: store.id } }), customerPermissions(handle)]);

  const create = canWrite ? (
    <Button asChild>
      <Link href={`/store/${handle}/customers`}>Create segment</Link>
    </Button>
  ) : undefined;

  if (segments.length === 0) {
    return (
      <AdminPage title="Segments" backHref={`/store/${handle}/customers`}>
        <Card padded={false}>
          <EmptyState
            heading="Group customers into segments"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <PieChart className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={create}
          >
            Write a query on the customers page, like <code style={monoStyle}>amount_spent &gt;= 100</code>, then save it as a segment. Segments update as customers change.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const rows: SegmentRow[] = segments.map((s) => ({
    id: s.id,
    name: s.name,
    query: s.query,
    count: s.count,
    share: s.count != null && storeTotal > 0 ? Math.round((s.count / storeTotal) * 1000) / 10 : null,
    error: s.error,
    updatedLabel: shortDateLabel(s.updatedAt, store.ianaTimezone),
  }));

  return (
    <AdminPage title="Segments" backHref={`/store/${handle}/customers`} actions={create}>
      <SegmentsList handle={handle} rows={rows} canWrite={canWrite} />
    </AdminPage>
  );
});
