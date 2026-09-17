import Link from "next/link";
import { MapPin } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listLocations } from "@/server/modules/inventory";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { TransferForm } from "./transfer-form";

export const metadata = { title: "Add transfer" };

/** Every action on this screen is a write, so it gates on write (the Phase 5 review precedent). */
export default suspended(async function NewTransferPage({ params }: PageProps<"/store/[handle]/products/transfers/new">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { products: ["write"] });
  const locations = await listLocations(store.id, { activeOnly: true });

  // the single-location case, which is most new stores: a transfer needs somewhere to send stock to
  if (locations.length < 2) {
    return (
      <AdminPage title="Add transfer" backHref={`/store/${handle}/products/transfers`}>
        <Card padded={false}>
          <EmptyState
            heading="Transfers need two locations"
            image={
              <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                <MapPin className="size-6 text-[var(--p-text-subdued)]" aria-hidden />
              </span>
            }
            action={
              <Button asChild>
                <Link href={`/store/${handle}/settings/locations`}>Add a location</Link>
              </Button>
            }
          >
            Stock moves between two of your own active locations. This store has {locations.length === 1 ? "only one" : "none"}.
          </EmptyState>
        </Card>
      </AdminPage>
    );
  }

  return (
    <TransferForm
      handle={handle}
      currency={store.currencyCode}
      locations={locations.map((l) => ({ id: l.id, name: l.name }))}
      transferId={null}
      initial={{ originLocationId: locations[0].id, destinationLocationId: "", referenceName: "", expectedArrivalOn: "", note: "", lines: [] }}
    />
  );
});
