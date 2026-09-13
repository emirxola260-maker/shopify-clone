import { requireStoreOrRedirect } from "@/server/session";
import { getShippingSettings } from "@/server/modules/shipping";
import { suspended } from "@/components/suspended";
import { locationAddress, productCountsByProfile } from "./queries";
import { ShippingOverview, type ProfileSummary } from "./shipping-overview";

export const metadata = { title: "Shipping and delivery" };

export default suspended(async function ShippingSettingsPage({ params }: PageProps<"/store/[handle]/settings/shipping">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const [{ profiles, locations }, productCounts] = await Promise.all([getShippingSettings(store.id), productCountsByProfile(store.id)]);

  const summaries: ProfileSummary[] = profiles.map((p) => {
    const zones = p.locationGroups.flatMap((g) => g.zones);
    return {
      id: p.id,
      name: p.name,
      isDefault: p.isDefault,
      zoneNames: zones.map((z) => z.name),
      rateCount: zones.reduce((n, z) => n + z.methodDefinitions.length, 0),
      locationCount: new Set(p.locationGroups.flatMap((g) => g.locations.map((l) => l.locationId))).size,
      productCount: productCounts.get(p.id) ?? 0,
      variantCount: p._count.variants,
    };
  });

  return (
    <ShippingOverview
      handle={handle}
      profiles={summaries}
      locations={locations.map((l) => ({
        id: l.id,
        name: l.name,
        isActive: l.isActive,
        address: locationAddress(l),
        localPickupEnabled: l.localPickupEnabled,
        localPickupInstructions: l.localPickupInstructions ?? "",
      }))}
    />
  );
});
