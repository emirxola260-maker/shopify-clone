/**
 * E2E helper: delete demo-store products and collections a spec created, by handle prefix, through
 * the catalog services (variants, inventory items and media go with them).
 * Run with: pnpm exec tsx --conditions=react-server tests/support/cleanup-demo.ts '{"products":["e2e-jacket-"],"collections":["e2e-tagged-"]}'
 * Prints one JSON line { products, collections } with the numbers deleted.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const input = JSON.parse(process.argv[2] ?? "{}") as { handle?: string; products?: string[]; collections?: string[] };
  const prefixes = (xs: string[] | undefined) => (xs ?? []).filter((p) => /^e2e-[a-z0-9-]+$/.test(p));
  const { db } = await import("../../src/server/db");
  const { deleteProducts } = await import("../../src/server/modules/products");
  const { deleteCollections } = await import("../../src/server/modules/collections");
  const org = await db.organization.findUniqueOrThrow({ where: { slug: input.handle ?? "demo" }, select: { id: true } });
  const productIds = (
    await Promise.all(prefixes(input.products).map((p) => db.product.findMany({ where: { storeId: org.id, handle: { startsWith: p } }, select: { id: true } })))
  ).flat().map((r) => r.id);
  const collectionIds = (
    await Promise.all(prefixes(input.collections).map((p) => db.collection.findMany({ where: { storeId: org.id, handle: { startsWith: p } }, select: { id: true } })))
  ).flat().map((r) => r.id);
  if (productIds.length) await deleteProducts(org.id, productIds, null);
  if (collectionIds.length) await deleteCollections(org.id, collectionIds, null);
  process.stdout.write(`${JSON.stringify({ products: productIds.length, collections: collectionIds.length })}\n`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
