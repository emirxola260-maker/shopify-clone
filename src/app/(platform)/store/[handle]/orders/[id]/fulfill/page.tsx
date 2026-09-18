import Link from "next/link";
import { notFound } from "next/navigation";
import { PackageCheck } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { formatAddressLines } from "@/server/modules/orders/core";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../../_lib/access";
import { countryName, dateLabel, deliveryMethodLabel, holdReasonLabel } from "../../_lib/format";
import { lineItemImages } from "../../_lib/line-images";
import { defaultFulfillmentOrder, fulfillmentLocation, isFulfillable, pendingFulfillmentOrders, unitsRemaining, type DetailFulfillmentOrder } from "./fulfill-data";
import { FulfillForm, type FulfillFormProps } from "./fulfill-form";

export const metadata = { title: "Fulfill items" };

export default suspended(async function FulfillItemsPage({ params, searchParams }: PageProps<"/store/[handle]/orders/[id]/fulfill">) {
  const { handle, id } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();
  const { order } = detail;
  const orderHref = `/store/${handle}/orders/${order.id}`;
  const fulfillHref = `/store/${handle}/orders/${order.id}/fulfill`;

  const requestedId = typeof sp.fo === "string" && sp.fo ? sp.fo : null;
  const requested = requestedId ? order.fulfillmentOrders.find((fo) => fo.id === requestedId) : null;
  if (requestedId && !requested) notFound();
  const pending = pendingFulfillmentOrders(order.fulfillmentOrders);
  const fo = requested ? (pending.includes(requested) ? requested : null) : defaultFulfillmentOrder(pending);

  if (!fo) {
    return (
      <AdminPage title="Fulfill items" subtitle={order.name} backHref={orderHref}>
        <Card padded={false}>
          <EmptyState
            heading={order.cancelledAt && !pending.length ? "This order was cancelled" : pending.length ? "These items have already been fulfilled" : "All items have been fulfilled"}
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <PackageCheck className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              <>
                <Button asChild variant="outline">
                  <Link href={orderHref}>Back to order</Link>
                </Button>
                {pending.length > 0 && (
                  <Button asChild>
                    <Link href={`${fulfillHref}?fo=${encodeURIComponent(defaultFulfillmentOrder(pending)!.id)}`}>Fulfill remaining items</Link>
                  </Button>
                )}
              </>
            }
          >
            {order.cancelledAt ? "Cancelled orders can't be fulfilled." : `There's nothing left to fulfill on order ${order.name} here.`}
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  const position = new Map(order.lineItems.map((l, i) => [l.id, i]));
  const foLines = fo.lineItems.filter((l) => l.remainingQuantity > 0).sort((a, b) => (position.get(a.lineItemId) ?? 0) - (position.get(b.lineItemId) ?? 0));
  const [images, location, { canWrite }] = await Promise.all([
    lineItemImages(
      store.id,
      foLines.map((l) => ({ id: l.lineItemId, imageUrl: l.lineItem.imageUrl, variantId: l.lineItem.variantId, productId: l.lineItem.productId })),
    ),
    fulfillmentLocation(store.id, fo.assignedLocationId),
    orderPermissions(handle),
  ]);

  const shippingTitle = order.shippingLines[0]?.title ?? null;
  const deliveryOf = (o: DetailFulfillmentOrder) => deliveryMethodLabel(o.deliveryMethodType, o.deliveryMethodName, shippingTitle);

  let blocked: FulfillFormProps["blocked"] = null;
  if (order.cancelledAt) {
    blocked = { tone: "critical", title: "This order was cancelled", body: ["Cancelled orders can't be fulfilled."] };
  } else if (!canWrite) {
    blocked = { tone: "info", title: "You can't fulfill orders", body: ["Ask the store owner for permission to edit orders."] };
  } else if (fo.status === "ON_HOLD") {
    blocked = {
      tone: "warning",
      title: fo.holds.length > 1 ? "These items are on hold" : "This fulfillment is on hold",
      body: [
        ...fo.holds.map((h) => `Reason: ${holdReasonLabel(h.reason)}${h.reasonNotes ? ` — ${h.reasonNotes}` : ""}`),
        // only while the order still owes money: with nothing outstanding "Mark as paid" refuses,
        // and the order page's Release button is what clears it (see order-view.ts)
        fo.holds.length > 0 && fo.holds.every((h) => h.reason === "AWAITING_PAYMENT") && order.totalOutstanding > 0
          ? "The hold is released automatically when the order is marked as paid."
          : "Release the hold on the order page before fulfilling these items.",
      ],
    };
  } else if (fo.status === "SCHEDULED") {
    blocked = { tone: "info", title: "Fulfillment is scheduled", body: [fo.fulfillAt ? `These items can be fulfilled from ${dateLabel(fo.fulfillAt, store.ianaTimezone)}.` : "These items can't be fulfilled yet."] };
  } else if (!isFulfillable(fo)) {
    blocked = { tone: "warning", title: "These items can't be fulfilled right now", body: ["Check the fulfillment status on the order page."] };
  }

  const props: FulfillFormProps = {
    handle,
    orderId: order.id,
    fulfillmentOrderId: fo.id,
    status: fo.status,
    deliveryMethodType: fo.deliveryMethodType,
    deliveryMethod: deliveryOf(fo),
    locationName: location?.name ?? fo.assignedLocation.name,
    locationAddress: location ? [location.address1, location.address2, [location.city, location.provinceCode, location.zip].filter(Boolean).join(" "), countryName(location.countryCode)].filter((x): x is string => Boolean(x && x.trim())) : [],
    pickupInstructions: location?.localPickupInstructions ?? null,
    shippingAddress: formatAddressLines(order.shippingAddress),
    email: order.email,
    lines: foLines.map((l) => ({
      id: l.id,
      title: l.lineItem.title,
      variantTitle: l.lineItem.variantTitle,
      sku: l.lineItem.sku,
      imageUrl: images.get(l.lineItemId)?.url ?? null,
      imageAlt: images.get(l.lineItemId)?.alt ?? null,
      remaining: l.remainingQuantity,
      ordered: l.totalQuantity,
    })),
    blocked,
    others: pending
      .filter((o) => o.id !== fo.id)
      .map((o) => ({
        id: o.id,
        href: `${fulfillHref}?fo=${encodeURIComponent(o.id)}`,
        locationName: o.assignedLocation.name,
        deliveryMethod: deliveryOf(o),
        remaining: unitsRemaining(o),
        onHold: o.status === "ON_HOLD",
      })),
  };
  // remount the form (fresh defaults) whenever the remaining quantities change
  const version = `${fo.id}:${fo.status}:${foLines.map((l) => `${l.id}=${l.remainingQuantity}`).join(",")}`;

  return (
    <AdminPage title="Fulfill items" subtitle={order.name} backHref={orderHref}>
      <FulfillForm key={version} {...props} />
    </AdminPage>
  );
});
