import { notFound } from "next/navigation";
import { requireStoreOrRedirect } from "@/server/session";
import { getShippingSettings } from "@/server/modules/shipping";
import { suspended } from "@/components/suspended";
import { listProfileProducts, locationAddress, toGroupViews } from "../queries";
import { ProfileDetail } from "./profile-detail";

export const metadata = { title: "Shipping profile" };

export default suspended(async function ShippingProfilePage({ params }: PageProps<"/store/[handle]/settings/shipping/[profileId]">) {
  const { handle, profileId } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const { profiles, locations } = await getShippingSettings(store.id);
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) notFound();
  const products = profile.isDefault ? [] : await listProfileProducts(store.id, profile.id);

  return (
    <ProfileDetail
      key={profile.id}
      handle={handle}
      currency={store.currencyCode}
      profile={{ id: profile.id, name: profile.name, isDefault: profile.isDefault }}
      groups={toGroupViews(profile, locations)}
      products={products}
      locations={locations.map((l) => ({ id: l.id, name: l.name, isActive: l.isActive, address: locationAddress(l) }))}
    />
  );
});
