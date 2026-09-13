import { requireStoreOrRedirect } from "@/server/session";
import { listInventoryRows, listLocations } from "@/server/modules/inventory";
import { AdminPage } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { InventoryTable } from "./inventory-table";

export const metadata = { title: "Inventory" };

export default suspended(async function InventoryPage({ params, searchParams }: PageProps<"/store/[handle]/products/inventory">) {
  const { handle } = await params;
  const sp = await searchParams;
  const { store } = await requireStoreOrRedirect(handle, { products: ["read"] });
  const locations = await listLocations(store.id, { activeOnly: true });
  const locationId = typeof sp.location === "string" && locations.some((l) => l.id === sp.location) ? sp.location : locations[0]?.id;
  const q = typeof sp.q === "string" ? sp.q : "";
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const { rows, total } = locationId ? await listInventoryRows(store.id, locationId, { q, take: 50, skip: (page - 1) * 50 }) : { rows: [], total: 0 };
  return (
    <AdminPage title="Inventory">
      <InventoryTable key={`${locationId}-${q}-${page}`} handle={handle} locations={locations.map((l) => ({ id: l.id, name: l.name }))} locationId={locationId ?? ""} rows={rows} total={total} page={page} q={q} />
    </AdminPage>
  );
});
