import "server-only";
import { db } from "@/server/db";
import { listLocations } from "@/server/modules/inventory";
import { getProductFacets } from "@/server/modules/products";
import { storefrontUrl } from "@/lib/hosts";

/** Shared data the product editor needs besides the product itself. */
export async function loadEditorContext(storeId: string, handle: string) {
  const [locations, facets, collections] = await Promise.all([
    listLocations(storeId, { activeOnly: true }),
    getProductFacets(storeId),
    db.collection.findMany({ where: { storeId }, select: { id: true, title: true, type: true }, orderBy: { title: "asc" } }),
  ]);
  return {
    locations: locations.map((l) => ({ id: l.id, name: l.name })),
    facets,
    collections,
    storefrontUrl: storefrontUrl(handle),
  };
}
