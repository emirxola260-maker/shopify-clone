import Link from "next/link";
import { ShoppingCart } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { listOrders, type OrderListQuery } from "@/server/modules/orders/queries";
import { ORDER_FINANCIAL_STATUSES, ORDER_FULFILLMENT_STATUSES } from "@/lib/commerce/order-status";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { listDateLabel, longDateLabel } from "./abandoned/format";
import { OrdersIndex, type OrderRow, type OrdersTab } from "./orders-index";

export const metadata = { title: "Orders" };

const TABS: readonly OrdersTab[] = ["all", "unfulfilled", "unpaid", "open", "archived"];

const CHANNELS: Record<string, string> = { web: "Online Store", draft_order: "Draft Orders", admin: "Draft Orders", pos: "Point of Sale" };

function channelLabel(sourceName: string) {
  return CHANNELS[sourceName] ?? sourceName.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function deliveryLabel(line: { title: string; deliveryMethodType: string } | undefined) {
  if (!line) return null;
  if (line.deliveryMethodType === "NONE") return "Shipping not required";
  return line.title;
}

/** "paid" / "PAID" → "PAID" when it is a known enum value. */
function enumParam<T extends string>(values: readonly T[], raw: string | undefined): T | undefined {
  const upper = raw?.toUpperCase();
  return values.find((v) => v === upper);
}

export default suspended(async function OrdersPage({ params, searchParams }: PageProps<"/store/[handle]/orders">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const tab = TABS.find((t) => t === str("tab")) ?? "all";
  const financialStatus = enumParam(ORDER_FINANCIAL_STATUSES, str("payment"));
  const fulfillmentStatus = enumParam(ORDER_FULFILLMENT_STATUSES, str("fulfillment"));
  const q = str("q")?.trim() ?? "";
  const query: OrderListQuery = { tab, q: q || undefined, financialStatus, fulfillmentStatus, page: Number(str("page") ?? 1) || 1 };

  const [storeOrderCount, result] = await Promise.all([db.order.count({ where: { storeId: store.id } }), listOrders(store.id, query)]);

  const createOrder = (
    <Button asChild>
      <Link href={`/store/${handle}/orders/drafts/new`}>Create order</Link>
    </Button>
  );

  if (storeOrderCount === 0) {
    return (
      <AdminPage title="Orders">
        <Card padded={false}>
          <EmptyState
            heading="Your orders will show here"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <ShoppingCart className="size-6 text-[var(--p-text-subdued)]" />
              </span>
            }
            action={createOrder}
          >
            This is where you&apos;ll collect payments, fulfill orders and follow every order from checkout to delivery. Orders from your online store appear here as soon as
            they&apos;re placed, or create one yourself for a phone or in-person sale.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  // request-time: the session check above already made this render dynamic
  const now = new Date();
  const rows: OrderRow[] = result.rows.map((o) => ({
    id: o.id,
    name: o.name,
    dateLabel: listDateLabel(o.createdAt, now, store.ianaTimezone),
    dateTitle: longDateLabel(o.createdAt, store.ianaTimezone),
    customer: o.customerName || null,
    channel: channelLabel(o.sourceName),
    total: o.currentTotalPrice,
    originalTotal: o.totalPrice,
    currency: o.currencyCode,
    financialStatus: o.financialStatus,
    fulfillmentStatus: o.fulfillmentStatus,
    items: o.itemCount,
    deliveryMethod: deliveryLabel(o.shippingLines[0]),
    archived: o.archivedAt != null,
    cancelled: o.cancelledAt != null,
  }));

  return (
    <AdminPage title="Orders" actions={createOrder}>
      <OrdersIndex
        handle={handle}
        rows={rows}
        total={result.total}
        page={result.page}
        pageSize={result.pageSize}
        tab={tab}
        q={q}
        payment={financialStatus ?? null}
        fulfillment={fulfillmentStatus ?? null}
      />
    </AdminPage>
  );
});
