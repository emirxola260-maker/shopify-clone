import Link from "next/link";
import { notFound } from "next/navigation";
import { PackageCheck } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { db } from "@/server/db";
import { getReturnDetail } from "@/server/modules/orders/returns";
import { outstandingUnits, returnReasonLabel, returnStatusLabel } from "@/lib/commerce/returns";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { lineItemImages } from "../../../_lib/line-images";
import { ReceiveForm } from "./receive-form";
import type { ReceiveLineView } from "../types";

export const metadata = { title: "Receive items" };

export default suspended(async function ReceiveReturnPage({ params, searchParams }: PageProps<"/store/[handle]/orders/[id]/returns/receive">) {
  const { handle, id } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["write"] });
  const requested = typeof sp.r === "string" && sp.r ? sp.r : null;
  // without ?r= fall back to the order's only open return, the way "Fulfill items" falls back to
  // its only pending fulfillment order
  const returnId = requested ?? (await db.return.findFirst({ where: { storeId: store.id, orderId: id, status: "OPEN" }, orderBy: { number: "asc" }, select: { id: true } }))?.id ?? null;
  const found = returnId ? await getReturnDetail(store.id, returnId) : null;
  if (!found || found.orderId !== id) notFound();
  const orderHref = `/store/${handle}/orders/${id}`;

  if (found.status !== "OPEN") {
    return (
      <AdminPage title="Receive items" subtitle={`${found.order.name} · ${found.name}`} backHref={orderHref}>
        <Card padded={false}>
          <EmptyState
            heading={found.status === "REQUESTED" ? "This return hasn't been approved yet" : `This return is ${returnStatusLabel(found.status).toLowerCase()}`}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <PackageCheck className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              <Button asChild variant="outline">
                <Link href={`${orderHref}#return-${found.id}`}>Back to order</Link>
              </Button>
            }
          >
            {found.status === "REQUESTED" ? "Approve the return on the order first, then receive the items." : "Only an open return can take items in."}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const variantIds = [...new Set(found.lineItems.map((l) => l.lineItem.variantId).filter((v): v is string => Boolean(v)))];
  const [variants, locations, images] = await Promise.all([
    variantIds.length
      ? db.productVariant.findMany({ where: { storeId: store.id, id: { in: variantIds } }, select: { id: true, inventoryItem: { select: { tracked: true } } } })
      : Promise.resolve([]),
    // the same order the refund screen offers locations in
    db.location.findMany({ where: { storeId: store.id, isActive: true }, select: { id: true, name: true }, orderBy: [{ isDefault: "desc" }, { fulfillmentPriority: "asc" }, { name: "asc" }] }),
    lineItemImages(
      store.id,
      found.lineItems.map((l) => ({ id: l.id, imageUrl: l.lineItem.imageUrl, variantId: l.lineItem.variantId, productId: l.lineItem.productId })),
    ),
  ]);
  const tracked = new Map(variants.map((v) => [v.id, v.inventoryItem.tracked]));

  const lines: ReceiveLineView[] = found.lineItems.map((l) => ({
    id: l.id,
    name: l.lineItem.name,
    title: l.lineItem.title,
    variantTitle: l.lineItem.variantTitle,
    sku: l.lineItem.sku,
    imageUrl: images.get(l.id)?.url ?? null,
    quantity: l.quantity,
    receivedQuantity: l.receivedQuantity,
    outstanding: outstandingUnits(l),
    reasonLabel: l.reason === "UNKNOWN" ? null : returnReasonLabel(l.reason),
    tracked: Boolean(l.lineItem.variantId && tracked.get(l.lineItem.variantId)),
  }));

  // remount with fresh defaults whenever a receipt has moved the outstanding quantities on
  const version = lines.map((l) => `${l.id}=${l.receivedQuantity}`).join(",");
  return (
    <AdminPage title="Receive items" subtitle={`${found.order.name} · ${found.name}`} backHref={`${orderHref}#return-${found.id}`}>
      <ReceiveForm key={version} handle={handle} orderId={id} returnId={found.id} returnName={found.name} lines={lines} locations={locations} />
    </AdminPage>
  );
});
