import { predictiveSearch } from "@/server/storefront/queries";

/** Predictive search for the storefront header (public, read-only). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const storeId = url.searchParams.get("store") ?? "";
  const q = (url.searchParams.get("q") ?? "").slice(0, 100);
  if (!/^[0-9a-f-]{36}$/i.test(storeId) && !/^[A-Za-z0-9_-]{8,64}$/.test(storeId)) return Response.json({ products: [], collections: [] });
  const result = await predictiveSearch(storeId, q);
  return Response.json({
    products: result.products.map((p) => ({ id: p.id, title: p.title, handle: p.handle, price: p.price, image: p.image })),
    collections: result.collections,
  });
}
