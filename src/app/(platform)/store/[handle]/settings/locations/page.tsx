import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { listLocations } from "@/server/modules/inventory";
import { AdminPage } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Locations" };

export default suspended(async function LocationsPage({ params }: PageProps<"/store/[handle]/settings/locations">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const locations = await listLocations(store.id);
  return (
    <AdminPage
      title="Locations"
      subtitle="Places where you stock inventory, fulfill orders, and sell products."
      actions={
        <Button asChild>
          <Link href={`/store/${handle}/settings/locations/new`}>Add location</Link>
        </Button>
      }
    >
      <ul className="p-card divide-y divide-[var(--p-border)] overflow-hidden">
        {locations.map((l) => (
          <li key={l.id}>
            <Link href={`/store/${handle}/settings/locations/${l.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-[13px] hover:bg-[var(--p-surface-hover)]">
              <span>
                <span className="font-medium">{l.name}</span>
                <span className="block text-xs text-[var(--p-text-subdued)]">{[l.address1, l.city, l.countryCode].filter(Boolean).join(", ")}</span>
              </span>
              <span className="flex gap-1.5">
                {l.isDefault && <StatusBadge tone="info">Default</StatusBadge>}
                {!l.isActive && <StatusBadge>Inactive</StatusBadge>}
                {l.localPickupEnabled && <StatusBadge tone="success">Local pickup</StatusBadge>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </AdminPage>
  );
});
