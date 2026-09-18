import Link from "next/link";
import { notFound } from "next/navigation";
import * as z from "zod";
import { requireStoreOrRedirect } from "@/server/session";
import { findUnfinishedEdit, getOrderEditState, previewOrderEdit } from "@/server/modules/orders/edit";
import { db } from "@/server/db";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../../_lib/access";
import { loadOrderEditPageData } from "./data";
import { OrderEditForm } from "./edit-form";

export const metadata = { title: "Edit items" };

/** `?edit=` — an edit id the order page's banner is handing back (validated as the save action validates it). */
const editIdSchema = z.uuid();

export default suspended(async function EditOrderPage({ params, searchParams }: PageProps<"/store/[handle]/orders/[id]/edit">) {
  const { handle, id } = await params;
  const sp = await searchParams;
  const wanted = editIdSchema.safeParse(typeof sp.edit === "string" ? sp.edit : undefined);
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

  const [access, plan, order, unfinished] = await Promise.all([
    orderPermissions(handle),
    // the id, when there is one, so the first render already prices only the half a save would
    // still write — the same argument the screen sends on every later preview
    previewOrderEdit(store.id, state.orderId, { additions: [], removals: [] }, wanted.success ? wanted.data : null),
    db.order.findFirstOrThrow({ where: { id: state.orderId, storeId: store.id }, select: { paymentGatewayNames: true } }),
    findUnfinishedEdit(store.id, state.orderId),
  ]);
  const data = await loadOrderEditPageData(store.id, state, plan, { canRefund: access.canRefund, gatewayName: order.paymentGatewayNames[0] ?? null });

  // Adopt the id only when the service confirmed it names a live, unapplied edit of this order —
  // `resuming` is set by exactly that. A stale or invented `?edit=` is then an ordinary new edit
  // rather than a submission that would replay an applied one and report a save that wrote nothing.
  const resumeEditId = plan.resuming && wanted.success ? wanted.data : null;
  // Reached without that id while an edit is still unfinished — from the order page's More actions
  // menu, or a bookmark. A new edit here would put a second copy of the first one's items on the
  // order, so the screen says so and offers the way into the edit that already exists.
  const unfinishedHref = !resumeEditId && unfinished ? `${orderHref}/edit?edit=${unfinished.id}` : null;

  // a new key after every change to the order drops a draft kept alive by route preservation, so a
  // plan made against stale quantities is never the one that gets submitted
  return <OrderEditForm key={`${state.updatedAt.toISOString()}:${resumeEditId ?? ""}`} handle={handle} data={data} resumeEditId={resumeEditId} unfinishedHref={unfinishedHref} />;
});
