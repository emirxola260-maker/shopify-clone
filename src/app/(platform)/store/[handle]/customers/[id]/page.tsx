import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { customerTagSuggestions, getCustomerProfile } from "@/server/modules/customers";
import { emailSuppression, suppressionReasonText } from "@/server/modules/notifications/suppression";
import { dateLabel, longDateLabel } from "@/lib/customers/format";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { customerPermissions } from "../_lib/access";
import { buildProfileView } from "./_components/profile-view";
import { CustomerHeader } from "./_components/customer-header";
import { LastOrderCard, OrdersCard, OverviewCard } from "./_components/summary-cards";
import { Timeline } from "./_components/timeline";
import { ContactCard } from "./_components/contact-card";
import { MarketingCard } from "./_components/marketing-card";
import { AddressesCard } from "./_components/addresses-card";
import { NotesCard, TagsCard, TaxCard } from "./_components/detail-cards";

export const metadata = { title: "Customer" };

export default suspended(async function CustomerPage({ params }: PageProps<"/store/[handle]/customers/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { customers: ["read"] });
  if (id.length > 64) notFound();
  const profile = await getCustomerProfile(store.id, id);
  if (!profile) notFound();

  const [{ canWrite }, tagSuggestions, metafields, suppressed] = await Promise.all([
    customerPermissions(handle),
    customerTagSuggestions(store.id),
    loadMetafieldCard(store.id, "CUSTOMER", id),
    // why none of this store's email reaches them, when that is the answer (src/server/modules/notifications/suppression.ts)
    emailSuppression(store.id, profile.customer.email),
  ]);
  // request-time (the session check above made this render dynamic): relative labels
  const now = new Date();
  const view = buildProfileView(profile, { handle, timeZone: store.ianaTimezone, now });
  const suppression = suppressed ? { reasonLabel: suppressionReasonText(suppressed.reason), sinceLabel: longDateLabel(suppressed.createdAt, store.ianaTimezone) } : null;
  const todayLabel = dateLabel(now, store.ianaTimezone);
  const yesterdayLabel = dateLabel(new Date(now.getTime() - 86_400_000), store.ianaTimezone);
  const currency = store.currencyCode;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6">
      <CustomerHeader handle={handle} customerId={view.id} name={view.name} subtitle={view.subtitle} canWrite={canWrite} orderCount={view.orderCount} redacted={view.marketing.redacted} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <OverviewCard amountSpent={view.amountSpent} currency={currency} orders={view.numberOfOrders} customerSince={view.customerSince} customerSinceTitle={view.customerSinceTitle} />
          <LastOrderCard order={view.lastOrder} lines={view.lastOrderLines} currency={currency} />
          <OrdersCard orders={view.orders} total={view.orderCount} allHref={view.ordersSearchHref} currency={currency} />
          <Timeline handle={handle} customerId={view.id} entries={view.timeline} canWrite={canWrite} todayLabel={todayLabel} yesterdayLabel={yesterdayLabel} />
        </div>

        <aside className="min-w-0 space-y-4 self-start" aria-label="Customer details">
          {/*
            A redacted customer's details cannot be typed back in — the services refuse it, and these
            two cards are the only controls that would try. Tags, the tax exemption, comments and
            custom fields stay editable: they are the store's own notes about the row, not the person.
          */}
          <ContactCard handle={handle} customerId={view.id} contact={view.contact} canWrite={canWrite && !view.marketing.redacted} />
          <MarketingCard handle={handle} customerId={view.id} marketing={view.marketing} suppression={suppression} canWrite={canWrite} />
          <AddressesCard
            handle={handle}
            customerId={view.id}
            addresses={view.addresses}
            defaultCountry={store.countryCode ?? "US"}
            defaultName={{ firstName: view.contact.firstName, lastName: view.contact.lastName }}
            canWrite={canWrite && !view.marketing.redacted}
          />
          <TaxCard handle={handle} customerId={view.id} taxExempt={view.taxExempt} canWrite={canWrite} />
          <TagsCard handle={handle} customerId={view.id} tags={view.tags} suggestions={tagSuggestions} canWrite={canWrite} />
          <NotesCard handle={handle} customerId={view.id} note={view.note} canWrite={canWrite} />
          <MetafieldsCard
            handle={handle}
            ownerType="CUSTOMER"
            ownerId={view.id}
            fields={metafields}
            currency={currency}
            canWrite={canWrite}
            settingsHref={`/store/${handle}/settings/custom-data/customers`}
          />
        </aside>
      </div>
    </div>
  );
});
