import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { previewRefund } from "@/server/modules/orders/operations";
import { suspended } from "@/components/suspended";
import { loadRefundPageData, returnRefundSeed } from "./data";
import { RefundForm } from "./refund-form";

export const metadata = { title: "Refund" };

export default suspended(async function RefundOrderPage({ params, searchParams }: PageProps<"/store/[handle]/orders/[id]/refund">) {
  const { handle, id } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read", "refund"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();
  // "Refund" on a return card: the screen opens on that return's units, and the service links the money to it
  const requestedReturn = typeof sp.return === "string" && sp.return ? sp.return : null;
  const settling = requestedReturn ? (detail.order.returns.find((r) => r.id === requestedReturn && (r.status === "OPEN" || r.status === "CLOSED")) ?? null) : null;
  if (requestedReturn && !settling) notFound();
  const seed = settling ? returnRefundSeed(settling, detail.order).filter((l) => l.defaultQuantity > 0) : [];
  const suggestion = await previewRefund(store.id, id, { lines: seed.map((l) => ({ lineItemId: l.lineItemId, quantity: l.defaultQuantity })), shipping: null });
  const data = await loadRefundPageData(store.id, detail.order, suggestion, settling?.id ?? null);
  // a new key after every change to the order drops a stale draft kept alive by route preservation
  // (a return receipt bumps the order row, so a draft written before the restock is dropped too)
  return <RefundForm key={detail.order.updatedAt.toISOString()} handle={handle} data={data} />;
});
