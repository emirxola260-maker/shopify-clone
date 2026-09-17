import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderEditState, previewOrderEdit } from "@/server/modules/orders/edit";
import { db } from "@/server/db";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../../_lib/access";
import { loadOrderEditPageData } from "./data";
import { OrderEditForm } from "./edit-form";

export const metadata = { title: "Edit items" };

export default suspended(async function EditOrderPage({ params }: PageProps<"/store/[handle]/orders/[id]/edit">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["write"] });
  const state = await getOrderEditState(store.id, id).catch(() => null);
  if (!state) notFound();
  const orderHref = `/store/${handle}/orders/${state.orderId}`;

  if (state.cancelled || state.archived) {
    return (
      <AdminPage title="Edit items" subtitle={state.orderName} backHref={orderHref}>
        <Card padded={false}>
          <EmptyState
            heading={state.cancelled ? "This order was cancelled" : "This order is archived"}
            action={
              <Button asChild variant="outline">
                <Link href={orderHref}>Back to order</Link>
              </Button>
            }
          >
            {state.cancelled ? "A cancelled order can't be edited." : "Unarchive the order to change what's on it."}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const [access, plan, order] = await Promise.all([
    orderPermissions(handle),
    previewOrderEdit(store.id, state.orderId, { additions: [], removals: [] }),
    db.order.findFirstOrThrow({ where: { id: state.orderId, storeId: store.id }, select: { paymentGatewayNames: true } }),
  ]);
  const data = await loadOrderEditPageData(store.id, state, plan, { canRefund: access.canRefund, gatewayName: order.paymentGatewayNames[0] ?? null });

  // a new key after every change to the order drops a draft kept alive by route preservation, so a
  // plan made against stale quantities is never the one that gets submitted
  return <OrderEditForm key={state.updatedAt.toISOString()} handle={handle} data={data} />;
});
