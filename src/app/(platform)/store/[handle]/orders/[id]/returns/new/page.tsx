import Link from "next/link";
import { notFound } from "next/navigation";
import { Undo2 } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { loadReturnableLines } from "./data";
import { ReturnForm } from "./return-form";

export const metadata = { title: "Return items" };

export default suspended(async function ReturnItemsPage({ params }: PageProps<"/store/[handle]/orders/[id]/returns/new">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["write"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();
  const { order } = detail;
  const orderHref = `/store/${handle}/orders/${order.id}`;
  const lines = await loadReturnableLines(store.id, order);

  if (!lines.length) {
    return (
      <AdminPage title="Return items" subtitle={order.name} backHref={orderHref}>
        <Card padded={false}>
          <EmptyState
            heading={order.cancelledAt ? "This order was cancelled" : order.lineItems.some((l) => l.fulfilledQuantity > 0) ? "Every shipped item is already on a return" : "Nothing has shipped yet"}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <Undo2 className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              <Button asChild variant="outline">
                <Link href={orderHref}>Back to order</Link>
              </Button>
            }
          >
            {order.cancelledAt
              ? "A cancelled order can't take a return."
              : "Only items that have shipped can come back. Unshipped items are taken off the order from the Refund screen instead."}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  // a fresh form whenever the returnable quantities change, so a stale draft can't be submitted
  const version = lines.map((l) => `${l.id}=${l.returnable}`).join(",");
  return (
    <AdminPage title="Return items" subtitle={order.name} backHref={orderHref}>
      <ReturnForm key={version} handle={handle} orderId={order.id} orderName={order.name} currency={order.currencyCode} lines={lines} />
    </AdminPage>
  );
});
