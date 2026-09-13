/**
 * E2E helper: finds a stocked product in the demo store and creates a fresh 10% product
 * discount code. Run with: pnpm exec tsx --conditions=react-server tests/support/checkout-fixture.ts
 * Prints one JSON line { storeId, productHandle, unitPrice, code }.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const { db } = await import("../../src/server/db");
  const { saveDiscount } = await import("../../src/server/modules/discounts");
  const org = await db.organization.findUniqueOrThrow({ where: { slug: "demo" }, select: { id: true } });
  const variant = await db.productVariant.findFirst({
    where: {
      storeId: org.id,
      price: { gt: 0, lt: 4000 },
      product: { status: "ACTIVE", publishedAt: { not: null }, variants: { every: { price: { gt: 0 } } } },
      inventoryItem: { tracked: true, requiresShipping: true, inventoryLevels: { some: { available: { gte: 5 } } } },
    },
    orderBy: [{ createdAt: "asc" }, { position: "asc" }],
    include: { product: { select: { handle: true } } },
  });
  if (!variant) throw new Error("No stocked product in the demo store");
  const code = `E2E${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  await saveDiscount(org.id, null, { kind: "AMOUNT_OFF_PRODUCTS", method: "CODE", code, valueType: "PERCENTAGE", percentageBps: 1000, startsAt: new Date(Date.now() - 60_000) });
  process.stdout.write(`${JSON.stringify({ storeId: org.id, productHandle: variant.product.handle, unitPrice: variant.price, code })}\n`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
