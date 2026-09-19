import { notFound } from "next/navigation";
import { requireStoreOrRedirect, storeAllows } from "@/server/session";
import { getLocation, locationTransitSummary } from "@/server/modules/locations";
import { MetafieldsCard } from "@/components/admin/metafields/metafields-card";
import { loadMetafieldCard } from "@/server/modules/metafields/card";
import { suspended } from "@/components/suspended";
import { LocationForm } from "./location-form";

export const metadata = { title: "Location" };

export default suspended(async function LocationPage({ params }: PageProps<"/store/[handle]/settings/locations/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  // what is on its way here is read with the location itself: the deactivate control is on this page
  const [loc, transit] = id === "new" ? [null, null] : await Promise.all([getLocation(store.id, id), locationTransitSummary(store.id, id)]);
  if (id !== "new" && !loc) notFound();
  // custom data belongs to a saved location: until it is created there is no owner id to write against
  const [metafields, canWrite] = loc ? await Promise.all([loadMetafieldCard(store.id, "LOCATION", loc.id), storeAllows(handle, { settings: ["write"] })]) : [null, false];
  return (
    <>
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
      {/* below the form's own container, because the form owns the page frame and its save bar */}
      {loc && metafields && (
        <div className="mx-auto w-full max-w-6xl px-4 pb-5 sm:px-6">
          <MetafieldsCard
            handle={handle}
            ownerType="LOCATION"
            ownerId={loc.id}
            fields={metafields}
            currency={store.currencyCode}
            canWrite={canWrite}
            settingsHref={`/store/${handle}/settings/custom-data/locations`}
          />
        </div>
      )}
    </>
  );
});
