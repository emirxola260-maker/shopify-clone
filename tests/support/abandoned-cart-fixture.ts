/**
 * E2E helper for abandoned checkouts (tests/e2e/orders-list.spec.ts).
 *
 * Create an abandoned checkout in a store: a Cart with an email, a shipping address,
 * checkoutStartedAt two hours ago and one CartLine for one of the store's variants.
 *
 *   pnpm exec tsx --conditions=react-server tests/support/abandoned-cart-fixture.ts '{"handle":"demo","email":"shopper@example.com"}'
 *   → {"cartId":"…","recoveryToken":"…","email":"…","productTitle":"…","variantTitle":"…","unitPrice":1234,"quantity":2,"shipping":500,"totalAmount":2968}
 *
 * Inspect one afterwards (recovery state + queued recovery emails):
 *
 *   pnpm exec tsx --conditions=react-server tests/support/abandoned-cart-fixture.ts '{"inspect":"<cartId>"}'
 *   → {"status":"ACTIVE","recoveryEmailState":"SENT","recoveryEmailSentAt":"…","emailJobs":1}
 *
 * Expire one (the shopper's checkout timed out while staff had it open):
 *
 *   pnpm exec tsx --conditions=react-server tests/support/abandoned-cart-fixture.ts '{"expire":"<cartId>"}'
 *   → {"status":"EXPIRED"}
 *
 * Prints exactly one JSON line on stdout.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

type Args = { handle?: string; email?: string; quantity?: number; firstName?: string; lastName?: string; inspect?: string; expire?: string };

async function main() {
  const args = JSON.parse(process.argv[2] ?? "{}") as Args;
  const { db } = await import("../../src/server/db");
  const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  try {
    if (args.inspect) {
      const cart = await db.cart.findUniqueOrThrow({ where: { id: args.inspect }, select: { status: true, recoveryEmailState: true, recoveryEmailSentAt: true } });
      const emailJobs = await db.job.count({ where: { type: "SEND_EMAIL", payload: { path: ["cartId"], equals: args.inspect } } });
      return print({ ...cart, emailJobs });
    }
    if (args.expire) {
      const cart = await db.cart.update({ where: { id: args.expire }, data: { status: "EXPIRED", expiresAt: new Date() }, select: { status: true } });
      return print(cart);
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
    const now = Date.now();
    const startedAt = new Date(now - 2 * 60 * 60 * 1000);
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
        createdAt: startedAt,
        // The shopper was still browsing a moment ago: keeps the scheduled abandoned-checkout scan
        // (which waits at least an hour after the last activity) from emailing this cart mid-test.
        lastActivityAt: new Date(now),
        lines: { create: [{ storeId: store.id, variantId: variant.id, quantity }] },
      },
    });
    print({
      cartId: cart.id,
      recoveryToken: cart.recoveryToken,
      email,
      productTitle: variant.product.title,
      variantTitle: variant.title,
      unitPrice: variant.price,
      quantity,
      shipping,
      totalAmount: cart.totalAmount,
      currency: cart.currencyCode,
    });
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
