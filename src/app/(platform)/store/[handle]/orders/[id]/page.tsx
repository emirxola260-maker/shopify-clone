import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../_lib/access";
import { dateLabel } from "../_lib/format";
import { buildOrderView, loadOrderExtras } from "./_components/order-view";
import { OrderHeader } from "./_components/order-header";
import { FulfillmentOrderCard } from "./_components/fulfillment-order-card";
import { FulfillmentCard } from "./_components/fulfillment-card";
import { ReturnCard } from "./_components/return-card";
import { CancelledBanner, RemovedCard } from "./_components/removed-card";
import { UnfinishedEditBanner } from "./_components/unfinished-edit-banner";
import { PaymentCard } from "./_components/payment-card";
import { Timeline } from "./_components/timeline";
import { NotesCard } from "./_components/notes-card";
import { CustomerCard } from "./_components/customer-card";
import { ConversionCard } from "./_components/conversion-card";
import { MarketNote } from "./_components/market-note";
import { TagsCard } from "./_components/tags-card";

export const metadata = { title: "Order" };

export default suspended(async function OrderPage({ params }: PageProps<"/store/[handle]/orders/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();

  const [extras, access, metafields] = await Promise.all([loadOrderExtras(store.id, detail.order), orderPermissions(handle), loadMetafieldCard(store.id, "ORDER", detail.order.id)]);
  const view = buildOrderView(detail, {
    handle,
    timeZone: store.ianaTimezone,
    imageFor: extras.imageFor,
    customerOrdinal: extras.customerOrdinal,
    draftOrder: extras.draftOrder,
    disputes: extras.disputes,
    unfinishedEdit: extras.unfinishedEdit,
    locations: extras.locations,
  });
  const { header, payment, currency } = view;

  // request-time (the session check above made this render dynamic): relative day labels
  const now = new Date();
  const todayLabel = dateLabel(now, store.ianaTimezone);
  const yesterdayLabel = dateLabel(new Date(now.getTime() - 86_400_000), store.ianaTimezone);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6">
      <OrderHeader handle={handle} header={header} canWrite={access.canWrite} canRefund={access.canRefund} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0 space-y-4 lg:col-start-1">
          {header.cancelled && <CancelledBanner cancelledLabel={header.cancelledLabel} reason={header.cancelReasonLabel} note={header.cancellationNote} />}
          {/* only staff who may edit can act on it, and only they are told about it */}
          {view.unfinishedEdit && access.canWrite && <UnfinishedEditBanner edit={view.unfinishedEdit} currency={currency} />}
          {view.fulfillmentOrders.map((fo) => (
            <FulfillmentOrderCard key={fo.id} handle={handle} orderId={header.id} fo={fo} currency={currency} canWrite={access.canWrite} cancelled={header.cancelled} />
          ))}
          {view.fulfillments.map((f) => (
            <FulfillmentCard key={f.id} handle={handle} fulfillment={f} currency={currency} canWrite={access.canWrite} hasEmail={header.hasEmail} />
          ))}
          {view.returns.map((r) => (
            <ReturnCard key={r.id} handle={handle} orderId={header.id} view={r} currency={currency} canWrite={access.canWrite} canRefund={access.canRefund} />
          ))}
          {view.removed.length > 0 && <RemovedCard lines={view.removed} currency={currency} />}
          <PaymentCard handle={handle} orderId={header.id} orderName={header.name} payment={payment} canWrite={access.canWrite} />
        </div>

        <aside className="min-w-0 space-y-4 self-start lg:col-start-2 lg:row-span-2 lg:row-start-1" aria-label="Order details">
          <NotesCard handle={handle} orderId={header.id} note={view.note} canWrite={access.canWrite} />
          <CustomerCard
            customer={view.customer}
            contact={view.contact}
            shippingAddress={view.shippingAddress}
            billingAddress={view.billingAddress}
            billingSameAsShipping={view.billingSameAsShipping}
            requiresShipping={view.requiresShipping}
          />
          <ConversionCard conversion={view.conversion} />
          <MarketNote storeId={store.id} order={detail.order} />
          <TagsCard handle={handle} orderId={header.id} tags={view.tags} suggestions={extras.tagSuggestions} canWrite={access.canWrite} />
          <MetafieldsCard
            handle={handle}
            ownerType="ORDER"
            ownerId={header.id}
            fields={metafields}
            currency={currency}
            canWrite={access.canWrite}
            settingsHref={`/store/${handle}/settings/custom-data/orders`}
          />
        </aside>

        <div className="min-w-0 lg:col-start-1">
          <Timeline handle={handle} orderId={header.id} events={view.timeline} canWrite={access.canWrite} todayLabel={todayLabel} yesterdayLabel={yesterdayLabel} />
        </div>
      </div>
    </div>
  );
});
