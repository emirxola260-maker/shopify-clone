import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

/**
 * The Stripe webhook route (docs/PLAN.md Appendix C): real signature verification with a test
 * secret, one StripeWebhookEvent row per event id, idempotent dispatch, and 500 + FAILED on a
 * processing error so Stripe retries. Stripe API calls go to the in-memory fake.
 */

vi.mock("@/server/payments/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/payments/stripe")>();
  const { fakeStripe } = await import("../support/fake-stripe");
  return { ...actual, getStripe: () => fakeStripe };
});
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

import { db } from "@/server/db";
import { saveProduct } from "@/server/modules/products";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { beginCardPayment, setContact, setShippingAddress } from "@/server/modules/checkout";
import { POST } from "@/app/api/stripe/webhook/route";
import type { ProductInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import * as fake from "../support/fake-stripe";

const SECRET = "whsec_test_integration_secret";
const signer = new Stripe("sk_test_signer_only");
let ctx: Awaited<ReturnType<typeof createTestStore>>;
const eventIds: string[] = [];

beforeAll(async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  ctx = await createTestStore("Webhooks");
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "STRIPE", handle: "stripe", name: "Stripe" } });
});

afterAll(async () => {
  await db.stripeWebhookEvent.deleteMany({ where: { id: { in: eventIds } } });
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
  vi.unstubAllEnvs();
});

function event(type: string, object: object) {
  const id = `evt_test_${Date.now().toString(36)}_${eventIds.length}`;
  eventIds.push(id);
  return { id, object: "event", type, livemode: false, api_version: "2025-09-30", created: Math.floor(Date.now() / 1000), data: { object } };
}

function deliver(evt: object, opts: { badSignature?: boolean } = {}) {
  const payload = JSON.stringify(evt);
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: opts.badSignature ? "whsec_wrong" : SECRET });
  return POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload }));
}

const row = (id: string) => db.stripeWebhookEvent.findUnique({ where: { id } });

async function paidCart() {
  const product: ProductInput = {
    title: "Webhook Tee",
    handle: "",
    descriptionHtml: "",
    status: "ACTIVE",
    vendor: "Acme",
    productType: "",
    tags: [],
    seoTitle: null,
    seoDescription: null,
    templateSuffix: null,
    options: [],
    variants: [
      { optionValues: [], price: 2500, compareAtPrice: null, unitCost: null, sku: null, barcode: null, taxable: true, inventoryPolicy: "DENY", tracked: true, requiresShipping: true, weightGrams: 200, weightUnit: "GRAMS", mediaFileId: null, inventory: [{ locationId: ctx.location.id, available: 5 }] },
    ],
    mediaFileIds: [],
    collectionIds: [],
  };
  const { id } = await saveProduct(ctx.store.id, null, product);
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  const variant = await db.productVariant.findFirstOrThrow({ where: { productId: id } });
  const cart = await db.cart.create({ data: { storeId: ctx.store.id, currencyCode: "USD" } });
  await db.cartLine.create({ data: { storeId: ctx.store.id, cartId: cart.id, variantId: variant.id, quantity: 1 } });
  await setContact(ctx.store.id, cart.id, { email: "hook@example.com", acceptsMarketing: false });
  await setShippingAddress(ctx.store.id, cart.id, { firstName: "Hook", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null });
  const { paymentIntentId } = await beginCardPayment(ctx.store.id, cart.id);
  return { cartId: cart.id, paymentIntentId };
}

describe("POST /api/stripe/webhook", () => {
  it("rejects a payload with a bad signature and records nothing", async () => {
    const evt = event("payment_intent.succeeded", { id: "pi_nope", metadata: {} });
    const res = await deliver(evt, { badSignature: true });
    expect(res.status).toBe(400);
    expect(await row(evt.id)).toBeNull();
  });

  it("records an unrelated event once as ignored and answers redeliveries as duplicates", async () => {
    const evt = event("customer.created", { id: "cus_1", object: "customer", metadata: {} });
    const first = await deliver(evt);
    expect(first.status).toBe(200);
    expect(await row(evt.id)).toMatchObject({ status: "IGNORED", type: "customer.created", attempts: 1 });
    const again = await deliver(evt);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect((await row(evt.id))!.attempts).toBe(1);
  });

  it("places the order for a succeeded payment exactly once", async () => {
    const { cartId, paymentIntentId } = await paidCart();
    const pi = fake.succeed(paymentIntentId);
    const evt = event("payment_intent.succeeded", pi);

    const res = await deliver(evt);
    expect(res.status).toBe(200);
    const order = await db.order.findUniqueOrThrow({ where: { cartId }, include: { transactions: true } });
    expect(order.financialStatus).toBe("PAID");
    expect(await row(evt.id)).toMatchObject({ status: "PROCESSED", orderId: order.id, storeId: ctx.store.id });

    // Stripe sends the same event again, and a second event for the same payment arrives too
    expect((await deliver(evt)).status).toBe(200);
    const other = event("payment_intent.succeeded", pi);
    expect((await deliver(other)).status).toBe(200);
    expect(await row(other.id)).toMatchObject({ status: "PROCESSED", orderId: order.id });
    expect(await db.order.count({ where: { cartId } })).toBe(1);
    expect(await db.orderTransaction.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("answers 500 and keeps the event for a retry when processing fails", async () => {
    // a cart that claims this payment but has no frozen price: the order can't be written
    const cart = await db.cart.create({ data: { storeId: ctx.store.id, currencyCode: "USD", stripePaymentIntentId: `pi_orphan_${Date.now()}` } });
    const pi = await fake.fakeStripe.paymentIntents.create({ amount: 1000, currency: "usd", capture_method: "automatic", metadata: { storeId: ctx.store.id, cartId: cart.id } });
    await db.cart.update({ where: { id: cart.id }, data: { stripePaymentIntentId: pi.id } });
    const evt = event("payment_intent.succeeded", fake.succeed(pi.id));

    const res = await deliver(evt);
    expect(res.status).toBe(500);
    expect(await row(evt.id)).toMatchObject({ status: "FAILED", attempts: 1 });
    expect((await row(evt.id))!.error).toMatch(/no pricing snapshot/);
    // a redelivery is processed again rather than skipped
    expect((await deliver(evt)).status).toBe(500);
    expect((await row(evt.id))!.attempts).toBe(2);
  });
});
