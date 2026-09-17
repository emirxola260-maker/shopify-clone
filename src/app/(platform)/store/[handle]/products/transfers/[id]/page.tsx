import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { getTransferDetail } from "@/server/modules/inventory/transfers";
import { outstandingUnits, transferIsInFlight, transferReceivedLabel, transferSentUnits } from "@/lib/commerce/transfers";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { calendarDateLabel, dateTimeLabel } from "@/lib/dates";
import { transferPermissions } from "../_lib/access";
import { TransferStatusBadge } from "../_lib/status-badge";
import { TransferActions } from "./transfer-detail";

export const metadata = { title: "Transfer" };

export default suspended(async function TransferPage({ params }: PageProps<"/store/[handle]/products/transfers/[id]">) {
  const { handle, id } = await params;
  // read, not write: looking up what is on its way is not a change to it
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  if (id.length > 64) notFound();
  const [detail, { canWrite }] = await Promise.all([getTransferDetail(store.id, id), transferPermissions(handle)]);
  if (!detail) notFound();
  const { transfer, totals, events, createdByName } = detail;
  const zone = store.ianaTimezone;
  // A terminal transfer has nothing on its way anywhere: completing short wrote the shortfall off as
  // shrinkage and cancelling sent it home, in both cases zeroing the destination's `incoming`. The
  // line rows keep their mid-flight arithmetic (see transferTotals), so the status is what says
  // whether that arithmetic still means anything.
  const inFlight = transferIsInFlight(transfer.status);
  const lines = transfer.lineItems.map((l) => ({
    id: l.id,
    name: l.variantTitle ? `${l.title} - ${l.variantTitle}` : l.title,
    sku: l.sku,
    quantity: l.quantity,
    shipped: l.shippedQuantity,
    received: l.receivedQuantity,
    rejected: l.rejectedQuantity,
    outstanding: inFlight ? outstandingUnits(l) : 0,
  }));

  const detailRow = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3 text-[13px]">
      <dt className="text-[var(--p-text-subdued)]">{label}</dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </div>
  );

  return (
    <AdminPage
      title={
        <span className="flex flex-wrap items-center gap-2">
          {transfer.name}
          <TransferStatusBadge status={transfer.status} />
        </span>
      }
      subtitle={totals.shipped > 0 ? transferReceivedLabel(totals) : `${totals.quantity} to send`}
      backHref={`/store/${handle}/products/transfers`}
      actions={
        <TransferActions
          handle={handle}
          transferId={transfer.id}
          name={transfer.name}
          status={transfer.status}
          originName={transfer.originLocation.name}
          destinationName={transfer.destinationLocation.name}
          outstanding={totals.outstanding}
          lines={lines}
          canWrite={canWrite}
        />
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <Card title="Products" padded={false}>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                  <tr className="border-y border-[var(--p-border)]">
                    <th className="px-4 py-2 font-medium">Product</th>
                    <th className="px-2 py-2 text-right font-medium">Sent</th>
                    <th className="px-2 py-2 text-right font-medium">Received</th>
                    <th className="px-2 py-2 text-right font-medium">Rejected</th>
                    <th className="px-4 py-2 text-right font-medium">Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id} className="border-b border-[var(--p-border)] last:border-b-0">
                      <td className="px-4 py-2.5">
                        <span className="block font-medium">{l.name}</span>
                        {l.sku && <span className="block text-xs text-[var(--p-text-subdued)]">SKU: {l.sku}</span>}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{transferSentUnits({ quantity: l.quantity, shipped: l.shipped })}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{l.received}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{l.rejected}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{l.outstanding}</td>
                    </tr>
                  ))}
                  {lines.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-[var(--p-text-subdued)]">
                        Nothing on this transfer yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {(transfer.note || transfer.referenceName) && (
            <Card title="Details">
              <dl className="space-y-2">
                {transfer.referenceName && detailRow("Reference", transfer.referenceName)}
                {transfer.note && detailRow("Note", <span className="whitespace-pre-wrap">{transfer.note}</span>)}
              </dl>
            </Card>
          )}

          <Card title="Timeline" padded={false}>
            {events.length === 0 ? (
              <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">Nothing has happened yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--p-border)]">
                {events.map((e) => (
                  <li key={e.id} className="flex gap-3 px-4 py-2.5 text-[13px]">
                    <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[var(--p-border-strong)]" aria-hidden />
                    <span className="min-w-0">
                      <span className="block">{e.message}</span>
                      <span className="block text-xs text-[var(--p-text-subdued)]">
                        {dateTimeLabel(e.createdAt, zone)}
                        {e.userName ? ` · ${e.userName}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="min-w-0 space-y-4 self-start" aria-label="Transfer details">
          <Card title="Route">
            <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
              {transfer.originLocation.name}
              <ArrowRight className="size-3.5 text-[var(--p-text-subdued)]" aria-hidden />
              {transfer.destinationLocation.name}
            </p>
            <dl className="mt-3 space-y-2">
              {detailRow("Expected arrival", transfer.expectedArrivalOn ? calendarDateLabel(transfer.expectedArrivalOn) : "—")}
              {detailRow("Created", dateTimeLabel(transfer.createdAt, zone))}
              {createdByName && detailRow("Created by", createdByName)}
              {transfer.shippedAt && detailRow("Shipped", dateTimeLabel(transfer.shippedAt, zone))}
              {transfer.completedAt && detailRow("Completed", dateTimeLabel(transfer.completedAt, zone))}
              {transfer.cancelledAt && detailRow("Cancelled", dateTimeLabel(transfer.cancelledAt, zone))}
            </dl>
          </Card>
          <Card title="Units">
            <dl className="space-y-2">
              {detailRow("Sent", transferSentUnits(totals))}
              {detailRow("Received", totals.received)}
              {detailRow("Rejected", totals.rejected)}
              {detailRow("Outstanding", totals.outstanding)}
            </dl>
            {totals.outstanding > 0 && (
              <p className="mt-3 text-xs text-[var(--p-text-subdued)]">
                Outstanding units count as incoming at {transfer.destinationLocation.name}. Incoming stock is never on hand and never sellable.
              </p>
            )}
          </Card>
        </aside>
      </div>
    </AdminPage>
  );
});
