import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getLocation, locationTransitSummary } from "@/server/modules/locations";
import { suspended } from "@/components/suspended";
import { LocationForm } from "./location-form";

export const metadata = { title: "Location" };

export default suspended(async function LocationPage({ params }: PageProps<"/store/[handle]/settings/locations/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  // what is on its way here is read with the location itself: the deactivate control is on this page
  const [loc, transit] = id === "new" ? [null, null] : await Promise.all([getLocation(store.id, id), locationTransitSummary(store.id, id)]);
  if (id !== "new" && !loc) notFound();
  return (
    <LocationForm
      key={id}
      handle={handle}
      locationId={loc?.id ?? null}
      isDefault={loc?.isDefault ?? false}
      isActive={loc?.isActive ?? true}
      transit={transit}
      initial={{
        name: loc?.name ?? "",
        address1: loc?.address1 ?? "",
        address2: loc?.address2 ?? "",
        city: loc?.city ?? "",
        provinceCode: loc?.provinceCode ?? "",
        countryCode: loc?.countryCode ?? store.countryCode ?? "US",
        zip: loc?.zip ?? "",
        phone: loc?.phone ?? "",
        fulfillsOnlineOrders: loc?.fulfillsOnlineOrders ?? true,
        localPickupEnabled: loc?.localPickupEnabled ?? false,
        localPickupInstructions: loc?.localPickupInstructions ?? "",
      }}
    />
  );
});
