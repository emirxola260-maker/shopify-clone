import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { GeneralForm } from "./general-form";

export const metadata = { title: "General settings" };

export default suspended(async function GeneralSettingsPage({ params }: PageProps<"/store/[handle]/settings">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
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
    />
  );
});
