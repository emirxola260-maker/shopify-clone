import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { previewRefund } from "@/server/modules/orders/operations";
import { suspended } from "@/components/suspended";
import { loadRefundPageData } from "./data";
import { RefundForm } from "./refund-form";

export const metadata = { title: "Refund" };

export default suspended(async function RefundOrderPage({ params }: PageProps<"/store/[handle]/orders/[id]/refund">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read", "refund"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();
  const suggestion = await previewRefund(store.id, id, { lines: [], shipping: null });
  const data = await loadRefundPageData(store.id, detail.order, suggestion);
  // a new key after every change to the order drops a stale draft kept alive by route preservation
  return <RefundForm key={detail.order.updatedAt.toISOString()} handle={handle} data={data} />;
});
