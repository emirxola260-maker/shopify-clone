import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Gift cards end to end against the real database: issuing, paying at checkout (manual, free and
 * card paths), balance races, refunds back onto the card, issuing purchased gift cards, and buying
 * one for somebody else.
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
import { DEV_MAIL_DIR } from "@/server/email";
import { canonicalJson } from "@/lib/commerce/pricing";
import { saveProduct } from "@/server/modules/products";
import { ensureDefaultDeliveryProfile } from "@/server/modules/shipping";
import { FREE_PAYMENT_METHOD_ID, applyDiscountCode, beginCardPayment, completeWithManualPayment, finalizeCardPayment, getCheckoutView, handleStripeEvent, removeGiftCard, setContact, setShippingAddress } from "@/server/modules/checkout";
import { releaseExpiredCheckoutGiftCardHolds } from "@/server/modules/checkout/maintenance";
import { createRefund, markAsPaid } from "@/server/modules/orders/operations";
import { debitGiftCard, holdGiftCardsForCart, issueGiftCard, releaseCartGiftCardHolds, setGiftCardEnabled, revealGiftCardCode } from "@/server/modules/gift-cards";
import { issueGiftCardsForOrder } from "@/server/modules/gift-cards/issue";
import { loadCheckoutContext } from "@/server/modules/checkout/context";
import { buildSnapshot, hashSnapshot, priceContext, snapshotToOrder, type OrderSnapshot } from "@/server/modules/checkout/snapshot";
import { placeOrder } from "@/server/modules/orders/place";
import { addToCart, updateCartLine } from "@/server/modules/cart";
import { giftCardRecipientAttributes, giftCardRecipientSchema } from "@/server/modules/cart/attributes";
import { sendNotification } from "@/server/modules/notifications";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";
import * as fake from "../support/fake-stripe";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let codId: string;
const storeId = () => ctx.store.id;

/** Every address the recipient cases mail, and no address any other writer of .data/mail uses. */
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const OURS = new RegExp(`^gc-${run}-[a-z0-9-]+@example\\.com$`);
const mailbox = (who: string) => `gc-${run}-${who}@example.com`;
/** Read before anything is sent, so the sweep need not read the whole directory. */
const startedAt = Date.now() - 1;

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
  sweepDevMail(startedAt, (to) => to.some((a) => OURS.test(a)));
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

/** The card's ledger, oldest first: the balance must always be the sum of exactly these rows. */
const ledger = async (id: string) =>
  (await db.giftCardTransaction.findMany({ where: { giftCardId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((t) => [t.kind, t.amount, t.note]);
const ledgerSum = async (id: string) =>
  (await db.giftCardTransaction.findMany({ where: { giftCardId: id } })).reduce((total, t) => total + (t.kind === "CREDIT" ? t.amount : -t.amount), 0);
const holdsOf = (cartId: string) => db.giftCardHold.findMany({ where: { cartId }, select: { giftCardId: true, amount: true, consumedAt: true, releasedAt: true } });
/** Age this cart's holds past the 30-minute checkout window so the sweep can see them. */
const expireHolds = (cartId: string) => db.giftCardHold.updateMany({ where: { cartId }, data: { expiresAt: new Date(Date.now() - 60_000) } });

/** What the file transport wrote for one address since `since` (the dev mail directory). */
const mailTo = (since: number, to: string) =>
  (existsSync(DEV_MAIL_DIR) ? readdirSync(DEV_MAIL_DIR) : [])
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string })
    .filter((m) => m.to.includes(to));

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

  it("the money is held from the moment the price is frozen, so a second checkout can't spend it", async () => {
    const v = await makeVariant("Armchair", 9000);
    const { giftCard, code } = await newCard(4000);
    const cartA = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartA, code);
    expect((await getCheckoutView(storeId(), cartA))!.totals).toMatchObject({ total: 9000, giftCards: 4000, amountDue: 5000 });

    const { paymentIntentId } = await beginCardPayment(storeId(), cartA);
    expect(fake.intents.get(paymentIntentId)!.amount).toBe(5000);
    // the money leaves the card when the intent is created, not when the order is written: the card
    // charge settles at Stripe long before placeOrder runs
    expect(await balance(giftCard.id)).toBe(0);
    expect(await holdsOf(cartA)).toEqual([{ giftCardId: giftCard.id, amount: 4000, consumedAt: null, releasedAt: null }]);
    expect(await ledger(giftCard.id)).toEqual([
      ["CREDIT", 4000, "Issued"],
      ["DEBIT", 4000, "Held for checkout"],
    ]);

    // buyer A is not told on their own checkout page that their own gift card is empty
    expect((await getCheckoutView(storeId(), cartA))!.giftCards).toEqual([{ id: giftCard.id, lastCharacters: code.slice(-4), amount: 4000, balance: 4000, problem: null }]);

    // buyer B tries the same card while A is paying
    const cartB = await readyCart([{ variantId: (await makeVariant("Footstool", 6000)).id, quantity: 1 }]);
    expect(await userError(applyDiscountCode(storeId(), cartB, code))).toBe("This gift card has no balance left");

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartA, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! }, include: { transactions: true } });
    expect(order).toMatchObject({ financialStatus: "PAID", totalPrice: 9000, totalReceived: 9000, totalOutstanding: 0 });
    expect(order.transactions.map((t) => [t.gateway, t.kind, t.amount]).sort()).toEqual([
      ["gift_card", "SALE", 4000],
      ["stripe", "SALE", 5000],
    ]);
    expect(await db.event.count({ where: { subjectType: "ORDER", subjectId: order.id, criticalAlert: true } })).toBe(0);
    // charged exactly once: the hold's DEBIT becomes the order's payment, it is not written again
    expect(await balance(giftCard.id)).toBe(0);
    expect(await ledger(giftCard.id)).toEqual([
      ["CREDIT", 4000, "Issued"],
      ["DEBIT", 4000, `Used on order ${order.name}`],
    ]);
    expect(await ledgerSum(giftCard.id)).toBe(0);
    expect((await holdsOf(cartA))[0].consumedAt).not.toBeNull();
  });

  it("a declined payment keeps the money held for another try, and the expiry sweep gives it back", async () => {
    const v = await makeVariant("Ottoman", 7000);
    const { giftCard, code } = await newCard(4000);
    const cartA = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartA, code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartA);
    expect(await balance(giftCard.id)).toBe(0);

    fake.decline(paymentIntentId);
    expect(await userError(finalizeCardPayment(storeId(), cartA, paymentIntentId))).toBe("Your card was declined.");
    // the same intent can still be paid with another card, so the money stays held — like the stock
    expect(await balance(giftCard.id)).toBe(0);
    expect(await db.inventoryReservation.count({ where: { cartId: cartA, consumedAt: null, releasedAt: null } })).toBe(1);

    // nobody comes back to this checkout. Its money is given back only because it expires.
    await expireHolds(cartA);
    expect(await releaseExpiredCheckoutGiftCardHolds()).toBe(1);
    expect(await balance(giftCard.id)).toBe(4000);
    expect(await ledger(giftCard.id)).toEqual([
      ["CREDIT", 4000, "Issued"],
      ["DEBIT", 4000, "Held for checkout (returned)"],
      ["CREDIT", 4000, "Checkout hold returned"],
    ]);
    expect(await ledgerSum(giftCard.id)).toBe(4000);
    // a second pass has nothing left to give back
    expect(await releaseExpiredCheckoutGiftCardHolds()).toBe(0);

    // and the next buyer can spend what the first one never paid with
    const cartB = await readyCart([{ variantId: (await makeVariant("Side table", 5000)).id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartB, code);
    const { orderToken } = await completeWithManualPayment(storeId(), cartB, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order.transactions.map((t) => [t.gateway, t.amount])).toContainEqual(["gift_card", 4000]);
    expect(await balance(giftCard.id)).toBe(0);
    expect(await ledgerSum(giftCard.id)).toBe(0);
  });
});

describe("gift card holds keep the balance honest", () => {
  it("two checkouts racing for the last dollars: one holds it, the other is refused", async () => {
    const { giftCard } = await newCard(4000);
    const v = await makeVariant("Pedestal", 9000);
    const cartA = await readyCart([{ variantId: v.id, quantity: 1 }]);
    const cartB = await readyCart([{ variantId: v.id, quantity: 1 }]);
    // both checkouts priced the card while it still had all $40, and now freeze at the same moment
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const take = (cartId: string) =>
      db.$transaction((tx) => holdGiftCardsForCart(tx, storeId(), cartId, [{ giftCardId: giftCard.id, amount: 4000 }], { expiresAt, currencyCode: "USD" }));
    const settled = await Promise.allSettled([take(cartA), take(cartB)]);
    expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = settled.find((r) => r.status === "rejected")!;
    expect(refused.reason).toBeInstanceOf(UserError);
    expect((refused.reason as Error).message).toMatch(/balance of your gift card ending in .{4} changed/);
    // a hold can never take a balance below zero, and only one cart holds the money
    expect(await balance(giftCard.id)).toBe(0);
    expect(await db.giftCardHold.count({ where: { giftCardId: giftCard.id, consumedAt: null, releasedAt: null } })).toBe(1);
    expect(await ledgerSum(giftCard.id)).toBe(0);

    // the loser's cart never held anything, so there is nothing to give back for it
    const winner = (await db.giftCardHold.findFirstOrThrow({ where: { giftCardId: giftCard.id, releasedAt: null } })).cartId;
    await db.$transaction((tx) => releaseCartGiftCardHolds(tx, storeId(), winner === cartA ? cartB : cartA));
    expect(await balance(giftCard.id)).toBe(0);
    await db.$transaction((tx) => releaseCartGiftCardHolds(tx, storeId(), winner));
    expect(await balance(giftCard.id)).toBe(4000);
    expect(await ledgerSum(giftCard.id)).toBe(4000);
  });

  it("changing the checkout gives the held money straight back", async () => {
    const v = await makeVariant("Bookcase", 12000);
    const { giftCard, code } = await newCard(3000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    await beginCardPayment(storeId(), cartId);
    expect(await balance(giftCard.id)).toBe(0);

    // the buyer edits the checkout: the open intent is cancelled and both holds are released
    await setContact(storeId(), cartId, { email: "gc-buyer@example.com", acceptsMarketing: true });
    expect(await balance(giftCard.id)).toBe(3000);
    expect(await db.giftCardHold.count({ where: { cartId, releasedAt: null } })).toBe(0);
    expect(await db.inventoryReservation.count({ where: { cartId, consumedAt: null, releasedAt: null } })).toBe(0);
    expect(await ledgerSum(giftCard.id)).toBe(3000);
  });

  it("a cancelled payment gives it back through the webhook too", async () => {
    const v = await makeVariant("Console", 11000);
    const { giftCard, code } = await newCard(2500);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    expect(await balance(giftCard.id)).toBe(0);

    fake.intents.get(paymentIntentId)!.status = "canceled";
    expect(await handleStripeEvent({ id: `evt_gc_${paymentIntentId}`, type: "payment_intent.canceled", data: { object: fake.intents.get(paymentIntentId) } } as never)).toMatchObject({ status: "PROCESSED" });
    expect(await balance(giftCard.id)).toBe(2500);
    expect(await db.giftCardHold.count({ where: { cartId, releasedAt: null } })).toBe(0);
    expect(await ledgerSum(giftCard.id)).toBe(2500);
  });

  it("paying by hand after a card payment was started spends the hold, not the card a second time", async () => {
    const v = await makeVariant("Wardrobe", 15000);
    const { giftCard, code } = await newCard(3500);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    await beginCardPayment(storeId(), cartId);
    expect(await balance(giftCard.id)).toBe(0);

    // the buyer gives up on the card and chooses Cash on Delivery instead: the intent is cancelled,
    // but the gift card money it already took is what pays the order
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.totals).toMatchObject({ total: 15000, giftCards: 3500, amountDue: 11500 });
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId, view.paymentKey);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order).toMatchObject({ totalReceived: 3500, totalOutstanding: 11500, financialStatus: "PARTIALLY_PAID" });
    expect(order.transactions.map((t) => [t.gateway, t.kind, t.amount])).toEqual([
      ["gift_card", "SALE", 3500],
      ["manual", "SALE", 11500],
    ]);
    expect(await balance(giftCard.id)).toBe(0);
    expect(await ledger(giftCard.id)).toEqual([
      ["CREDIT", 3500, "Issued"],
      ["DEBIT", 3500, `Used on order ${order.name}`],
    ]);
    expect(await ledgerSum(giftCard.id)).toBe(0);
  });

  it("re-freezing replaces a hold instead of taking the money twice", async () => {
    const { giftCard } = await newCard(5000);
    const cartId = await readyCart([{ variantId: (await makeVariant("Shelf", 9000)).id, quantity: 1 }]);
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const hold = (amount: number) =>
      db.$transaction((tx) => holdGiftCardsForCart(tx, storeId(), cartId, amount ? [{ giftCardId: giftCard.id, amount }] : [], { expiresAt, currencyCode: "USD" }));

    await hold(2000);
    expect(await balance(giftCard.id)).toBe(3000);
    // freezing the same price again moves no money and writes no ledger row
    await hold(2000);
    expect(await balance(giftCard.id)).toBe(3000);
    expect(await ledger(giftCard.id)).toEqual([
      ["CREDIT", 5000, "Issued"],
      ["DEBIT", 2000, "Held for checkout"],
    ]);
    expect(await holdsOf(cartId)).toHaveLength(1);

    // a new price gives the old hold back and takes a new one; both halves are on the ledger
    // (sorted: the give-back and the new hold share one transaction, so they share a timestamp)
    await hold(3500);
    expect(await balance(giftCard.id)).toBe(1500);
    expect((await ledger(giftCard.id)).sort()).toEqual(
      [
        ["CREDIT", 5000, "Issued"],
        ["DEBIT", 2000, "Held for checkout (returned)"],
        ["CREDIT", 2000, "Checkout hold returned"],
        ["DEBIT", 3500, "Held for checkout"],
      ].sort(),
    );
    expect(await holdsOf(cartId)).toHaveLength(1);
    expect(await ledgerSum(giftCard.id)).toBe(1500);

    // and a checkout that drops the card altogether gives all of it back
    await hold(0);
    expect(await balance(giftCard.id)).toBe(5000);
    expect(await ledgerSum(giftCard.id)).toBe(5000);
    expect(await db.giftCardHold.count({ where: { cartId, releasedAt: null } })).toBe(0);
  });

  it("a hold the sweep already gave back is taken again when the payment turns out to have succeeded", async () => {
    const v = await makeVariant("Mirror", 8000);
    const { giftCard, code } = await newCard(2000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    // the checkout expires a moment before Stripe says the card went through
    await expireHolds(cartId);
    await releaseExpiredCheckoutGiftCardHolds();
    expect(await balance(giftCard.id)).toBe(2000);

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! } });
    expect(order).toMatchObject({ financialStatus: "PAID", totalOutstanding: 0 });
    // money Stripe took is never dropped: the card pays its share again, and exactly once
    expect(await balance(giftCard.id)).toBe(0);
    expect(await db.giftCardTransaction.count({ where: { giftCardId: giftCard.id, kind: "DEBIT", orderId: order.id } })).toBe(1);
    expect(await ledgerSum(giftCard.id)).toBe(0);
  });

  /**
   * The hold is claimed before the order decides which cards it really pays with, so the two can
   * disagree — and when they do it is the ledger, not the money, that is at risk. A card deactivated
   * between the freeze and a manual completion is dropped from the order's gift card payments
   * entirely; its hold is credited back, and its DEBIT must not claim it paid for an order that has
   * no gift card transaction at all.
   */
  it("a card the order turns out not to pay with is marked returned, not used on the order", async () => {
    const v = await makeVariant("Lantern", 15000);
    const { giftCard, code } = await newCard(3000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    await beginCardPayment(storeId(), cartId);
    expect(await balance(giftCard.id)).toBe(0);

    // the merchant deactivates it while the buyer is still on the payment step
    await setGiftCardEnabled(storeId(), giftCard.id, false, null);
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.totals).toMatchObject({ total: 15000, giftCards: 0, amountDue: 15000 });

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId, view.paymentKey);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order.transactions.map((t) => [t.gateway, t.amount])).toEqual([["manual", 15000]]);

    // the money came back, and no DEBIT on this card carries this order
    expect(await balance(giftCard.id)).toBe(3000);
    expect(await db.giftCardTransaction.count({ where: { giftCardId: giftCard.id, kind: "DEBIT", orderId: order.id } })).toBe(0);
    expect((await ledger(giftCard.id)).sort()).toEqual(
      [
        ["CREDIT", 3000, "Issued"],
        ["DEBIT", 3000, "Held for checkout (returned)"],
        ["CREDIT", 3000, "Checkout hold returned"],
      ].sort(),
    );
    expect(await ledgerSum(giftCard.id)).toBe(3000);
  });

  /**
   * The other half of the same disagreement: a hold **larger** than what the card ends up paying.
   * completeWithManualPayment re-prices from the live cart rather than from the frozen snapshot, so
   * a price cut between the two leaves the hold holding more than the order needs. The difference
   * goes straight back on the card; the buyer can never be out of pocket for it.
   */
  it("gives back the part of a hold the order turns out not to need", async () => {
    const v = await makeVariant("Sideboard", 9000);
    const { giftCard, code } = await newCard(4000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    await beginCardPayment(storeId(), cartId);
    expect(await balance(giftCard.id)).toBe(0);
    expect(await holdsOf(cartId)).toEqual([{ giftCardId: giftCard.id, amount: 4000, consumedAt: null, releasedAt: null }]);

    // the merchant drops the price while the payment is open: the order now costs less than the hold
    // (1500 for the item plus the profile's 500 shipping, against a 4000 hold)
    await db.productVariant.update({ where: { id: v.id }, data: { price: 1500 } });
    const view = (await getCheckoutView(storeId(), cartId))!;
    expect(view.totals).toMatchObject({ total: 2000, giftCards: 2000, amountDue: 0 });

    const { orderToken } = await completeWithManualPayment(storeId(), cartId, FREE_PAYMENT_METHOD_ID, view.paymentKey);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { transactions: true } });
    expect(order).toMatchObject({ financialStatus: "PAID", totalOutstanding: 0 });
    expect(order.transactions.map((t) => [t.gateway, t.amount])).toEqual([["gift_card", 2000]]);

    // only what the order used stayed off the card, and the ledger still sums to the balance
    expect(await balance(giftCard.id)).toBe(2000);
    expect((await ledger(giftCard.id)).sort()).toEqual(
      [
        ["CREDIT", 4000, "Issued"],
        ["DEBIT", 4000, `Used on order ${order.name}`],
        ["CREDIT", 2000, "Checkout hold returned"],
      ].sort(),
    );
    expect(await ledgerSum(giftCard.id)).toBe(2000);
  });

  it("a balance taken by someone else after the sweep leaves the difference owed and flagged", async () => {
    const v = await makeVariant("Chair", 9000);
    const { giftCard, code } = await newCard(4000);
    const cartId = await readyCart([{ variantId: v.id, quantity: 1 }]);
    await applyDiscountCode(storeId(), cartId, code);
    const { paymentIntentId } = await beginCardPayment(storeId(), cartId);
    await expireHolds(cartId);
    await releaseExpiredCheckoutGiftCardHolds();
    // another checkout takes most of it before this payment lands
    await db.$transaction((tx) => debitGiftCard(tx, storeId(), giftCard.id, 3000, { note: "Spent elsewhere" }));

    fake.succeed(paymentIntentId);
    const { orderToken } = await finalizeCardPayment(storeId(), cartId, paymentIntentId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken! } });
    expect(order).toMatchObject({ financialStatus: "PARTIALLY_PAID", totalOutstanding: 3000 });
    const flags = await db.event.findMany({ where: { subjectType: "ORDER", subjectId: order.id, criticalAlert: true } });
    expect(flags.map((e) => e.message)).toEqual([expect.stringMatching(/covered \$10\.00 of the \$40\.00/)]);
    expect(await balance(giftCard.id)).toBe(0);
    expect(await ledgerSum(giftCard.id)).toBe(0);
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

/**
 * Buying a gift card for somebody else. The receiving end has been finished since Phase 3 and was
 * hardened in Phase 6 — the mailer already resolves the recipient's address and prints the sender's
 * message — so what is proved here is the carriage: the buyer's three fields ride a cart line's
 * `attributes` through the price freeze into `LineItem.customAttributes`, and `issueGiftCardsForOrder`
 * hands them to `issueGiftCard`.
 */
describe("buying a gift card for somebody else", () => {
  /** A cart built through the storefront's own add-to-cart, so the attributes and their key are real. */
  async function giftCart(buyer: string, adds: { variantId: string; quantity: number; gift?: { email: string; name?: string; message?: string } }[]) {
    let cartId: string | null = null;
    for (const a of adds) cartId = await addToCart(storeId(), cartId, a.variantId, a.quantity, a.gift ? giftCardRecipientAttributes(a.gift) : []);
    await setContact(storeId(), cartId!, { email: buyer, acceptsMarketing: false });
    return cartId!;
  }

  /** Pay by Cash on Delivery, mark it paid and drain the GIFT_CARD_ISSUE work by hand. */
  async function buy(cartId: string) {
    const { orderToken } = await completeWithManualPayment(storeId(), cartId, codId);
    const order = await db.order.findUniqueOrThrow({ where: { statusPageToken: orderToken }, include: { lineItems: { orderBy: { createdAt: "asc" } } } });
    await markAsPaid(storeId(), order.id, null);
    const issued = await issueGiftCardsForOrder(order.id);
    return { order, issued };
  }

  it("sends the card to the recipient the buyer named, and never to the buyer", async () => {
    const gc = await makeVariant("Gift card for a friend", 5000, { giftCard: true });
    const buyer = mailbox("buyer-one");
    const recipient = mailbox("ada");
    const cartId = await giftCart(buyer, [{ variantId: gc.id, quantity: 1, gift: { email: recipient, name: "Ada", message: "Happy birthday!" } }]);

    // the attributes are on the cart line, under a key of their own
    const cartLines = await db.cartLine.findMany({ where: { cartId } });
    expect(cartLines).toHaveLength(1);
    expect(cartLines[0].attributesKey).not.toBe("");
    expect(cartLines[0].attributes).toEqual([
      { key: "Recipient email", value: recipient },
      { key: "Recipient name", value: "Ada" },
      { key: "Gift message", value: "Happy birthday!" },
    ]);

    const { order, issued } = await buy(cartId);
    expect(issued).toBe(1);
    // they survived the price freeze: the snapshot carries them and so does the order's line
    expect(order.lineItems[0].customAttributes).toEqual(cartLines[0].attributes);

    const card = await db.giftCard.findFirstOrThrow({ where: { orderId: order.id } });
    expect(card).toMatchObject({
      recipientEmail: recipient,
      recipientPreferredName: "Ada",
      recipientMessage: "Happy birthday!",
      // the card is still the buyer's record; only where it is *sent* changed
      customerId: order.customerId,
    });

    // the merchant's timeline stops claiming the card went to the customer
    const timeline = await db.event.findFirstOrThrow({ where: { subjectType: "ORDER", subjectId: order.id, action: "gift_cards_issued" } });
    expect(timeline.message).toBe("1 gift card worth $50.00 issued and emailed to the recipient");

    const since = Date.now() - 1;
    expect((await sendNotification({ kind: "GIFT_CARD_CREATED", giftCardId: card.id }, null))?.status).toBe("SENT");
    const sent = mailTo(since, recipient);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([recipient]);
    expect(sent[0].html).toContain("Happy birthday!");
    expect(sent[0].html).toContain("Ada");
    expect(mailTo(since, buyer)).toHaveLength(0);
    await db.job.deleteMany({ where: { storeId: storeId() } });
  });

  it("two recipients are two cart lines and two cards", async () => {
    const gc = await makeVariant("Gift card for two", 2500, { giftCard: true });
    const buyer = mailbox("buyer-two");
    const first = mailbox("grace");
    const second = mailbox("alan");
    const cartId = await giftCart(buyer, [
      { variantId: gc.id, quantity: 1, gift: { email: first, name: "Grace" } },
      { variantId: gc.id, quantity: 1, gift: { email: second, name: "Alan" } },
    ]);

    const lines = await db.cartLine.findMany({ where: { cartId }, orderBy: { createdAt: "asc" } });
    expect(lines).toHaveLength(2);
    expect(lines[0].attributesKey).not.toBe(lines[1].attributesKey);
    expect(lines.map((l) => l.quantity)).toEqual([1, 1]);

    const { order, issued } = await buy(cartId);
    expect(issued).toBe(2);
    const cards = await db.giftCard.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } });
    expect(cards.map((c) => [c.recipientEmail, c.recipientPreferredName]).sort()).toEqual(
      [
        [first, "Grace"],
        [second, "Alan"],
      ].sort(),
    );
    // one card per line, not two cards on one line
    expect(new Set(cards.map((c) => c.lineItemId)).size).toBe(2);
    await db.job.deleteMany({ where: { storeId: storeId() } });
  });

  /** The timeline counts people, not cards: two cards for one person went to one recipient. */
  it("names one recipient in the singular however many cards they were sent", async () => {
    const gc = await makeVariant("Gift card pair", 2500, { giftCard: true });
    const cartId = await giftCart(mailbox("buyer-five"), [{ variantId: gc.id, quantity: 2, gift: { email: mailbox("one-person"), name: "Jo" } }]);
    const { order, issued } = await buy(cartId);
    expect(issued).toBe(2);
    const timeline = await db.event.findFirstOrThrow({ where: { subjectType: "ORDER", subjectId: order.id, action: "gift_cards_issued" } });
    expect(timeline.message).toBe("2 gift cards worth $50.00 issued and emailed to the recipient");

    // and the mixed case: one line for Jo, one the buyer kept
    const mixedCart = await giftCart(mailbox("buyer-six"), [
      { variantId: gc.id, quantity: 1, gift: { email: mailbox("jo-again") } },
      { variantId: gc.id, quantity: 1 },
    ]);
    const mixed = await buy(mixedCart);
    const mixedTimeline = await db.event.findFirstOrThrow({ where: { subjectType: "ORDER", subjectId: mixed.order.id, action: "gift_cards_issued" } });
    expect(mixedTimeline.message).toBe("2 gift cards worth $50.00 issued and emailed to the customer and the named recipient");
    await db.job.deleteMany({ where: { storeId: storeId() } });
  });

  it("adding the same recipient twice is still one line", async () => {
    const gc = await makeVariant("Gift card again", 1500, { giftCard: true });
    const same = { email: mailbox("same"), name: "Sam" };
    const cartId = await giftCart(mailbox("buyer-three"), [
      { variantId: gc.id, quantity: 1, gift: same },
      { variantId: gc.id, quantity: 1, gift: same },
    ]);
    const lines = await db.cartLine.findMany({ where: { cartId } });
    expect(lines.map((l) => l.quantity)).toEqual([2]);
  });

  it("refuses recipient fields on a product that is not a gift card", async () => {
    const v = await makeVariant("Plain mug", 1200);
    expect(await userError(addToCart(storeId(), null, v.id, 1, giftCardRecipientAttributes({ email: mailbox("nobody") })))).toBe("This product can't be sent to someone else");
  });

  /**
   * The address a shopper types, rather than one a staff form produced. Trimmed because copying an
   * address out of a mail client brings a space with it and `z.email` alone would call it invalid,
   * and folded because `GiftCard.recipientEmail` is compared with `Order.email` by exact string
   * when the mailer decides whether an erased buyer is being written to.
   */
  it("trims and folds the address the buyer typed, in the schema and in the attributes", () => {
    const parsed = giftCardRecipientSchema.parse({ email: "  Ada@Example.COM  ", name: "  Ada  ", message: "  Hi  " });
    expect(parsed).toMatchObject({ email: "ada@example.com", name: "Ada", message: "Hi" });
    expect(giftCardRecipientSchema.safeParse({ email: "not an address" }).success).toBe(false);
    // and a caller that built the attributes without the schema still cannot store a case variant
    expect(giftCardRecipientAttributes({ email: " Sam@Example.com " })).toEqual([{ key: "Recipient email", value: "sam@example.com" }]);
  });

  /**
   * `isGiftCard` is a flag on an ordinary product, and the ordinary product editor will happily tick
   * "Track quantity" on it — so "a gift card is never tracked" is a creation-time default, not an
   * invariant. Attributes are what make that matter: they split one variant across several lines,
   * and a stock check that judged each line alone would sell the same five units twice.
   */
  it("counts the cart's other lines for the same variant, so a tracked gift card can't be sold twice", async () => {
    const { id: productId } = await saveProduct(
      storeId(),
      null,
      productInput({
        title: "Tracked gift card",
        variants: [variantInput({ price: 2000, tracked: true, inventoryPolicy: "DENY", requiresShipping: false, taxable: false, weightGrams: 0, inventory: [{ locationId: ctx.location.id, available: 5 }] })],
      }),
    );
    await db.product.update({ where: { id: productId }, data: { publishedAt: new Date(), isGiftCard: true } });
    const gc = await db.productVariant.findFirstOrThrow({ where: { productId } });

    const cartId = await addToCart(storeId(), null, gc.id, 3, giftCardRecipientAttributes({ email: mailbox("tracked-ada") }));
    // a second recipient is a second line, and it is judged against what the first line already took
    expect(await userError(addToCart(storeId(), cartId, gc.id, 3, giftCardRecipientAttributes({ email: mailbox("tracked-bob") })))).toBe("Only 5 of Tracked gift card available");
    expect(await db.cartLine.count({ where: { cartId } })).toBe(1);

    // what does fit still fits: two more units for Bob make five, the shelf's worth
    await addToCart(storeId(), cartId, gc.id, 2, giftCardRecipientAttributes({ email: mailbox("tracked-bob") }));
    expect((await db.cartLine.findMany({ where: { cartId } })).map((l) => l.quantity).sort()).toEqual([2, 3]);
    // and raising an existing line is counted the same way
    const bob = await db.cartLine.findFirstOrThrow({ where: { cartId, quantity: 2 } });
    expect(await userError(updateCartLine(storeId(), cartId, bob.id, 3))).toBe("Only 5 of Tracked gift card available");
  });

  /**
   * The compatibility case. `hashSnapshot` is the payment key: a frozen PaymentIntent is matched
   * against it, so a snapshot field that appears on every line would retire every checkout that was
   * open across the deploy and tell those buyers their order had changed. `customAttributes` is
   * therefore left `undefined` rather than `[]` when a line has none, and `canonicalJson` drops it.
   */
  it("leaves a cart with no attributes hashing exactly as it did before", async () => {
    const v = await makeVariant("Teapot", 3400);
    const cartId = await readyCart([{ variantId: v.id, quantity: 2 }]);
    const snapshot = await db.$transaction(async (tx) => {
      const loaded = (await loadCheckoutContext(tx, storeId(), cartId, new Date()))!;
      return buildSnapshot(loaded, priceContext(loaded));
    });
    expect(snapshot.lines.map((l) => l.customAttributes)).toEqual([undefined]);
    expect(canonicalJson(snapshot)).not.toContain("customAttributes");

    const before: OrderSnapshot = {
      ...snapshot,
      lines: snapshot.lines.map((l) => {
        const line = { ...l };
        delete line.customAttributes;
        return line;
      }),
    };
    expect(hashSnapshot(snapshot)).toBe(hashSnapshot(before));

    // and a line that does carry them is a different payment altogether
    const gc = await makeVariant("Gift card hashed", 2000, { giftCard: true });
    const giftCartId = await giftCart(mailbox("buyer-four"), [{ variantId: gc.id, quantity: 1, gift: { email: mailbox("hash") } }]);
    const giftSnapshot = await db.$transaction(async (tx) => {
      const loaded = (await loadCheckoutContext(tx, storeId(), giftCartId, new Date()))!;
      return buildSnapshot(loaded, priceContext(loaded));
    });
    expect(giftSnapshot.lines[0].customAttributes).toEqual([{ key: "Recipient email", value: mailbox("hash") }]);
  });
});
