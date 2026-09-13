/**
 * E2E helper for abandoned checkouts (tests/e2e/orders-list.spec.ts).
 *
 * Create an abandoned checkout in a store: a Cart with an email, a shipping address,
 * checkoutStartedAt two hours ago and one CartLine for one of the store's variants.
 *
 *   pnpm exec tsx --conditions=react-server tests/support/abandoned-cart-fixture.ts '{"handle":"demo","email":"shopper@example.com"}'
 *   → {"cartId":"…","recoveryToken":"…","email":"…","productTitle":"…","quantity":2,"totalAmount":1234}
 *
 * Inspect one afterwards (recovery state + queued recovery emails):
 *
 *   pnpm exec tsx --conditions=react-server tests/support/abandoned-cart-fixture.ts '{"inspect":"<cartId>"}'
 *   → {"recoveryEmailState":"SENT","recoveryEmailSentAt":"…","emailJobs":1}
 *
 * Prints exactly one JSON line on stdout.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

type Args = { handle?: string; email?: string; quantity?: number; firstName?: string; lastName?: string; inspect?: string };

async function main() {
  const args = JSON.parse(process.argv[2] ?? "{}") as Args;
  const { db } = await import("../../src/server/db");
  try {
    if (args.inspect) {
      const cart = await db.cart.findUniqueOrThrow({ where: { id: args.inspect }, select: { recoveryEmailState: true, recoveryEmailSentAt: true } });
      const emailJobs = await db.job.count({ where: { type: "SEND_EMAIL", payload: { path: ["cartId"], equals: args.inspect } } });
      process.stdout.write(`${JSON.stringify({ ...cart, emailJobs })}\n`);
      return;
    }

    const handle = args.handle ?? "demo";
    const quantity = args.quantity ?? 2;
    const org = await db.organization.findUnique({ where: { slug: handle }, select: { id: true } });
    if (!org) throw new Error(`No store with handle ${handle}`);
    const store = await db.store.findUniqueOrThrow({ where: { id: org.id } });
    const variant = await db.productVariant.findFirst({
      where: { storeId: store.id, price: { gt: 0 }, product: { status: "ACTIVE" } },
      include: { product: { select: { title: true } } },
      orderBy: [{ createdAt: "asc" }, { position: "asc" }],
    });
    if (!variant) throw new Error("No active variant to put in the cart");

    const email = args.email ?? `shopper-${Date.now().toString(36)}@example.com`;
    const address = await db.mailingAddress.create({
      data: {
        storeId: store.id,
        firstName: args.firstName ?? "Casey",
        lastName: args.lastName ?? "Shopper",
        address1: "42 Market Street",
        city: "Portland",
        province: "Oregon",
        provinceCode: "OR",
        country: "United States",
        countryCode: "US",
        zip: "97205",
      },
    });
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const subtotal = variant.price * quantity;
    const shipping = 500;
    const cart = await db.cart.create({
      data: {
        storeId: store.id,
        email,
        currencyCode: store.currencyCode,
        countryCode: "US",
        shippingAddressId: address.id,
        billingAddressId: address.id,
        selectedDeliveryMethodType: "SHIPPING",
        selectedDeliveryTitle: "Standard",
        selectedDeliveryPrice: shipping,
        subtotalAmount: subtotal,
        totalShippingAmount: shipping,
        totalAmount: subtotal + shipping,
        checkoutStartedAt: startedAt,
        lastActivityAt: startedAt,
        createdAt: startedAt,
        lines: { create: [{ storeId: store.id, variantId: variant.id, quantity }] },
      },
    });
    process.stdout.write(
      `${JSON.stringify({ cartId: cart.id, recoveryToken: cart.recoveryToken, email, productTitle: variant.product.title, variantTitle: variant.title, quantity, totalAmount: cart.totalAmount })}\n`,
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
