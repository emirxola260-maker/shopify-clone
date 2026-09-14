/**
 * Dev/test helper: place an order in a store through the real order writer (placeOrder).
 *
 *   pnpm tsx --conditions=react-server scripts/create-test-order.ts '{"handle":"demo","payment":"manual","quantity":2}'
 *
 * Options (all optional): handle (default "demo"), payment "manual" | "paid" (default "manual"),
 * lines (number of different variants, default 2), quantity (per line, default 1),
 * email (default "buyer@example.com"), shipping (default true, a $5.00 "Standard" rate).
 * Picks active products with tracked stock. Prints one JSON line: { orderId, name, statusPageToken, totalPrice }.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

type Args = { handle?: string; payment?: "manual" | "paid"; lines?: number; quantity?: number; email?: string; shipping?: boolean };

async function main() {
  const args = JSON.parse(process.argv[2] ?? "{}") as Args;
  const { db } = await import("../src/server/db");
  const { placeOrder } = await import("../src/server/modules/orders/place");
  const { setAvailable } = await import("../src/server/modules/inventory");
  const handle = args.handle ?? "demo";
  const quantity = args.quantity ?? 1;
  const org = await db.organization.findUnique({ where: { slug: handle }, select: { id: true } });
  if (!org) throw new Error(`No store with handle ${handle}`);
  const store = await db.store.findUniqueOrThrow({ where: { id: org.id } });

  const variants = await db.productVariant.findMany({
    where: {
      storeId: store.id,
      price: { gt: 0 },
      product: { status: "ACTIVE" },
      inventoryItem: { tracked: true, inventoryLevels: { some: { available: { gte: quantity } } } },
    },
    include: { product: { select: { id: true, title: true, vendor: true } }, inventoryItem: true },
    orderBy: [{ createdAt: "asc" }, { position: "asc" }],
    take: args.lines ?? 2,
  });
  if (!variants.length) throw new Error("No stocked, active variants to order");

  const address = { firstName: "Test", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: "United States", countryCode: "US", zip: "62701", phone: null };
  const shipping = args.shipping === false ? null : { title: "Standard", code: "standard", handle: null, deliveryMethodType: "SHIPPING" as const, pickupLocationId: null, originalPrice: 500, discountedPrice: 500 };

  const placed = await db.$transaction(
    async (tx) => {
      // test runs keep committing demo stock: top it up so parallel runs never fight over the last unit
      for (const v of variants) {
        const [top] = await tx.inventoryLevel.findMany({ where: { inventoryItemId: v.inventoryItemId }, orderBy: { available: "desc" }, take: 1 });
        if (top && top.available < 50) await setAvailable(tx, { storeId: store.id, inventoryItemId: v.inventoryItemId, locationId: top.locationId, available: 100 });
      }
      return placeOrder(tx, {
        storeId: store.id,
        currencyCode: store.currencyCode,
        taxesIncluded: store.taxesIncluded,
        taxExempt: false,
        email: args.email ?? "buyer@example.com",
        phone: null,
        acceptsMarketing: false,
        shippingAddress: address,
        billingAddress: address,
        lines: variants.map((v) => ({
          key: v.id,
          variantId: v.id,
          productId: v.product.id,
          title: v.product.title,
          variantTitle: v.title === "Default Title" ? null : v.title,
          sku: v.sku,
          vendor: v.product.vendor,
          imageUrl: null,
          quantity,
          unitPrice: v.price,
          discountedTotal: v.price * quantity,
          taxable: v.taxable,
          requiresShipping: v.inventoryItem.requiresShipping,
          weightGrams: v.inventoryItem.weightGrams,
          inventoryItemId: v.inventoryItemId,
          tracked: v.inventoryItem.tracked,
          inventoryPolicy: v.inventoryPolicy,
        })),
        applications: [],
        allocations: [],
        shipping,
        taxLines: [],
        payment: args.payment === "paid" ? { kind: "paid", gatewayName: "Manual" } : { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
        sourceName: "web",
        paymentTaken: false,
      });
    },
    { timeout: 60_000 },
  );
  process.stdout.write(`${JSON.stringify(placed)}\n`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
