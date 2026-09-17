import Link from "next/link";
import { Truck } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listLocations } from "@/server/modules/inventory";
import { listTransfers } from "@/server/modules/inventory/transfers";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { transferSentUnits } from "@/lib/commerce/transfers";
import { calendarDateLabel, shortDateLabel } from "@/lib/dates";
import { transferPermissions } from "./_lib/access";
import { TransfersTable } from "./transfers-table";

export const metadata = { title: "Transfers" };

const TABS = ["draft", "pending", "in_transit", "partially_received", "completed", "cancelled"] as const;

export default suspended(async function TransfersPage({ params, searchParams }: PageProps<"/store/[handle]/products/transfers">) {
  const { handle } = await params;
  const sp = await searchParams;
  // a warehouse worker who can only read products should still be able to look up what is coming
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const { canWrite } = await transferPermissions(handle);
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = TABS.find((t) => t === str("status")) ?? "all";
  const q = str("q")?.trim() ?? "";
  const [result, locations] = await Promise.all([
    listTransfers(store.id, { status: tab, q, page: Number(str("page") ?? 1) || 1 }),
    listLocations(store.id, { activeOnly: true }),
  ]);
  const addTransfer = canWrite ? (
    <Button asChild>
      <Link href={`/store/${handle}/products/transfers/new`}>Add transfer</Link>
    </Button>
  ) : null;

  if (result.counts.all === 0 && !q) {
    // most new stores have exactly one location, and a transfer needs two: say so instead of
    // offering a form that would refuse the moment it is opened
    const singleLocation = locations.length < 2;
    return (
      <AdminPage title="Transfers">
        <Card padded={false}>
          <EmptyState
            heading={singleLocation ? "Transfers need a second location" : "Move stock between your locations"}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Truck className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              singleLocation ? (
                <Button asChild variant="outline">
                  <Link href={`/store/${handle}/settings/locations`}>Go to locations</Link>
                </Button>
              ) : (
                addTransfer
              )
            }
          >
            {singleLocation
              ? "A transfer moves stock from one of your locations to another. Add a second location first."
              : "Send stock from one location to another and record what arrives. Units in transit are never sellable."}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  return (
    <AdminPage title="Transfers" actions={addTransfer}>
      <TransfersTable
        handle={handle}
        rows={result.rows.map(({ createdAt, expectedArrivalOn, totals, ...t }) => ({
          ...t,
          sent: transferSentUnits(totals),
          accounted: totals.accounted,
          dateLabel: shortDateLabel(createdAt, store.ianaTimezone),
          // expectedArrivalOn is a calendar date stored at midnight UTC, not an instant
          arrivalLabel: expectedArrivalOn ? calendarDateLabel(expectedArrivalOn) : null,
        }))}
        counts={result.counts}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        tab={tab}
        q={q}
      />
    </AdminPage>
  );
});
