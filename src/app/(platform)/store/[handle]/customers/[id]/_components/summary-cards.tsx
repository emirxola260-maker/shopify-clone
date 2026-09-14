import Link from "next/link";
import { ImageIcon } from "lucide-react";
import { Card } from "@/components/admin/page";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Badge, FinancialStatusBadge, FulfillmentStatusBadge } from "../../../orders/_lib/status-badges";
import type { LastOrderLineView, OrderSummaryView } from "./types";

/** Customer overview: amount spent, orders and customer since (server-safe, no hooks). */
export function OverviewCard({ amountSpent, currency, orders, customerSince, customerSinceTitle }: { amountSpent: number; currency: string; orders: number; customerSince: string; customerSinceTitle: string }) {
  const stats = [
    { label: "Amount spent", value: formatMoney(amountSpent, currency), testId: "customer-amount-spent" },
    { label: "Orders", value: String(orders), testId: "customer-orders-count" },
    { label: "Customer since", value: customerSince, title: customerSinceTitle, testId: "customer-since" },
  ];
  return (
    <section className="p-card grid grid-cols-1 divide-y divide-[var(--p-border)] sm:grid-cols-3 sm:divide-x sm:divide-y-0" aria-label="Customer overview">
      {stats.map((s) => (
        <div key={s.label} className="px-4 py-3">
          <p className="text-xs text-[var(--p-text-subdued)]">{s.label}</p>
          <p className="mt-0.5 text-base font-semibold tabular-nums" title={s.title} data-testid={s.testId}>
            {s.value}
          </p>
        </div>
      ))}
    </section>
  );
}

function OrderBadges({ order }: { order: OrderSummaryView }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {order.cancelled && <Badge tone="critical">Cancelled</Badge>}
      {order.archived && <Badge>Archived</Badge>}
      <FinancialStatusBadge status={order.financialStatus} />
      <FulfillmentStatusBadge status={order.fulfillmentStatus} />
    </span>
  );
}

/** "Last order placed": the most recent order with its items. */
export function LastOrderCard({ order, lines, currency }: { order: OrderSummaryView | null; lines: LastOrderLineView[]; currency: string }) {
  if (!order) {
    return (
      <Card title="Last order placed">
        <p className="text-[13px] text-[var(--p-text-subdued)]">This customer hasn&apos;t placed any orders yet.</p>
      </Card>
    );
  }
  return (
    <Card title="Last order placed">
      <div className="space-y-3 text-[13px]" data-testid="customer-last-order">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={order.href} className="font-semibold text-[var(--p-link)] hover:underline">
              {order.name}
            </Link>
            <OrderBadges order={order} />
          </div>
          <span className="font-medium tabular-nums">{formatMoney(order.total, order.currency || currency)}</span>
        </div>
        <p className="text-[var(--p-text-subdued)]">
          {order.dateLabel} from {order.channel}
        </p>
        {lines.length > 0 && (
          <ul className="divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
            {lines.map((l) => (
              <li key={l.id} className="flex items-center gap-3 px-3 py-2">
                <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                  {l.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{l.title}</span>
                  {l.variantTitle && <span className="block truncate text-xs text-[var(--p-text-subdued)]">{l.variantTitle}</span>}
                </span>
                <span className="whitespace-nowrap text-[var(--p-text-subdued)]">× {l.quantity}</span>
                <span className="w-20 text-right tabular-nums">{formatMoney(l.total, order.currency || currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/** Recent orders of the customer, newest first, with a link to all of them on the orders page. */
export function OrdersCard({ orders, total, allHref, currency }: { orders: OrderSummaryView[]; total: number; allHref: string | null; currency: string }) {
  return (
    <Card
      title="Orders"
      padded={false}
      actions={
        allHref && total > 0 ? (
          <Link href={allHref} className="text-[13px] text-[var(--p-link)] hover:underline">
            View all orders
          </Link>
        ) : undefined
      }
    >
      {orders.length === 0 ? (
        <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">No orders yet</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" aria-label="Customer orders">
            <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
              <tr>
                <th className="px-4 py-2 font-medium">Order</th>
                <th className="px-2 py-2 font-medium">Date</th>
                <th className="px-2 py-2 font-medium">Status</th>
                <th className="px-2 py-2 font-medium">Items</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t border-[var(--p-border)]">
                  <td className="whitespace-nowrap px-4 py-2">
                    <Link href={o.href} className={cn("font-semibold hover:underline", o.cancelled && "text-[var(--p-text-subdued)] line-through")}>
                      {o.name}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">{o.dateLabel}</td>
                  <td className="px-2 py-2">
                    <OrderBadges order={o} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-[var(--p-text-subdued)]">
                    {o.items} item{o.items === 1 ? "" : "s"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{formatMoney(o.total, o.currency || currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {total > orders.length && (
            <p className="border-t border-[var(--p-border)] px-4 py-2 text-xs text-[var(--p-text-subdued)]">
              Showing the {orders.length} most recent of {total} orders
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
