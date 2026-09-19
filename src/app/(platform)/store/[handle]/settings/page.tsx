import { requireStoreOrRedirect, storeAllows } from "@/server/session";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { GeneralForm } from "./general-form";

export const metadata = { title: "General settings" };

export default suspended(async function GeneralSettingsPage({ params }: PageProps<"/store/[handle]/settings">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  // the shop's own custom data: its owner id is the store id (src/server/modules/metafields/owners.ts)
  const [metafields, canWrite] = await Promise.all([loadMetafieldCard(store.id, "SHOP", store.id), storeAllows(handle, { settings: ["write"] })]);
  return (
    <GeneralForm
      key={store.updatedAt.toISOString()}
      handle={handle}
      currency={store.currencyCode}
      initial={{
        name: store.name,
        contactEmail: store.contactEmail ?? "",
        phone: store.phone ?? "",
        description: store.description ?? "",
        ianaTimezone: store.ianaTimezone,
        unitSystem: store.unitSystem,
        weightUnit: store.weightUnit,
        orderNumberFormatPrefix: store.orderNumberFormatPrefix,
        orderNumberFormatSuffix: store.orderNumberFormatSuffix,
        address1: store.address1 ?? "",
        city: store.city ?? "",
        zip: store.zip ?? "",
        countryCode: store.countryCode ?? "US",
      }}
      metafields={
        <MetafieldsCard
          handle={handle}
          ownerType="SHOP"
          ownerId={store.id}
          fields={metafields}
          currency={store.currencyCode}
          canWrite={canWrite}
          settingsHref={`/store/${handle}/settings/custom-data/shop`}
        />
      }
    />
  );
});
