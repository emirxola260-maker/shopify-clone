import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Gift cards end to end against the real database: issuing, paying at checkout (manual, free and
 * card paths), balance races, refunds back onto the card and issuing purchased gift cards.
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
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { applyDiscountCode, beginCardPayment, completeWithManualPayment, finalizeCardPayment, getCheckoutView, removeGiftCard, setContact, setShippingAddress } from "@/server/modules/checkout";
import { createRefund, markAsPaid } from "@/server/modules/orders/operations";
import { issueGiftCard, setGiftCardEnabled, revealGiftCardCode } from "@/server/modules/gift-cards";
import { issueGiftCardsForOrder } from "@/server/modules/gift-cards/issue";
import { loadCheckoutContext } from "@/server/modules/checkout/context";
import { buildSnapshot, priceContext, snapshotToOrder } from "@/server/modules/checkout/snapshot";
import { placeOrder } from "@/server/modules/orders/place";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import * as fake from "../support/fake-stripe";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let codId: string;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  process.env.BETTER_AUTH_SECRET ||= "test-secret";
  ctx = await createTestStore("Gift cards");
  await db.$transaction((tx) => ensureDefaultDeliveryProfile(tx, ctx.store.id, { countryCode: "US", currency: "USD" }));
  codId = (await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "MANUAL", handle: "cod", name: "Cash on Delivery (COD)" } })).id;
  await db.paymentProvider.create({ data: { storeId: ctx.store.id, kind: "STRIPE", handle: "stripe", name: "Stripe" } });
});

afterAll(async () => {
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
});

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

async function makeVariant(title: string, price: number, opts: { giftCard?: boolean } = {}) {
  const variant = opts.giftCard
    ? variantInput({ price, tracked: false, requiresShipping: false, taxable: false, weightGrams: 0 })
    : variantInput({ price, inventory: [{ locationId: ctx.location.id, available: 20 }] });
  const { id } = await saveProduct(ctx.store.id, null, productInput({ title, variants: [variant] }));
  await db.product.update({ where: { id }, data: { publishedAt: new Date(), isGiftCard: opts.giftCard ?? false } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

const address = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Market St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null };

async function readyCart(lines: { variantId: string; quantity: number }[], opts: { address?: boolean } = {}) {
  const cart = await db.cart.create({ data: { storeId: storeId(), currencyCode: "USD" } });
  for (const l of lines) await db.cartLine.create({ data: { storeId: storeId(), cartId: cart.id, variantId: l.variantId, quantity: l.quantity } });
  await setContact(storeId(), cart.id, { email: "gc-buyer@example.com", acceptsMarketing: false });
  if (opts.address !== false) await setShippingAddress(storeId(), cart.id, address);
  return cart.id;
}

const newCard = async (value: number, over: Record<string, unknown> = {}) => issueGiftCard(db, storeId(), { initialValue: value, ...over }, { userId: null });
const balance = async (id: string) => (await db.giftCard.findUniqueOrThrow({ where: { id } })).balance;

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

describe("issuing", () => {
  it("stores only a hash, the last characters and an encrypted copy of the code", async () => {
    const { giftCard, code } = await newCard(5000, { note: "Welcome gift" });
    expect(code).toMatch(/^[A-Z0-9]{16}$/);
    expect(giftCard).toMatchObject({ initialValue: 5000, balance: 5000, lastCharacters: code.slice(-4), currencyCode: "USD", enabled: true });
    expect(giftCard.codeHash).not.toContain(code);
    expect(giftCard.codeEncrypted).not.toContain(code);
    expect(await revealGiftCardCode(storeId(), giftCard.id)).toBe(code);
    const ledger = await db.giftCardTransaction.findMany({ where: { giftCardId: giftCard.id } });
    expect(ledger.map((t) => [t.kind, t.amount])).toEqual([["CREDIT", 5000]]);
  });

  it("refuses a code that already exists in the store", async () => {
    await newCard(1000, { code: "HOLIDAY-2026-AAAA" });
    expect(await userError(newCard(1000, { code: "holiday 2026 aaaa" }))).toBe("A gift card with this code already exists");
  });
});

describe("paying with gift cards at checkout", () => {
  it("a gift card pays part of a Cash on Delivery order; the rest stays pending", async () => {
    const v = await makeVariant("Linen Throw", 4000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const { giftCard, code } = await newCard(1500);
    const before = (await getCheckoutView(storeId(), cartId))!;
    // $40 + $5 shipping + tax (none configured) = $45
    expect(before.totals.total).toBe(4500);

    await applyDiscountCode(storeId(), cartId, code.toLowerCase().replace(/(.{4})/g, "$1 "));
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.discountCodes).toEqual([]);
    expect(view.giftCards).toEqual([{ id: giftCard.id, lastCharacters: code.slice(-4), amount: 1500, balance: 1500, problem: null }]);
    expect(view.totals).toMatchObject({ total: 4500, giftCards: 1500, amountDue: 3000 });
    expect(view.paymentKey).not.toBe(before.paymentKey);

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId, view.paymentKey);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: { orderBy: { createdAt: "asc" } } } });
    expect(order).toMatchObject({ totalPrice: 4500, totalReceived: 1500, totalOutstanding: 3000, financialStatus: "PARTIALLY_PAID", paymentGatewayNames: ["gift_card", "Cash on Delivery (COD)"] });
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount, t.gateway, t.giftCardId])).toEqual([
      ["SALE", "SUCCESS", 1500, "gift_card", giftCard.id],
      ["SALE", "PENDING", 3000, "manual", null],
    ]);
    expect(await balance(giftCard.id)).toBe(0);
    const debit = await db.giftCardTransaction.findFirstOrThrow({ where: { giftCardId: giftCard.id, kind: "DEBIT" } });
    expect(debit).toMatchObject({ amount: 1500, orderId: order.id });

    // the rest is paid later; the order is then fully paid
    await markAsPaid(storeId(), order.id, null);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).financialStatus).toBe("PAID");
  });

  it("gift cards covering the whole order complete it without another payment", async () => {
    const v = await makeVariant("Candle", 1200);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const a = await newCard(1000);
    const b = await newCard(5000);
    await applyDiscountCode(storeId(), cartId, a.code);
    await applyDiscountCode(storeId(), cartId, b.code);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.giftCards.map((g) => [g.lastCharacters, g.amount])).toEqual([
      [a.code.slice(-4), 1000],
      [b.code.slice(-4), 700],
    ]);
    expect(view.totals).toMatchObject({ total: 1700, amountDue: 0 });
    expect(view.paymentMethods.map((m) => [m.id, m.name])).toEqual([["free", "Paid by gift card"]]);
    expect(await userError(completeWithManualPayment(storeId(), cartId, codId))).toBe("No payment is needed for this order");
    // a third card isn't needed
    expect(await userError(applyDiscountCode(storeId(), cartId, (await newCard(500)).code))).toBe("Your gift cards already cover this order");

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, "free");
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken } });
    expect(order).toMatchObject({ financialStatus: "PAID", totalReceived: 1700, totalOutstanding: 0 });
    expect([await balance(a.giftCard.id), await balance(b.giftCard.id)]).toEqual([0, 4300]);
  });

  it("refuses cards that can't be spent and explains why", async () => {
    const v = await makeVariant("Vase", 3000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const off = await newCard(1000);
    await setGiftCardEnabled(storeId(), off.giftCard.id, false, null);
    expect(await userError(applyDiscountCode(storeId(), cartId, off.code))).toBe("This gift card has been deactivated");
    const old = await newCard(1000, { expiresOn: new Date("2020-01-01") });
    expect(await userError(applyDiscountCode(storeId(), cartId, old.code))).toBe("This gift card has expired");
    expect(await userError(applyDiscountCode(storeId(), cartId, "ZZZZ ZZZZ ZZZZ ZZZZ"))).toBe("Enter a valid discount code or gift card");
    // another store's card is unknown here
    const other = await createTestStore("Other gift cards");
    try {
      const foreign = await issueGiftCard(db, other.store.id, { initialValue: 1000 }, {});
      expect(await userError(applyDiscountCode(storeId(), cartId, foreign.code))).toBe("Enter a valid discount code or gift card");
    } finally {
      await other.cleanup();
    }
  });

  it("a card deactivated after it was applied stops paying, and the order can't use it", async () => {
    const v = await makeVariant("Blanket", 6000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const card = await newCard(2000);
    await applyDiscountCode(storeId(), cartId, card.code);
    const priced = (await getCheckoutView(storeId(), cartId))!;
    // $60 ships free
    expect(priced.totals).toMatchObject({ total: 6000, amountDue: 4000 });
    await setGiftCardEnabled(storeId(), card.giftCard.id, false, null);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.giftCards).toEqual([expect.objectContaining({ amount: 0, problem: "This gift card has been deactivated" })]);
    expect(view.totals.amountDue).toBe(6000);
    // the buyer still looks at the old total: the order refuses instead of charging more
    expect(await userError(completeWithManualPayment(storeId(), cartId, codId, priced.paymentKey))).toBe("Your order changed. Review the new total and try again.");
    await removeGiftCard(storeId(), cartId, card.giftCard.id);
    expect((await getCheckoutView(storeId(), cartId))!.giftCards).toEqual([]);
  });

  it("a balance spent elsewhere after the page priced it stops the manual order before anything is charged", async () => {
    const v = await makeVariant("Rug", 5000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const card = await newCard(3000);
    await applyDiscountCode(storeId(), cartId, card.code);
    const shown = (await getCheckoutView(storeId(), cartId))!;
    expect(shown.totals).toMatchObject({ total: 5000, amountDue: 2000 });
    // another checkout spends most of it
    await db.giftCard.update({ where: { id: card.giftCard.id }, data: { balance: 500 } });
    expect(await userError(completeWithManualPayment(storeId(), cartId, codId, shown.paymentKey))).toBe("Your order changed. Review the new total and try again.");
    expect(await balance(card.giftCard.id)).toBe(500);
    expect(await db.order.count({ where: { cartId } })).toBe(0);

    // the same race inside the placing transaction: the card is re-read under a row lock
    const snapshot = await db.$transaction(async (tx) => {
      const loaded = (await loadCheckoutContext(tx, storeId(), cartId, new Date()))!;
      return buildSnapshot(loaded, priceContext(loaded));
    });
    expect(snapshot.giftCards).toEqual([{ giftCardId: card.giftCard.id, lastCharacters: card.code.slice(-4), amount: 500 }]);
    await db.giftCard.update({ where: { id: card.giftCard.id }, data: { balance: 200 } });
    const placing = db.$transaction((tx) =>
      placeOrder(tx, { ...snapshotToOrder(snapshot), storeId: storeId(), payment: { kind: "manual", providerId: codId, gatewayName: "Cash on Delivery (COD)" }, paymentTaken: false, sourceName: "web", cartId }),
    );
    expect(await userError(placing)).toMatch(/balance of your gift card ending in .{4} changed/);
    expect(await balance(card.giftCard.id)).toBe(200);
    expect(await db.giftCardTransaction.count({ where: { giftCardId: card.giftCard.id, kind: "DEBIT" } })).toBe(0);
  });

  it("gift cards can't buy gift cards", async () => {
    const gc = await makeVariant("Store gift card", 2500, { giftCard: true });
    const cartId = await readyCart([{ variantId: gc.id, quantity: 1 }], { address: false });
    const card = await newCard(5000);
    expect(await userError(applyDiscountCode(storeId(), cartId, card.code))).toBe("Gift cards can't be used to buy gift cards");
  });
});

describe("card payments with gift cards", () => {
  it("the card is charged only what the gift card leaves; both payments land on the order", async () => {
    const v = await makeVariant("Lamp", 8000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const card = await newCard(2500);
    await applyDiscountCode(storeId(), cartId, card.code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.totals).toMatchObject({ total: 8000, giftCards: 2500, amountDue: 5500 });
    expect(fake.intents.get(paymentIntentId)!.amount).toBe(5500);

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { transactions: true } });
    expect(order.financialStatus).toBe("PAID");
    expect(order.transactions.map((t) => [t.gateway, t.kind, t.amount]).sort()).toEqual([
      ["gift_card", "SALE", 2500],
      ["stripe", "SALE", view.totals.amountDue],
    ]);
    expect(await balance(card.giftCard.id)).toBe(0);
  });

  it("a gift card emptied before the card payment completes leaves the difference owed and flagged", async () => {
    const v = await makeVariant("Chair", 9000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const card = await newCard(4000);
    await applyDiscountCode(storeId(), cartId, card.code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    await db.giftCard.update({ where: { id: card.giftCard.id }, data: { balance: 1000 } });
    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! } });
    expect(order.totalOutstanding).toBe(3000);
    expect(order.financialStatus).toBe("PARTIALLY_PAID");
    const flags = await db.event.findMany({ where: { subjectType: "ORDER", subjectId: order.id, criticalAlert: true } });
    expect(flags.map((e) => e.message)).toEqual([expect.stringMatching(/covered \$10\.00 of the \$40\.00/)]);
  });
});

describe("refunds", () => {
  it("money paid by gift card goes back onto the card first", async () => {
    const v = await makeVariant("Kettle", 3000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const card = await newCard(2000);
    await applyDiscountCode(storeId(), cartId, card.code);
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: true } });
    await markAsPaid(storeId(), order.id, null);
    expect(await balance(card.giftCard.id)).toBe(0);

    // a partial refund of $15 comes entirely off the gift card payment
    const { refundId } = await createRefund(storeId(), order.id, { lines: [], amount: 1500, reason: "Goodwill", notifyCustomer: false }, null);
    expect(await balance(card.giftCard.id)).toBe(1500);
    const refunds = await db.orderTransaction.findMany({ where: { refundId } });
    expect(refunds.map((t) => [t.gateway, t.status, t.amount, t.giftCardId])).toEqual([["gift_card", "SUCCESS", 1500, card.giftCard.id]]);
    const credit = await db.giftCardTransaction.findFirstOrThrow({ where: { giftCardId: card.giftCard.id, kind: "CREDIT", refundId } });
    expect(credit.amount).toBe(1500);

    // the next $10 finishes the gift card's $20 and then comes from the manual payment
    await createRefund(storeId(), order.id, { lines: [], amount: 1000, reason: "More goodwill", notifyCustomer: false }, null);
    expect(await balance(card.giftCard.id)).toBe(2000);
    const all = await db.orderTransaction.findMany({ where: { orderId: order.id, kind: "REFUND" }, orderBy: { createdAt: "asc" } });
    expect(all.map((t) => [t.gateway, t.amount])).toEqual([
      ["gift_card", 1500],
      ["gift_card", 500],
      ["manual", 500],
    ]);
  });
});

describe("buying gift cards", () => {
  it("issues one card per unit once the order is paid, emails it and fulfills the line", async () => {
    const gc = await makeVariant("Gift card $25", 2500, { giftCard: true });
    const cartId = await readyCart([{ variantId: gc.id, quantity: 2 }], { address: false });
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.requiresShipping).toBe(false);
    // gift cards aren't taxed or shipped
    expect(view.totals).toMatchObject({ total: 5000, tax: 0 });
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: true } });
    expect(order.lineItems.map((l) => l.isGiftCard)).toEqual([true]);
    // unpaid: nothing issued yet
    expect(await db.job.count({ where: { uniqueKey: `gift-card-issue:${order.id}` } })).toBe(0);
    expect(await issueGiftCardsForOrder(order.id)).toBe(0);

    await markAsPaid(storeId(), order.id, null);
    expect(await db.job.count({ where: { uniqueKey: `gift-card-issue:${order.id}` } })).toBe(1);
    expect(await issueGiftCardsForOrder(order.id)).toBe(2);
    // a re-run (job retry) issues nothing more
    expect(await issueGiftCardsForOrder(order.id)).toBe(0);

    const cards = await db.giftCard.findMany({ where: { orderId: order.id } });
    expect(cards.map((c) => [c.initialValue, c.balance, c.lineItemId, c.customerId])).toEqual([
      [2500, 2500, order.lineItems[0].id, order.customerId],
      [2500, 2500, order.lineItems[0].id, order.customerId],
    ]);
    const emails = await db.job.findMany({ where: { type: "SEND_EMAIL", uniqueKey: { in: cards.map((c) => `gift-card-created:${c.id}`) } } });
    expect(emails).toHaveLength(2);
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { lineItems: true } });
    expect(after.lineItems[0].fulfilledQuantity).toBe(2);
    expect(after.fulfillmentStatus).toBe("FULFILLED");
    await db.job.deleteMany({ where: { storeId: storeId() } });
  });
});
