import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Checkout service end to end against the real database (docs/PLAN.md Appendix C):
 * buyer input → pricing → manual order placement, and the card path with a simulated Stripe
 * client (price freeze, stock holds, success, decline, webhook replay, stock gone after payment).
 */

vi.mock("@/server/payments/stripe", async () => {
  const { fakeStripe } = await import("../support/fake-stripe");
  return {
    stripeConfigured: () => true,
    stripeTestMode: () => true,
    getStripe: () => fakeStripe,
    constructWebhookEvent: () => {
      throw new Error("not used in these tests");
    },
  };
});
// checkout page loads trigger store-wide housekeeping; keep it out of the test database run
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { saveDiscount } from "@/server/modules/discounts";
import { ensureDefaultDeliveryProfile, syncDefaultProfileLocations } from "@/server/modules/shipping";
import { releaseCartReservations } from "@/server/modules/inventory/reservations";
import { holdGiftCardsForCart, issueGiftCard } from "@/server/modules/gift-cards";
import { addToCart, mergeCartsForCustomer, updateCartLine } from "@/server/modules/cart";
import { giftCardRecipientAttributes, giftCardRecipientFrom } from "@/server/modules/cart/attributes";
import {
  applyDiscountCode,
  beginCardPayment,
  completeWithManualPayment,
  finalizeCardPayment,
  getCheckoutView,
  handleStripeEvent,
  selectDelivery,
  setContact,
  setDeliveryMode,
  setShippingAddress,
  startCheckout,
  syncCheckoutCustomer,
} from "@/server/modules/checkout";
import { scheduleAbandonedCheckoutEmails } from "@/server/modules/checkout/maintenance";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import * as fake from "../support/fake-stripe";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let codId: string;
let stripeProviderId: string;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Checkout");
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  codId = (await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "MANUAL", handle: "cod", name: "Cash on Delivery (COD)", additionalDetails: "Pay the courier in cash." } })).id;
  stripeProviderId = (await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "STRIPE", handle: "stripe", name: "Stripe" } })).id;
  await db.taxRate.create({ data: { storeId: ctx.store.id, countryCode: "US", provinceCode: null, title: "Sales tax", ratePpm: 50_000 } });
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
});

// ───────────── builders ─────────────

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "DENY",
  tracked: true,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Item",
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
  variants: [variantInput()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

async function makeVariant(title: string, opts: { price?: number; available?: number } = {}) {
  const { id } = await saveProduct(ctx.store.id, null, productInput({ title, variants: [variantInput({ price: opts.price ?? 2500, inventory: [{ locationId: ctx.location.id, available: opts.available ?? 10 }] })] }));
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

async function makeCart(lines: { variantId: string; quantity: number }[]) {
  const cart = await db.cart.create({ data: { storeId: ctx.store.id, currencyCode: "USD" } });
  for (const l of lines) await db.cartLine.create({ data: { storeId: ctx.store.id, cartId: cart.id, variantId: l.variantId, quantity: l.quantity } });
  return cart.id;
}

const address = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Market St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null };

/** A cart with contact and shipping address filled in (Standard shipping is preselected). */
async function readyCart(lines: { variantId: string; quantity: number }[], email = "buyer@example.com") {
  const cartId = await makeCart(lines);
  await setContact(ctx.store.id, cartId, { email, acceptsMarketing: false });
  await setShippingAddress(ctx.store.id, cartId, address);
  return cartId;
}

async function makeCode(percentageBps: number, over: Record<string, unknown> = {}) {
  const code = `T${Math.random().toString(36).slice(2, 9).toUpperCase()}`;
  await saveDiscount(ctx.store.id, null, { kind: "AMOUNT_OFF_PRODUCTS", method: "CODE", code, valueType: "PERCENTAGE", percentageBps, startsAt: new Date(Date.now() - 60_000), ...over });
  return code;
}

const level = (inventoryItemId: string) =>
  db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId, locationId: ctx.location.id } }, select: { available: true, reserved: true, committed: true } });

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

// ───────────── manual payments ─────────────

describe("manual checkout", () => {
  it("prices the cart, applies a code and places a Cash on Delivery order", async () => {
    const v = await makeVariant("Linen Shirt", { price: 2000, available: 10 });
    const cartId = await makeCart([{ variantId: v.id, quantity: 2 }]);
    await startCheckout(storeId(), cartId);
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).checkoutStartedAt).not.toBeNull();

    let view = (await getCheckoutView(storeId(), cartId))!;
    // before an address, taxes are estimated from the store's country
    expect(view.totals).toMatchObject({ subtotal: 4000, lineDiscounts: 0, shipping: null, tax: 200, total: 4200 });
    expect(view.paymentMethods.map((m) => m.name)).toEqual(expect.arrayContaining(["Cash on Delivery (COD)", "Credit card"]));
    expect(view.problems).toEqual([]);

    await setContact(storeId(), cartId, { email: "Ada@Example.com", acceptsMarketing: true });
    await setShippingAddress(storeId(), cartId, address);
    view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.email).toBe("ada@example.com");
    expect(view.shippingAddress?.country).toBe("United States");
    // $40.00 is under the free-shipping threshold of the default profile
    expect(view.deliveryOptions.map((o) => [o.title, o.price])).toEqual([["Standard", 500]]);
    expect(view.selectedDeliveryHandle).toBe(view.deliveryOptions[0].handle);
    expect(view.totals).toMatchObject({ shipping: 500, tax: 200, total: 4700 });

    expect(await userError(applyDiscountCode(storeId(), cartId, "not-a-real-code"))).toBe("Enter a valid discount code or gift card");
    const code = await makeCode(1000);
    await applyDiscountCode(storeId(), cartId, `  ${code.toLowerCase()} `);
    view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.discountCodes).toEqual([{ code, applicable: true, reason: null }]);
    expect(view.totals).toMatchObject({ subtotal: 4000, lineDiscounts: 400, orderDiscount: 0, shipping: 500, tax: 180, total: 4280 });

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({
      where: { statusPageToken: orderToken },
      include: { discountApplications: true, taxLines: true, shippingLines: true, transactions: true, lineItems: true, customer: true },
    });
    expect(order).toMatchObject({ email: "ada@example.com", financialStatus: "PENDING", totalLineItemsPrice: 4000, totalDiscounts: 400, subtotalPrice: 3600, totalShippingPrice: 500, totalTax: 180, totalPrice: 4280, totalOutstanding: 4280, customerAcceptsMarketing: true, cartId });
    expect(order.discountApplications.map((a) => [a.type, a.code, a.totalAllocated])).toEqual([["DISCOUNT_CODE", code, 400]]);
    expect(order.lineItems.map((l) => [l.quantity, l.discountedTotal, l.totalDiscount])).toEqual([[2, 3600, 400]]);
    expect(order.taxLines.reduce((s, t) => s + t.price, 0)).toBe(180);
    expect(order.shippingLines.map((s) => [s.title, s.discountedPrice])).toEqual([["Standard", 500]]);
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount, t.formattedGateway])).toEqual([["SALE", "PENDING", 4280, "Cash on Delivery (COD)"]]);
    expect(order.customer?.emailMarketingState).toBe("SUBSCRIBED");
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).status).toBe("COMPLETED");
    expect(await level(v.inventoryItemId)).toEqual({ available: 8, reserved: 0, committed: 2 });
    expect((await db.discountRedeemCode.findFirstOrThrow({ where: { code } })).usageCount).toBe(1);

    // a double-submitted "Complete order" returns the same order, and the checkout is gone
    expect((await completeWithManualPayment(storeId(), cartId, codId)).orderToken).toBe(orderToken);
    expect(await db.order.count({ where: { cartId } })).toBe(1);
    expect(await getCheckoutView(storeId(), cartId)).toBeNull();
  });

  it("refuses to place the order when there isn't enough stock", async () => {
    const v = await makeVariant("Last One", { available: 1 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 2 }]);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.problems).toEqual(["Last One doesn't have enough stock for the quantity in your cart."]);
    expect(view.lines[0].available).toBe(false);
    expect(await userError(completeWithManualPayment(storeId(), cartId, codId))).toMatch(/enough stock/);
    expect(await db.order.count({ where: { cartId } })).toBe(0);
    expect(await level(v.inventoryItemId)).toEqual({ available: 1, reserved: 0, committed: 0 });
  });

  it("explains why a code doesn't apply and doesn't save it", async () => {
    const v = await makeVariant("Socks", { price: 900 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const code = await makeCode(2000, { minimumRequirementType: "SUBTOTAL", minimumSubtotal: 10_000 });
    expect(await userError(applyDiscountCode(storeId(), cartId, code))).toBe("Your cart doesn't meet the minimum purchase for this code");
    expect((await getCheckoutView(storeId(), cartId))!.discountCodes).toEqual([]);
  });

  it("needs a payment method that belongs to the store", async () => {
    const v = await makeVariant("Mug", { price: 1500 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    expect(await userError(completeWithManualPayment(storeId(), cartId, stripeProviderId))).toBe("Choose a payment method");
    expect(await userError(completeWithManualPayment(storeId(), cartId, "free"))).toBe("Choose a payment method");
  });
});

describe("local pickup", () => {
  it("offers the pickup location, taxes at its address and places a pickup order", async () => {
    await db.location.update({ where: { id: ctx.location.id }, data: { localPickupEnabled: true, localPickupInstructions: "Ring the bell at the back door.", address1: "5 Depot Rd", city: "Springfield", provinceCode: "IL", zip: "62702" } });
    try {
      const v = await makeVariant("Planter", { price: 3200, available: 4 });
      const cartId = await makeCart([{ variantId: v.id, quantity: 1 }]);
      await setContact(storeId(), cartId, { email: "pickup@example.com", acceptsMarketing: false });
      let view = (await getCheckoutView(storeId(), cartId))!;
      expect(view.pickupAvailable).toBe(true);

      await setDeliveryMode(storeId(), cartId, "PICKUP");
      view = (await getCheckoutView(storeId(), cartId))!;
      expect(view.deliveryMode).toBe("PICKUP");
      expect(view.deliveryOptions.map((o) => [o.type, o.price, o.pickupLocationId])).toEqual([["PICK_UP", 0, ctx.location.id]]);
      // the only location is preselected; pickup is free and no shipping address is needed
      expect(view.selectedDeliveryHandle).toBe(view.deliveryOptions[0].handle);
      expect(view.totals).toMatchObject({ shipping: 0, tax: 160, total: 3360 });
      await selectDelivery(storeId(), cartId, view.deliveryOptions[0].handle);

      const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
      const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { shippingLines: true, fulfillmentOrders: true } });
      expect(order.shippingAddressId).toBeNull();
      expect(order.shippingLines.map((s) => [s.deliveryMethodType, s.pickupLocationId, s.discountedPrice])).toEqual([["PICK_UP", ctx.location.id, 0]]);
      expect(order.fulfillmentOrders.map((fo) => [fo.deliveryMethodType, fo.assignedLocationId])).toEqual([["PICK_UP", ctx.location.id]]);
      expect(order.totalPrice).toBe(3360);
    } finally {
      await db.location.update({ where: { id: ctx.location.id }, data: { localPickupEnabled: false } });
    }
  });
});

// ───────────── card payments (Stripe simulated) ─────────────

describe("card checkout", () => {
  it("freezes the price, holds stock and places a paid order once the card is charged", async () => {
    const v = await makeVariant("Wool Hat", { price: 3000, available: 5 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }], "hat@example.com");

    const { clientSecret, paymentIntentId } = await beginCardPayment(storeId(), cartId);
    expect(clientSecret).toBe(`${paymentIntentId}_secret`);
    const intent = fake.intents.get(paymentIntentId)!;
    // 30.00 + 5.00 shipping + 5% tax on the item
    expect(intent.amount).toBe(3650);
    expect(intent.metadata).toMatchObject({ storeId: storeId(), cartId });
    let cart = await db.cart.findUniqueOrThrow({ where: { id: cartId } });
    expect(cart.pricingHash).toBe(intent.metadata.pricingHash);
    expect(cart.stripePaymentIntentId).toBe(paymentIntentId);
    expect(await level(v.inventoryItemId)).toEqual({ available: 4, reserved: 1, committed: 0 });

    // a change during payment cancels the open intent (it is never re-priced in place) and gives the
    // hold back; paying needs a fresh intent for the new price
    const firstHash = cart.pricingHash;
    await setContact(storeId(), cartId, { email: "hat@example.com", acceptsMarketing: true });
    expect(fake.intents.get(paymentIntentId)!.status).toBe("canceled");
    expect(await level(v.inventoryItemId)).toEqual({ available: 5, reserved: 0, committed: 0 });
    const second = await beginCardPayment(storeId(), cartId);
    expect(second.paymentIntentId).not.toBe(paymentIntentId);
    cart = await db.cart.findUniqueOrThrow({ where: { id: cartId } });
    expect(cart.pricingHash).not.toBe(firstHash);
    expect(cart.stripePaymentIntentId).toBe(second.paymentIntentId);
    expect(fake.intents.get(second.paymentIntentId)!.metadata.pricingHash).toBe(cart.pricingHash);
    expect(await level(v.inventoryItemId)).toEqual({ available: 4, reserved: 1, committed: 0 });
    // asking again without a change reuses the same intent
    expect((await beginCardPayment(storeId(), cartId)).paymentIntentId).toBe(second.paymentIntentId);
    const pid = second.paymentIntentId;

    fake.succeed(pid);
    const { orderToken, pending } = await finalizeCardPayment(storeId(), cartId, pid);
    expect(pending).toBe(false);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { transactions: true } });
    expect(order).toMatchObject({ financialStatus: "PAID", totalPrice: 3650, totalOutstanding: 0, customerAcceptsMarketing: true, test: true });
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount, t.gateway, t.formattedGateway, t.stripeChargeId])).toEqual([["SALE", "SUCCESS", 3650, "stripe", "Visa •••• 4242", `ch_${pid}`]]);
    expect(await level(v.inventoryItemId)).toEqual({ available: 4, reserved: 0, committed: 1 });
    expect(await db.inventoryReservation.count({ where: { cartId, consumedAt: null, releasedAt: null } })).toBe(0);

    // the webhook for the same payment (and a second redirect) change nothing
    const outcome = await handleStripeEvent({ id: "evt_1", type: "payment_intent.succeeded", data: { object: fake.intents.get(pid) } } as never);
    expect(outcome).toMatchObject({ status: "PROCESSED", orderId: order.id });
    expect((await finalizeCardPayment(storeId(), cartId, pid)).orderToken).toBe(orderToken);
    // the first, cancelled intent's webhook doesn't touch the order or its stock
    expect(await handleStripeEvent({ id: "evt_2", type: "payment_intent.canceled", data: { object: fake.intents.get(paymentIntentId) } } as never)).toMatchObject({ status: "IGNORED" });
    expect(await db.order.count({ where: { cartId } })).toBe(1);
    expect(await db.orderTransaction.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("only authorizes when the store captures payments manually", async () => {
    await db.paymentProvider.update({ where: { id: stripeProviderId }, data: { captureMethod: "MANUAL" } });
    try {
      const v = await makeVariant("Leather Belt", { price: 4000 });
      const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
      const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
      expect(fake.intents.get(paymentIntentId)!.capture_method).toBe("manual");
      fake.succeed(paymentIntentId);
      const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
      const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { transactions: true } });
      expect(order.financialStatus).toBe("AUTHORIZED");
      expect(order.transactions.map((t) => [t.kind, t.status, t.amount])).toEqual([["AUTHORIZATION", "SUCCESS", order.totalPrice]]);
      expect(order.transactions[0].authorizationExpiresAt).not.toBeNull();
    } finally {
      await db.paymentProvider.update({ where: { id: stripeProviderId }, data: { captureMethod: "AUTOMATIC" } });
    }
  });

  it("a declined card keeps the hold for another try and says why", async () => {
    const v = await makeVariant("Scarf", { price: 2200, available: 3 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 2 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    expect(await level(v.inventoryItemId)).toEqual({ available: 1, reserved: 2, committed: 0 });
    fake.decline(paymentIntentId);
    expect(await userError(finalizeCardPayment(storeId(), cartId, paymentIntentId))).toBe("Your card was declined.");
    // the same intent can still be paid with another card: its stock stays held
    expect(await level(v.inventoryItemId)).toEqual({ available: 1, reserved: 2, committed: 0 });
    expect(await handleStripeEvent({ id: "evt_declined", type: "payment_intent.payment_failed", data: { object: fake.intents.get(paymentIntentId) } } as never)).toMatchObject({ status: "PROCESSED" });
    expect(await level(v.inventoryItemId)).toEqual({ available: 1, reserved: 2, committed: 0 });
    // changing the checkout gives it back
    await setContact(storeId(), cartId, { email: "buyer@example.com", acceptsMarketing: true });
    expect(await level(v.inventoryItemId)).toEqual({ available: 3, reserved: 0, committed: 0 });
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).status).toBe("ACTIVE");
    expect(await db.order.count({ where: { cartId } })).toBe(0);
  });

  it("won't finalize a payment that belongs to another checkout", async () => {
    const v = await makeVariant("Gloves", { price: 1800 });
    const a = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const b = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), a);
    fake.succeed(paymentIntentId);
    expect(await userError(finalizeCardPayment(storeId(), b, paymentIntentId))).toBe("This payment doesn't belong to your checkout");
    expect(await db.order.count({ where: { cartId: { in: [a, b] } } })).toBe(0);
  });

  it("keeps a paid order when the stock vanished, holding its fulfillment", async () => {
    const v = await makeVariant("Rare Print", { price: 5000, available: 1 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    // the hold lapsed and another buyer took the last unit before this payment completed
    await db.$transaction((tx) => releaseCartReservations(tx, storeId(), cartId));
    await db.inventoryLevel.update({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id } }, data: { available: 0 } });

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { fulfillmentOrders: { include: { holds: true } } } });
    expect(order.financialStatus).toBe("PAID");
    expect(order.fulfillmentOrders.map((fo) => [fo.status, fo.holds.map((h) => h.reason)])).toEqual([["ON_HOLD", ["INVENTORY_OUT_OF_STOCK"]]]);
    const critical = await db.event.findMany({ where: { subjectType: "ORDER", subjectId: order.id, criticalAlert: true } });
    expect(critical.length).toBeGreaterThan(0);
  });
});

// ───────────── housekeeping ─────────────

describe("abandoned checkouts", () => {
  it("queues one recovery email once the store's delay has passed", async () => {
    const v = await makeVariant("Candle", { price: 1200 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }], "later@example.com");
    const elevenHoursAgo = new Date(Date.now() - 11 * 3_600_000);
    await db.cart.update({ where: { id: cartId }, data: { checkoutStartedAt: elevenHoursAgo, lastActivityAt: elevenHoursAgo } });

    expect(await scheduleAbandonedCheckoutEmails(new Date(), { storeId: storeId() })).toBeGreaterThanOrEqual(1);
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).recoveryEmailState).toBe("SCHEDULED");
    expect(await db.job.count({ where: { uniqueKey: `abandoned-checkout:${cartId}` } })).toBe(1);

    // a second scan doesn't queue it again
    await scheduleAbandonedCheckoutEmails(new Date(), { storeId: storeId() });
    expect(await db.job.count({ where: { uniqueKey: `abandoned-checkout:${cartId}` } })).toBe(1);
    await db.job.deleteMany({ where: { uniqueKey: `abandoned-checkout:${cartId}` } });
  });
});

// ───────────── concurrency and cart changes during payment ─────────────

describe("card payment safety", () => {
  it("two buyers can't both hold the last unit", async () => {
    const v = await makeVariant("Single Vase", { price: 4000, available: 1 });
    const a = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const b = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const results = await Promise.allSettled([beginCardPayment(storeId(), a), beginCardPayment(storeId(), b)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect(failure.reason).toBeInstanceOf(UserError);
    expect((failure.reason as Error).message).toMatch(/enough stock/);
    expect(await level(v.inventoryItemId)).toEqual({ available: 0, reserved: 1, committed: 0 });
  });

  it("a cart change cancels the open payment, a new one charges the new price, and emptying the cart stops it", async () => {
    const v = await makeVariant("Canvas Tote", { price: 2000, available: 10 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    // 20.00 + 5.00 shipping + 5% tax
    expect(fake.intents.get(paymentIntentId)!.amount).toBe(2600);

    // the buyer's own hold doesn't block adding more of the same item
    await addToCart(storeId(), cartId, v.id, 1);
    expect(fake.intents.get(paymentIntentId)!.status).toBe("canceled");
    expect(await level(v.inventoryItemId)).toEqual({ available: 10, reserved: 0, committed: 0 });
    const next = await beginCardPayment(storeId(), cartId);
    expect(fake.intents.get(next.paymentIntentId)!.amount).toBe(4700);
    expect(await level(v.inventoryItemId)).toEqual({ available: 8, reserved: 2, committed: 0 });

    const lineId = (await db.cartLine.findFirstOrThrow({ where: { cartId } })).id;
    await updateCartLine(storeId(), cartId, lineId, 0);
    expect(fake.intents.get(next.paymentIntentId)!.status).toBe("canceled");
    expect(await level(v.inventoryItemId)).toEqual({ available: 10, reserved: 0, committed: 0 });
  });

  it("releasing a hold twice at the same time gives the stock back once", async () => {
    const v = await makeVariant("Glass Jar", { price: 900, available: 5 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 2 }]);
    await beginCardPayment(storeId(), cartId);
    expect(await level(v.inventoryItemId)).toEqual({ available: 3, reserved: 2, committed: 0 });
    await Promise.all([db.$transaction((tx) => releaseCartReservations(tx, storeId(), cartId)), db.$transaction((tx) => releaseCartReservations(tx, storeId(), cartId))]);
    expect(await level(v.inventoryItemId)).toEqual({ available: 5, reserved: 0, committed: 0 });
  });
});

describe("card and manual payments on one checkout", () => {
  it("completing with Cash on Delivery cancels an open card payment first", async () => {
    const v = await makeVariant("Linen Napkins", { price: 1600 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    expect(fake.intents.get(paymentIntentId)!.status).toBe("canceled");
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order.transactions.map((t) => [t.kind, t.status, t.gateway])).toEqual([["SALE", "PENDING", "manual"]]);
    expect(await level(v.inventoryItemId)).toEqual({ available: 9, reserved: 0, committed: 1 });
  });

  it("a card payment that already went through becomes the order instead of a second, manual one", async () => {
    const v = await makeVariant("Wool Throw", { price: 5400 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    fake.succeed(paymentIntentId);
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order.financialStatus).toBe("PAID");
    expect(order.transactions.map((t) => [t.kind, t.status, t.gateway])).toEqual([["SALE", "SUCCESS", "stripe"]]);
    expect(await db.order.count({ where: { cartId } })).toBe(1);
  });

  it("a second card payment for a checkout that is already an order is recorded and flagged, never dropped", async () => {
    const v = await makeVariant("Stoneware Bowl", { price: 2400 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken } });
    // a stray intent for the same checkout (e.g. a stale tab) that Stripe later reports as paid
    const stray = await fake.fakeStripe.paymentIntents.create({ amount: order.totalPrice, currency: "usd", capture_method: "automatic", metadata: { storeId: storeId(), cartId } });
    const outcome = await handleStripeEvent({ id: "evt_stray", type: "payment_intent.succeeded", data: { object: fake.succeed(stray.id) } } as never);
    expect(outcome).toMatchObject({ status: "PROCESSED", orderId: order.id });
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { transactions: true } });
    expect(after.transactions.map((t) => [t.kind, t.status, t.gateway]).sort()).toEqual([
      ["SALE", "PENDING", "manual"],
      ["SALE", "SUCCESS", "stripe"],
    ]);
    const flags = await db.event.findMany({ where: { subjectType: "ORDER", subjectId: order.id, criticalAlert: true } });
    expect(flags.map((e) => e.message)).toEqual([expect.stringContaining("also paid")]);
    expect(await db.order.count({ where: { cartId } })).toBe(1);
  });
});

describe("logged-in customers", () => {
  it("links the checkout to the customer, fills their default address and unlocks their discounts", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "regular@example.com", firstName: "Grace", lastName: "Hopper" } });
    const addr = await db.customerAddress.create({ data: { storeId: storeId(), customerId: customer.id, firstName: "Grace", lastName: "Hopper", address1: "1 Navy Way", city: "Arlington", provinceCode: "VA", countryCode: "US", zip: "22201" } });
    await db.customer.update({ where: { id: customer.id }, data: { defaultAddressId: addr.id } });
    const code = await makeCode(2000, { customerSelectionType: "CUSTOMERS", customerIds: [customer.id] });
    const v = await makeVariant("Field Notes", { price: 1800 });
    const cartId = await makeCart([{ variantId: v.id, quantity: 1 }]);

    // a guest can't use a customer-only code
    await setContact(storeId(), cartId, { email: "someone@example.com", acceptsMarketing: false });
    await applyDiscountCode(storeId(), cartId, code);
    let view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.customer).toBeNull();
    expect(view.accounts).toBe("OPTIONAL");
    expect(view.discountCodes).toEqual([{ code, applicable: false, reason: "Log in to use this discount code" }]);

    await syncCheckoutCustomer(storeId(), cartId, { id: customer.id, email: customer.email });
    view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.customer).toEqual({ email: "regular@example.com", name: "Grace Hopper" });
    expect(view.email).toBe("regular@example.com");
    // the address the guest never entered comes from the account; a typed one would be kept
    expect(view.shippingAddress).toMatchObject({ address1: "1 Navy Way", city: "Arlington", provinceCode: "VA", countryCode: "US" });
    expect(view.discountCodes).toEqual([{ code, applicable: true, reason: null }]);
    expect(view.totals.lineDiscounts).toBe(360);
    expect(await userError(setContact(storeId(), cartId, { email: "other@example.com", acceptsMarketing: false }))).toBe("Log out to check out with a different email");
    // the same customer again changes nothing
    await syncCheckoutCustomer(storeId(), cartId, { id: customer.id, email: customer.email });

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken } });
    expect(order.customerId).toBe(customer.id);
    expect(order.totalDiscounts).toBe(360);
  });

  it("logging out unlinks the checkout", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "leaving@example.com" } });
    const v = await makeVariant("Pencil Case", { price: 1200 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await syncCheckoutCustomer(storeId(), cartId, { id: customer.id, email: customer.email });
    expect((await getCheckoutView(storeId(), cartId))!.customer?.email).toBe("leaving@example.com");
    await syncCheckoutCustomer(storeId(), cartId, null);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.customer).toBeNull();
    // the typed address stays; the email can now be changed
    expect(view.shippingAddress?.address1).toBe("12 Market St");
    await setContact(storeId(), cartId, { email: "guest-again@example.com", acceptsMarketing: false });
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).customerId).toBeNull();
  });
});

/**
 * A cart that follows the customer to a second browser (Appendix V, `cart-merge-on-login`). The cart
 * cookie is per browser per store, so signing in elsewhere otherwise shows an empty cart next to an
 * account that has one. The cookie cart always wins; the other one's lines are folded into it and it
 * is marked MERGED. Only `CartLine` rows move.
 */
describe("merging the customer's other cart", () => {
  /** A gift card product: never tracked, and the one thing a line's attributes may be put on. */
  async function giftVariant(title: string) {
    const { id } = await saveProduct(storeId(), null, productInput({ title, variants: [variantInput({ price: 5000, tracked: false, requiresShipping: false, taxable: false, weightGrams: 0 })] }));
    await db.product.update({ where: { id }, data: { publishedAt: new Date(), isGiftCard: true } });
    return db.productVariant.findFirstOrThrow({ where: { productId: id } });
  }

  const openHolds = (cartId: string) => db.giftCardHold.count({ where: { cartId, consumedAt: null, releasedAt: null } });
  const balanceOf = async (id: string) => (await db.giftCard.findUniqueOrThrow({ where: { id } })).balance;

  it("folds the other cart in, gives back what it was holding and marks it MERGED", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "two-devices@example.com" } });
    const a = await makeVariant("Reading Lamp", { price: 3000, available: 10 });
    const b = await makeVariant("Lamp Shade", { price: 900, available: 4 });

    // the cart left on the other device: linked to the account, at checkout, and holding stock, gift
    // card money and an open card payment
    const theirs = await readyCart([{ variantId: a.id, quantity: 2 }], "two-devices@example.com");
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    const { paymentIntentId } = await beginCardPayment(storeId(), theirs);
    const { giftCard } = await issueGiftCard(db, storeId(), { initialValue: 2000 });
    await db.$transaction((tx) => holdGiftCardsForCart(tx, storeId(), theirs, [{ giftCardId: giftCard.id, amount: 2000 }], { expiresAt: new Date(Date.now() + 30 * 60_000), currencyCode: "USD" }));
    expect(await level(a.inventoryItemId)).toEqual({ available: 8, reserved: 2, committed: 0 });
    expect(await balanceOf(giftCard.id)).toBe(0);

    // the cart this browser is holding
    const mine = await makeCart([
      { variantId: a.id, quantity: 1 },
      { variantId: b.id, quantity: 1 },
    ]);

    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toEqual({ mergedCartId: theirs, linesMoved: 1 });
    expect((await db.cartLine.findMany({ where: { cartId: mine }, orderBy: { createdAt: "asc" } })).map((l) => [l.variantId, l.quantity])).toEqual([
      [a.id, 3],
      [b.id, 1],
    ]);

    // nothing the losing cart was holding is still held, and nothing can still be paid on it
    const loser = await db.cart.findUniqueOrThrow({ where: { id: theirs } });
    expect(loser.status).toBe("MERGED");
    expect(loser.stripePaymentIntentId).toBeNull();
    expect(fake.intents.get(paymentIntentId)!.status).toBe("canceled");
    expect(await db.inventoryReservation.count({ where: { cartId: theirs, consumedAt: null, releasedAt: null } })).toBe(0);
    expect(await openHolds(theirs)).toBe(0);
    expect(await balanceOf(giftCard.id)).toBe(2000);
    expect(await level(a.inventoryItemId)).toEqual({ available: 10, reserved: 0, committed: 0 });

    // the merged cart still checks out, and still has somewhere to ship to
    const view = (await getCheckoutView(storeId(), mine))!;
    expect(view.totals.subtotal).toBe(3 * 3000 + 900);
    expect(view.countries.length).toBeGreaterThan(0);

    // logging in again finds nothing left to merge
    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toBeNull();
  });

  it("takes what the stock allows, drops what can't be sold, and never fails the login", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "last-two@example.com" } });
    const pin = await makeVariant("Enamel Pin", { price: 800, available: 2 });
    const gone = await makeVariant("Discontinued Mug", { price: 1000, available: 5 });
    const theirs = await makeCart([
      { variantId: pin.id, quantity: 2 },
      { variantId: gone.id, quantity: 1 },
    ]);
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    const mine = await makeCart([{ variantId: pin.id, quantity: 1 }]);
    // the mug left the catalogue while that cart sat on the other device
    await db.product.update({ where: { id: gone.productId }, data: { status: "DRAFT" } });

    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toEqual({ mergedCartId: theirs, linesMoved: 1 });
    // 1 held + 2 offered is more than the 2 on hand, so the line takes the 2
    expect((await db.cartLine.findMany({ where: { cartId: mine } })).map((l) => [l.variantId, l.quantity])).toEqual([[pin.id, 2]]);
    expect((await db.cart.findUniqueOrThrow({ where: { id: theirs } })).status).toBe("MERGED");
  });

  it("leaves a cart whose payment already went through completely alone", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "paying@example.com" } });
    const v = await makeVariant("Brass Hook", { price: 1200, available: 6 });
    const theirs = await readyCart([{ variantId: v.id, quantity: 2 }], "paying@example.com");
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    const { paymentIntentId } = await beginCardPayment(storeId(), theirs);
    const { giftCard } = await issueGiftCard(db, storeId(), { initialValue: 500 });
    await db.$transaction((tx) => holdGiftCardsForCart(tx, storeId(), theirs, [{ giftCardId: giftCard.id, amount: 500 }], { expiresAt: new Date(Date.now() + 30 * 60_000), currencyCode: "USD" }));
    // the shopper confirmed the card on their phone; the webhook has not landed yet, so the cart is
    // still ACTIVE and its reservation and gift card hold are owed to the order that webhook places
    fake.succeed(paymentIntentId);

    const mine = await makeCart([{ variantId: v.id, quantity: 1 }]);
    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toBeNull();

    const loser = await db.cart.findUniqueOrThrow({ where: { id: theirs } });
    expect(loser.status).toBe("ACTIVE");
    expect(loser.customerId).toBe(customer.id);
    expect(loser.stripePaymentIntentId).toBe(paymentIntentId);
    expect(fake.intents.get(paymentIntentId)!.status).toBe("succeeded");
    expect(await db.inventoryReservation.count({ where: { cartId: theirs, consumedAt: null, releasedAt: null } })).toBe(1);
    expect(await openHolds(theirs)).toBe(1);
    expect(await balanceOf(giftCard.id)).toBe(0);
    expect(await level(v.inventoryItemId)).toEqual({ available: 4, reserved: 2, committed: 0 });
    // and nothing was folded into the cart in front of the shopper either
    expect((await db.cartLine.findMany({ where: { cartId: mine } })).map((l) => l.quantity)).toEqual([1]);
    expect((await db.cartLine.count({ where: { cartId: theirs } }))).toBe(1);
  });

  it("never cuts down a line this browser already holds, however little is left in stock", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "already-holding@example.com" } });
    const v = await makeVariant("Cedar Hanger", { price: 700, available: 3 });
    const mine = await makeCart([{ variantId: v.id, quantity: 3 }]);
    const theirs = await makeCart([{ variantId: v.id, quantity: 1 }]);
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    // the shelf empties out from under both carts
    await db.inventoryLevel.update({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id } }, data: { available: 1 } });

    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toEqual({ mergedCartId: theirs, linesMoved: 0 });
    // the merge takes nothing, and takes nothing away: 3 was in this cart before the login
    expect((await db.cartLine.findMany({ where: { cartId: mine } })).map((l) => l.quantity)).toEqual([3]);
    // what did not come across is still readable on the merged cart
    expect((await db.cartLine.findMany({ where: { cartId: theirs } })).map((l) => l.quantity)).toEqual([1]);
  });

  it("re-hashes a line's attributes key on the way across, so the next add-to-cart finds it", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "stale-key@example.com" } });
    const gift = await giftVariant("Gift Card (stale key)");
    const mine = await makeCart([]);
    const theirs = await makeCart([]);
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    // a line written before (or outside) the normalizing path: the value has a trailing space and the
    // stored key hashes that untrimmed pair, which is not what normalizeLineAttributes would produce
    const attributes = giftCardRecipientAttributes({ email: "cleo@example.com" }).map((a) => ({ ...a, value: `${a.value} ` }));
    await db.cartLine.create({ data: { storeId: storeId(), cartId: theirs, variantId: gift.id, quantity: 1, attributes, attributesKey: `legacy-${Date.now()}` } });

    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toEqual({ mergedCartId: theirs, linesMoved: 1 });
    // adding the same gift for the same person again finds that line rather than making a second one
    await addToCart(storeId(), mine, gift.id, 1, giftCardRecipientAttributes({ email: "cleo@example.com" }));
    const lines = await db.cartLine.findMany({ where: { cartId: mine } });
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(2);
    expect(giftCardRecipientFrom(lines[0].attributes)?.recipientEmail).toBe("cleo@example.com");
  });

  it("keeps two gift cards addressed to two people as two lines", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "gifter@example.com" } });
    const gift = await giftVariant("Gift Card (merge)");
    const theirs = await addToCart(storeId(), null, gift.id, 1, giftCardRecipientAttributes({ email: "ana@example.com" }));
    await syncCheckoutCustomer(storeId(), theirs, { id: customer.id, email: customer.email });
    const mine = await addToCart(storeId(), null, gift.id, 1, giftCardRecipientAttributes({ email: "ben@example.com" }));

    expect(await mergeCartsForCustomer(storeId(), mine, customer.id)).toEqual({ mergedCartId: theirs, linesMoved: 1 });
    const lines = await db.cartLine.findMany({ where: { cartId: mine }, orderBy: { createdAt: "asc" } });
    expect(lines.map((l) => [giftCardRecipientFrom(l.attributes)?.recipientEmail, l.quantity])).toEqual([
      ["ben@example.com", 1],
      ["ana@example.com", 1],
    ]);
  });
});

/**
 * "Accounts required" used to live in a page-level redirect alone, while the server actions need
 * nothing but the cart cookie — so a POST that never loaded the checkout page placed a guest order
 * on a store that declared accounts mandatory. The rule is now re-checked where both payment paths
 * meet, in assertReadyToPay.
 */
describe("customer accounts required", () => {
  const setAccounts = (customerAccounts: "DISABLED" | "OPTIONAL" | "REQUIRED") => db.store.update({ where: { id: storeId() }, data: { customerAccounts } });

  afterEach(async () => {
    await setAccounts("OPTIONAL");
  });

  it("refuses a guest order on both payment paths, and takes it once the buyer logs in", async () => {
    const v = await makeVariant("Members Only Mug", { price: 1500 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }], "guest@example.com");
    await setAccounts("REQUIRED");

    expect(await userError(completeWithManualPayment(storeId(), cartId, codId))).toBe("Log in to complete this order");
    expect(await userError(beginCardPayment(storeId(), cartId))).toBe("Log in to complete this order");
    expect(await db.order.count({ where: { cartId } })).toBe(0);
    // refused before anything was frozen or held
    expect(await level(v.inventoryItemId)).toEqual({ available: 10, reserved: 0, committed: 0 });
    expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).stripePaymentIntentId).toBeNull();

    const customer = await db.customer.create({ data: { storeId: storeId(), email: "member@example.com" } });
    await syncCheckoutCustomer(storeId(), cartId, { id: customer.id, email: customer.email });
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken } });
    expect(order.customerId).toBe(customer.id);
  });

  it("tells the page which setting it is, so the checkout can warn before a logout it cannot undo", async () => {
    const v = await makeVariant("Members Only Candle", { price: 1200 });
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }], "reader@example.com");

    await setAccounts("REQUIRED");
    expect((await getCheckoutView(storeId(), cartId))!.accounts).toBe("REQUIRED");
    // the afterEach's setting, read through the same field: the view carries the setting whole, not
    // "accounts are on"
    await setAccounts("OPTIONAL");
    expect((await getCheckoutView(storeId(), cartId))!.accounts).toBe("OPTIONAL");
  });

  it("leaves optional and disabled stores alone", async () => {
    for (const setting of ["OPTIONAL", "DISABLED"] as const) {
      await setAccounts(setting);
      const v = await makeVariant(`Guest Candle ${setting}`, { price: 900 });
      const cartId = await readyCart([{ variantId: v.id, quantity: 1 }], `${setting.toLowerCase()}@example.com`);
      const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
      // the guest never logged in — the order's customer is the one the order writer creates from the email
      expect(await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, select: { cartId: true } })).toEqual({ cartId });
      expect((await db.cart.findUniqueOrThrow({ where: { id: cartId } })).customerId).toBeNull();
    }
  });
});

// ───────────── one line, two locations ─────────────

/**
 * A DENY line no single location can cover, in a store that holds enough across two. Routing splits it
 * (docs/PLAN.md Appendix D), so the checkout sells it, each location is asked for what it actually has,
 * and the order ships from both.
 */
describe("a line split over two locations", () => {
  async function stockedEverywhere(title: string, rows: { locationId: string; available: number }[], price = 2000) {
    const { id } = await saveProduct(storeId(), null, productInput({ title, variants: [variantInput({ price, inventory: rows })] }));
    await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
    return db.productVariant.findFirstOrThrow({ where: { productId: id } });
  }

  /** Every level of one item, warehouse (priority 0) first. */
  const levelsOf = (inventoryItemId: string) =>
    db.inventoryLevel.findMany({
      where: { inventoryItemId },
      orderBy: { location: { fulfillmentPriority: "asc" } },
      select: { locationId: true, available: true, reserved: true, committed: true },
    });

  /** [location, totalQuantity, remainingQuantity] per fulfillment order line, warehouse first. */
  async function shipments(orderId: string) {
    const rows = await db.fulfillmentOrderLineItem.findMany({
      where: { fulfillmentOrder: { orderId } },
      orderBy: { fulfillmentOrder: { assignedLocation: { fulfillmentPriority: "asc" } } },
      select: { lineItemId: true, totalQuantity: true, remainingQuantity: true, fulfillmentOrder: { select: { assignedLocationId: true, status: true } } },
    });
    return rows.map((r) => [r.fulfillmentOrder.assignedLocationId, r.lineItemId, r.totalQuantity, r.remainingQuantity, r.fulfillmentOrder.status]);
  }

  let annexId: string;

  beforeAll(async () => {
    annexId = (await db.location.create({ data: { storeId: storeId(), name: "Annex", countryCode: "US", fulfillmentPriority: 1 } })).id;
    await syncDefaultProfileLocations(storeId());
  });

  afterAll(async () => {
    // fulfillment orders reference the location with ON DELETE RESTRICT
    await db.order.deleteMany({ where: { storeId: storeId(), fulfillmentOrders: { some: { assignedLocationId: annexId } } } });
    await db.location.delete({ where: { id: annexId } });
  });

  it("holds 3 and 2, sells the line, and commits each part where its units are (card payment)", async () => {
    const v = await stockedEverywhere("Split Shelf Lamp", [
      { locationId: ctx.location.id, available: 3 },
      { locationId: annexId, available: 3 },
    ]);
    const cartId = await readyCart([{ variantId: v.id, quantity: 5 }]);

    // before routing could split, this cart was "not enough stock" although the store held six
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.problems).toEqual([]);
    expect(view.lines.map((l) => [l.quantity, l.available])).toEqual([[5, true]]);

    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    expect(await db.inventoryReservation.findMany({ where: { cartId }, orderBy: { quantity: "desc" }, select: { locationId: true, quantity: true } })).toEqual([
      { locationId: ctx.location.id, quantity: 3 },
      { locationId: annexId, quantity: 2 },
    ]);
    expect(await levelsOf(v.inventoryItemId)).toEqual([
      { locationId: ctx.location.id, available: 0, reserved: 3, committed: 0 },
      { locationId: annexId, available: 1, reserved: 2, committed: 0 },
    ]);

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { lineItems: true, fulfillmentOrders: { include: { holds: true } } } });
    expect(order.financialStatus).toBe("PAID");
    // one line item of five units, on the order and in the buyer's eyes
    expect(order.lineItems.map((l) => [l.quantity, l.currentQuantity, l.originalTotal])).toEqual([[5, 5, 10_000]]);
    // two shipments, three units and two, for that one line item — and nothing on hold
    expect(await shipments(order.id)).toEqual([
      [ctx.location.id, order.lineItems[0].id, 3, 3, "OPEN"],
      [annexId, order.lineItems[0].id, 2, 2, "OPEN"],
    ]);
    expect(order.fulfillmentOrders.flatMap((fo) => fo.holds)).toEqual([]);
    // committed where the units are, and no location driven below zero
    expect(await levelsOf(v.inventoryItemId)).toEqual([
      { locationId: ctx.location.id, available: 0, reserved: 0, committed: 3 },
      { locationId: annexId, available: 1, reserved: 0, committed: 2 },
    ]);
    expect(await db.inventoryReservation.count({ where: { cartId, consumedAt: null, releasedAt: null } })).toBe(0);
  });

  it("splits a manual order the same way, straight from available", async () => {
    const v = await stockedEverywhere("Split Wall Clock", [
      { locationId: ctx.location.id, available: 2 },
      { locationId: annexId, available: 2 },
    ]);
    const cartId = await readyCart([{ variantId: v.id, quantity: 3 }]);
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: true } });
    expect(await shipments(order.id)).toEqual([
      [ctx.location.id, order.lineItems[0].id, 2, 2, "OPEN"],
      [annexId, order.lineItems[0].id, 1, 1, "OPEN"],
    ]);
    expect(await levelsOf(v.inventoryItemId)).toEqual([
      { locationId: ctx.location.id, available: 0, reserved: 0, committed: 2 },
      { locationId: annexId, available: 1, reserved: 0, committed: 1 },
    ]);
  });

  it("still refuses a line the two locations cannot cover together", async () => {
    const v = await stockedEverywhere("Split Floor Vase", [
      { locationId: ctx.location.id, available: 1 },
      { locationId: annexId, available: 1 },
    ]);
    const cartId = await readyCart([{ variantId: v.id, quantity: 3 }]);
    expect((await getCheckoutView(storeId(), cartId))!.lines[0].available).toBe(false);
    expect(await userError(completeWithManualPayment(storeId(), cartId, codId))).toMatch(/available in the quantity|enough stock/);
    expect(await db.order.count({ where: { cartId } })).toBe(0);
    expect(await levelsOf(v.inventoryItemId)).toEqual([
      { locationId: ctx.location.id, available: 1, reserved: 0, committed: 0 },
      { locationId: annexId, available: 1, reserved: 0, committed: 0 },
    ]);
  });
});
