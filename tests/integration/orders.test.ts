import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { orderTotals, placeOrder, type PlaceOrderDiscountApplication, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderShipping, type PlaceOrderTaxLine } from "@/server/modules/orders/place";
import {
  cancelFulfillment,
  cancelOrder,
  capturePayment,
  createFulfillment,
  createRefund,
  holdFulfillmentOrder,
  markAsPaid,
  previewRefund,
  releaseFulfillmentHold,
  updateTracking,
} from "@/server/modules/orders/operations";
import { editOrder } from "@/server/modules/orders/edit";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { shipmentLocations, takeFromShipments } from "@/lib/commerce/returns";
import { buildOrderView, loadOrderExtras } from "@/app/(platform)/store/[handle]/orders/[id]/_components/order-view";
import { loadRefundPageData } from "@/app/(platform)/store/[handle]/orders/[id]/refund/data";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { handleStripeEvent } from "@/server/modules/checkout";
import { clearWebhookCache } from "@/server/modules/webhooks/subscriptions-cache";

/**
 * Order domain end to end against the real database: placeOrder (docs/PLAN.md Appendix C),
 * inventory movements (Appendix D), status machines (Appendix B) and refunds (Appendix E).
 * The operations call invalidate()/kickJobs(); both swallow the "outside a request" error, so
 * they run unmocked. Only the Stripe client is replaced by an in-memory fake (below).
 */

/** In-memory Stripe: records calls and answers like the API would for the calls operations.ts makes. */
const stripe = vi.hoisted(() => {
  const state = {
    captures: [] as { paymentIntent: string; amount: number }[],
    cancels: [] as string[],
    refunds: [] as { paymentIntent: string; amount: number }[],
    /** error = Stripe declined it (no refund exists); network = no answer (outcome unknown) */
    refundOutcome: "succeeded" as "succeeded" | "pending" | "error" | "network",
    /** runs while Stripe is "processing" a capture, e.g. the webhook recording it first */
    duringCapture: null as null | ((paymentIntentId: string, amount: number) => Promise<void>),
  };
  let seq = 0;
  const client = {
    paymentIntents: {
      async capture(id: string, params: { amount_to_capture: number }) {
        state.captures.push({ paymentIntent: id, amount: params.amount_to_capture });
        await state.duringCapture?.(id, params.amount_to_capture);
        return { id, status: "succeeded", amount_received: params.amount_to_capture, latest_charge: `ch_${id}` };
      },
      async cancel(id: string) {
        state.cancels.push(id);
        return { id, status: "canceled" };
      },
    },
    refunds: {
      async create(params: { payment_intent: string; amount: number }) {
        state.refunds.push({ paymentIntent: params.payment_intent, amount: params.amount });
        if (state.refundOutcome === "error") throw Object.assign(new Error("Your card was declined"), { type: "StripeCardError" });
        if (state.refundOutcome === "network") throw Object.assign(new Error("Request timed out"), { type: "StripeConnectionError" });
        seq += 1;
        return { id: `re_${Date.now()}_${seq}`, status: state.refundOutcome, charge: `ch_${params.payment_intent}` };
      },
    },
  };
  const reset = () => {
    state.captures = [];
    state.cancels = [];
    state.refunds = [];
    state.refundOutcome = "succeeded";
    state.duringCapture = null;
  };
  return { state, client, reset };
});

vi.mock("@/server/payments/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/payments/stripe")>()),
  getStripe: () => stripe.client,
}));

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** a second tenant, to prove nothing crosses store boundaries */
let other: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Orders");
  other = await createTestStore("Other Orders");
});
afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
});

// ───────────── builders ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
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

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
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
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

/** A single-variant product with tracked stock at the test store's location. */
async function makeVariant(title: string, opts: { price?: number; available?: number; policy?: "DENY" | "CONTINUE" } = {}) {
  const { id } = await saveProduct(
    ctx.store.id,
    null,
    product({ title, variants: [variant({ price: opts.price ?? 2500, inventoryPolicy: opts.policy ?? "DENY", inventory: [{ locationId: ctx.location.id, available: opts.available ?? 10 }] })] }),
  );
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

function line(v: Variant, quantity: number, over: Partial<PlaceOrderLine> = {}): PlaceOrderLine {
  return {
    key: v.id,
    variantId: v.id,
    productId: v.productId,
    title: v.product.title,
    variantTitle: null,
    sku: v.sku,
    vendor: v.product.vendor,
    imageUrl: null,
    quantity,
    unitPrice: v.price,
    discountedTotal: v.price * quantity,
    taxable: true,
    requiresShipping: true,
    weightGrams: 200,
    inventoryItemId: v.inventoryItemId,
    tracked: v.inventoryItem.tracked,
    inventoryPolicy: v.inventoryPolicy,
    ...over,
  };
}

const tax = (lineKey: string | null, price: number): PlaceOrderTaxLine => ({ lineKey, title: "State tax", ratePpm: 100_000, price, taxRateId: null });

const STANDARD: PlaceOrderShipping = { title: "Standard", code: "standard", handle: null, deliveryMethodType: "SHIPPING", pickupLocationId: null, originalPrice: 500, discountedPrice: 500 };

const address = { firstName: "Test", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: "United States", countryCode: "US", zip: "62701", phone: null };

const MANUAL = { kind: "manual" as const, providerId: null, gatewayName: "Cash on Delivery (COD)" };
const PAID = { kind: "paid" as const, gatewayName: "Manual" };
const card = (amount: number) => ({ kind: "stripe" as const, transactionKind: "SALE" as const, amount, paymentIntentId: `pi_test_${amount}`, chargeId: null, authorizationExpiresAt: null, providerId: null, test: true });
const piId = (label: string) => `pi_${label}_${randomUUID().slice(0, 8)}`;
/** a manual-capture card payment: authorized at checkout, captured later from the admin */
const authorization = (amount: number, paymentIntentId: string) => ({ ...card(amount), transactionKind: "AUTHORIZATION" as const, paymentIntentId });

const discountApp = (over: Partial<PlaceOrderDiscountApplication> = {}): PlaceOrderDiscountApplication => ({
  index: 0,
  type: "MANUAL",
  discountId: null,
  title: "Promo",
  code: null,
  discountClass: "ORDER",
  allocationMethod: "ACROSS",
  targetSelection: "ALL",
  targetType: "LINE_ITEM",
  valueType: "FIXED_AMOUNT",
  percentageBps: null,
  amount: null,
  ...over,
});

function orderInput(over: Partial<PlaceOrderInput> & Pick<PlaceOrderInput, "lines">): PlaceOrderInput {
  return {
    storeId: ctx.store.id,
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: MANUAL,
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
}

const place = (input: PlaceOrderInput) => db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });

// ───────────── readers ─────────────

const loadOrder = (id: string) =>
  db.order.findUniqueOrThrow({
    where: { id },
    include: {
      // rows written in one transaction can share a timestamp: tie-break on the title
      lineItems: { orderBy: [{ createdAt: "asc" }, { title: "asc" }], include: { discountAllocations: true } },
      transactions: { orderBy: { createdAt: "asc" } },
      fulfillmentOrders: { include: { lineItems: true, holds: true } },
      fulfillments: true,
      refunds: { include: { lineItems: true } },
    },
  });

const level = (inventoryItemId: string) =>
  db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId, locationId: ctx.location.id } } });

async function stock(inventoryItemId: string) {
  const l = await level(inventoryItemId);
  return { available: l.available, committed: l.committed };
}

/** Ledger rows for one item and reason, as [name, delta, quantityAfterChange] triples sorted by name, then delta. */
async function ledger(inventoryItemId: string, reason: string) {
  const rows = await db.inventoryAdjustment.findMany({ where: { inventoryItemId, reason: reason as never } });
  return rows.map((r) => [r.name, r.delta, r.quantityAfterChange] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
}

const orderEvents = (orderId: string) => db.event.findMany({ where: { subjectType: "ORDER", subjectId: orderId }, orderBy: { createdAt: "asc" } });

/** Every timeline message one action wrote for an order, oldest first. */
const messagesOfOrder = async (orderId: string, action: string) => (await orderEvents(orderId)).filter((e) => e.action === action).map((e) => e.message);

/** [kind, status, amount] of every transaction, sorted (rows written together can share a timestamp). */
const sortedTxns = (order: { transactions: { kind: string; status: string; amount: number }[] }) =>
  order.transactions.map((t) => [t.kind, t.status, t.amount] as const).sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`) || a[2] - b[2]);

const amountSpent = async (email: string) => (await db.customer.findFirstOrThrow({ where: { storeId: ctx.store.id, email } })).amountSpent;

const discrepancies = async (orderId: string) =>
  (await db.orderAdjustment.findMany({ where: { refund: { orderId }, kind: "REFUND_DISCREPANCY" } })).map((a) => a.amount).sort((a, b) => a - b);

/** Run two identical requests at once; exactly one must win and the other fail with a UserError. */
async function race(run: () => Promise<unknown>) {
  const results = await Promise.allSettled([run(), run()]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
  expect(failure.reason).toBeInstanceOf(UserError);
  return (failure.reason as Error).message;
}

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

/** Fulfill units of the order's (single) open fulfillment order, by line item id. */
async function fulfill(orderId: string, lines: { lineItemId: string; quantity: number }[]) {
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } }, include: { lineItems: true } });
  return createFulfillment(
    ctx.store.id,
    orderId,
    { fulfillmentOrderId: fo.id, lines: lines.map((l) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((x) => x.lineItemId === l.lineItemId)!.id, quantity: l.quantity })), notifyCustomer: false },
    null,
  );
}

const storeState = async () => ({
  orders: await db.order.count({ where: { storeId: ctx.store.id } }),
  customers: await db.customer.count({ where: { storeId: ctx.store.id } }),
  addresses: await db.mailingAddress.count({ where: { storeId: ctx.store.id } }),
  events: await db.event.count({ where: { storeId: ctx.store.id } }),
  inventoryMoves: await db.inventoryAdjustment.count({ where: { storeId: ctx.store.id } }),
  discountUsages: await db.discountUsage.count({ where: { storeId: ctx.store.id } }),
  nextOrderNumber: (await db.store.findUniqueOrThrow({ where: { id: ctx.store.id } })).nextOrderNumber,
});

// ───────────── tests ─────────────

describe("placeOrder (manual payment) and markAsPaid", () => {
  it("creates a pending order, commits stock, then marks it paid", async () => {
    const v = await makeVariant("Manual Tee", { price: 2500, available: 10 });
    // 3 × 25.00 + 10% tax on the line + 5.00 shipping
    const placed = await place(orderInput({ lines: [line(v, 3)], taxLines: [tax(v.id, 750)], shipping: STANDARD }));
    expect(placed.totalPrice).toBe(8750);

    let order = await loadOrder(placed.orderId);
    expect(order.name).toBe(`#${order.number}`);
    expect(order.financialStatus).toBe("PENDING");
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");
    expect([order.totalLineItemsPrice, order.subtotalPrice, order.totalShippingPrice, order.totalTax, order.totalPrice]).toEqual([7500, 7500, 500, 750, 8750]);
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentShippingPrice, order.currentTotalPrice]).toEqual([7500, 750, 500, 8750]);
    expect(order.totalOutstanding).toBe(8750);
    expect(order.totalReceived).toBe(0);
    expect(order.closedAt).toBeNull();
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount, t.gateway])).toEqual([["SALE", "PENDING", 8750, "manual"]]);
    expect(order.customerId).not.toBeNull();

    // one open fulfillment order at the location holding all 3 units
    expect(order.fulfillmentOrders).toHaveLength(1);
    const fo = order.fulfillmentOrders[0];
    expect([fo.status, fo.assignedLocationId]).toEqual(["OPEN", ctx.location.id]);
    expect(fo.lineItems.map((l) => [l.totalQuantity, l.remainingQuantity, l.inventoryItemId])).toEqual([[3, 3, v.inventoryItemId]]);

    // available −3, committed +3 with ORDER_PLACED ledger rows
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 3 });
    expect(await ledger(v.inventoryItemId, "ORDER_PLACED")).toEqual([
      ["AVAILABLE", -3, 7],
      ["COMMITTED", 3, 3],
    ]);
    const placedRows = await db.inventoryAdjustment.findMany({ where: { inventoryItemId: v.inventoryItemId, reason: "ORDER_PLACED" } });
    expect(new Set(placedRows.map((r) => r.referenceDocumentUri))).toEqual(new Set([`order:${placed.orderId}`]));

    expect((await orderEvents(placed.orderId)).map((e) => e.action)).toEqual(["placed", "sale_pending"]);
    const jobs = await db.job.findMany({ where: { storeId: ctx.store.id, type: "SEND_EMAIL" } });
    expect(jobs.map((j) => (j.payload as { kind: string; orderId: string }).kind).filter(Boolean)).toEqual(expect.arrayContaining(["ORDER_CONFIRMATION", "STAFF_NEW_ORDER"]));

    await markAsPaid(ctx.store.id, placed.orderId, null);
    order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.totalOutstanding).toBe(0);
    expect(order.totalReceived).toBe(8750);
    expect(order.netPayment).toBe(8750);
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount])).toEqual([["SALE", "SUCCESS", 8750]]);
    // paying does not touch stock
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 3 });

    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null))).toMatch(/no outstanding balance/);
  });

  it("holds unpaid manual orders and releases the hold once paid", async () => {
    const v = await makeVariant("Held Tee", { available: 5 });
    const placed = await place(orderInput({ lines: [line(v, 1)], holdUnpaid: true }));
    let order = await loadOrder(placed.orderId);
    expect(order.fulfillmentStatus).toBe("ON_HOLD");
    expect(order.fulfillmentOrders[0].status).toBe("ON_HOLD");
    expect(order.fulfillmentOrders[0].holds.map((h) => [h.reason, h.releasedAt])).toEqual([["AWAITING_PAYMENT", null]]);
    // held fulfillment orders can't be fulfilled
    const fo = order.fulfillmentOrders[0];
    expect(await userError(createFulfillment(ctx.store.id, placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: fo.lineItems[0].id, quantity: 1 }] }, null))).toMatch(/Release the hold/);

    await markAsPaid(ctx.store.id, placed.orderId, null);
    order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.fulfillmentOrders[0].status).toBe("OPEN");
    expect(order.fulfillmentOrders[0].holds[0].releasedAt).not.toBeNull();
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");
  });

  /** The order page's own view model, which is what decides whether Mark as paid is still drawn. */
  async function paymentView(orderId: string) {
    const detail = await getOrderDetail(ctx.store.id, orderId);
    if (!detail) throw new Error(`no order ${orderId}`);
    const extras = await loadOrderExtras(ctx.store.id, detail.order);
    return buildOrderView(detail, { handle: "demo", timeZone: "UTC", imageFor: extras.imageFor, customerOrdinal: extras.customerOrdinal, draftOrder: extras.draftOrder, disputes: extras.disputes, locations: extras.locations }).payment;
  }

  /**
   * A deposit, then the rest of the money — the two things a merchant taking a part-paid bank
   * transfer could not record without either lying in the ledger or waiting for the full amount.
   *
   * Three invariants, in the order they can go wrong. The **ledger**: the SUCCESS rows always sum to
   * `totalReceived`, and the pending manual row always holds exactly what is still owed, so the order
   * keeps offering Mark as paid for the remainder. The **hold**: AWAITING_PAYMENT is released by the
   * payment, so a $1 deposit releasing it would unlock a shipment nobody has paid for — only the
   * payment that clears the balance may. And the **webhook**: orders/paid is the transition into
   * PAID, not "money arrived", so a receiver hears it once, after the second payment.
   */
  it("records a part payment without releasing the payment hold, then settles the rest", async () => {
    const v = await makeVariant("Deposit Tee", { price: 6000, available: 5 });
    const placed = await place(orderInput({ email: "deposit@example.com", lines: [line(v, 2)], holdUnpaid: true }));
    let order = await loadOrder(placed.orderId);
    const total = order.totalPrice;
    expect([total, order.totalOutstanding, order.financialStatus]).toEqual([12000, 12000, "PENDING"]);
    const half = total / 2;

    const subscription = await db.webhookSubscription.create({
      data: { storeId: ctx.store.id, topic: "ORDERS_PAID", uri: "https://receiver.example/hook", sharedSecret: "not-a-real-secret", secretLast4: "0000" },
    });
    clearWebhookCache();
    const paidWebhooks = () => db.webhookDelivery.count({ where: { storeId: ctx.store.id, topic: "ORDERS_PAID" } });

    try {
      await markAsPaid(ctx.store.id, placed.orderId, null, half);

      order = await loadOrder(placed.orderId);
      expect(order.financialStatus).toBe("PARTIALLY_PAID");
      expect(order.totalReceived).toBe(half);
      expect(order.totalOutstanding).toBe(total - half);
      // one SUCCESS sale for what arrived, and the pending manual row down to what is still owed
      expect(sortedTxns(order)).toEqual([
        ["SALE", "PENDING", total - half],
        ["SALE", "SUCCESS", half],
      ]);
      const received = order.transactions.filter((t) => t.status === "SUCCESS").reduce((s, t) => s + t.amount, 0);
      expect(received).toBe(order.totalReceived);
      expect(order.transactions.find((t) => t.status === "SUCCESS")!.manualPaymentGateway).toBe(true);
      expect(await messagesOfOrder(placed.orderId, "paid")).toEqual(["Order marked as paid: $60.00 — $60.00 still owed"]);
      // the deposit buys no shipment: the hold stands, and it is still the payment's to release
      expect(order.fulfillmentOrders[0].status).toBe("ON_HOLD");
      expect(order.fulfillmentOrders[0].holds.map((h) => [h.reason, h.releasedAt])).toEqual([["AWAITING_PAYMENT", null]]);
      expect(order.fulfillmentStatus).toBe("ON_HOLD");
      expect(await userError(releaseFulfillmentHold(ctx.store.id, order.fulfillmentOrders[0].holds[0].id, null))).toMatch(/marked as paid/);
      // …and the button that records the rest is still on the page
      expect((await paymentView(placed.orderId)).canMarkAsPaid).toBe(true);
      expect(await paidWebhooks()).toBe(0);

      // one cent more than the remainder is refused, and the refusal names what is left
      expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null, total - half + 1))).toMatch(/You can record up to \$60\.00/);

      await markAsPaid(ctx.store.id, placed.orderId, null, total - half);

      order = await loadOrder(placed.orderId);
      expect(order.financialStatus).toBe("PAID");
      expect(order.totalReceived).toBe(total);
      expect(order.totalOutstanding).toBe(0);
      expect(sortedTxns(order)).toEqual([
        ["SALE", "SUCCESS", half],
        ["SALE", "SUCCESS", total - half],
      ]);
      expect(order.transactions.filter((t) => t.status === "SUCCESS").reduce((s, t) => s + t.amount, 0)).toBe(order.totalReceived);
      expect(order.fulfillmentOrders[0].status).toBe("OPEN");
      expect(order.fulfillmentOrders[0].holds[0].releasedAt).not.toBeNull();
      expect(order.fulfillmentStatus).toBe("UNFULFILLED");
      expect((await paymentView(placed.orderId)).canMarkAsPaid).toBe(false);
      // exactly once, and only on the transition into PAID
      expect(await paidWebhooks()).toBe(1);
      expect(await messagesOfOrder(placed.orderId, "paid")).toEqual(["Order marked as paid: $60.00 — $60.00 still owed", "Order marked as paid: $60.00"]);
    } finally {
      await db.webhookDelivery.deleteMany({ where: { subscriptionId: subscription.id } });
      await db.webhookSubscription.delete({ where: { id: subscription.id } });
      clearWebhookCache();
    }
  });

  it("refuses an amount that is zero, negative, fractional or more than the balance", async () => {
    const v = await makeVariant("Rounding Tee", { price: 4000, available: 3 });
    const placed = await place(orderInput({ email: "part-refusals@example.com", lines: [line(v, 1)] }));
    const order = await loadOrder(placed.orderId);
    expect(order.totalOutstanding).toBe(4000);

    for (const bad of [0, -1, -4000, 0.5, 39.99, 4000.5, 4001, Number.NaN]) {
      expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null, bad)), `amount ${bad}`).toMatch(/You can record up to \$40\.00/);
    }
    // nothing was written by any of them
    const after = await loadOrder(placed.orderId);
    expect(after.totalReceived).toBe(0);
    expect(sortedTxns(after)).toEqual([["SALE", "PENDING", 4000]]);
    expect(after.financialStatus).toBe("PENDING");
  });

  /**
   * The partly paid order with no pending manual row at all: a card authorization captured for less
   * than the order (`final_capture` releases the rest), and the buyer settles the difference by hand.
   * Nothing else on the card can answer for it — there is no pending manual SALE to settle, money
   * has arrived so `totalReceived === 0` is false, and no edit added anything — so PARTIALLY_PAID is
   * the only thing keeping "Mark as paid" on the page, and without it that money is uncollectable.
   */
  it("still offers Mark as paid after a partial capture leaves a balance and no pending row", async () => {
    const v = await makeVariant("Part Capture Tee", { price: 5000, available: 5 });
    const pi = piId("part-capture");
    const placed = await place(orderInput({ email: "part-capture@example.com", lines: [line(v, 2)], payment: authorization(10000, pi), paymentTaken: true }));

    await capturePayment(ctx.store.id, placed.orderId, 4000, null);
    let order = await loadOrder(placed.orderId);
    expect([order.financialStatus, order.totalCapturable, order.totalReceived, order.totalOutstanding]).toEqual(["PARTIALLY_PAID", 0, 4000, 6000]);
    expect(order.transactions.some((t) => t.status === "PENDING")).toBe(false);
    expect((await paymentView(placed.orderId)).canMarkAsPaid).toBe(true);

    // the rest arrives by hand, in two goes, and never more than what is left
    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null, 6001))).toMatch(/You can record up to \$60\.00/);
    await markAsPaid(ctx.store.id, placed.orderId, null, 2000);
    order = await loadOrder(placed.orderId);
    expect([order.financialStatus, order.totalReceived, order.totalOutstanding]).toEqual(["PARTIALLY_PAID", 6000, 4000]);

    await markAsPaid(ctx.store.id, placed.orderId, null);
    order = await loadOrder(placed.orderId);
    expect([order.financialStatus, order.totalReceived, order.totalOutstanding]).toEqual(["PAID", 10000, 0]);
    expect(sortedTxns(order)).toEqual([
      ["AUTHORIZATION", "SUCCESS", 10000],
      ["CAPTURE", "SUCCESS", 4000],
      ["SALE", "SUCCESS", 2000],
      ["SALE", "SUCCESS", 4000],
      ["VOID", "SUCCESS", 6000],
    ]);
    expect((await paymentView(placed.orderId)).canMarkAsPaid).toBe(false);
  });
});

describe("fulfillment", () => {
  it("fulfills partially then fully, closes once paid, and cancelling fulfillments restores everything", async () => {
    const v = await makeVariant("Fulfil Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 3)] }));
    let order = await loadOrder(placed.orderId);
    const li = order.lineItems[0];

    const f1 = await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 1 }]);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("IN_PROGRESS");
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(2);
    expect(order.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    expect(order.lineItems[0].fulfilledQuantity).toBe(1);
    expect(f1.name).toBe(`${order.name}-F1`);
    // committed −1, on-hand drops (available untouched)
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 2 });

    const f2 = await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("CLOSED");
    expect(order.fulfillmentStatus).toBe("FULFILLED");
    expect(order.lineItems[0].fulfilledQuantity).toBe(3);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 0 });
    expect(await ledger(v.inventoryItemId, "ORDER_FULFILLED")).toEqual([
      ["COMMITTED", -2, 0],
      ["COMMITTED", -1, 2],
    ]);
    // fulfilled but still unpaid: stays open
    expect(order.closedAt).toBeNull();

    await markAsPaid(ctx.store.id, placed.orderId, null);
    order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.closedAt).not.toBeNull();

    // nothing left to fulfill
    expect(await userError(createFulfillment(ctx.store.id, placed.orderId, { fulfillmentOrderId: order.fulfillmentOrders[0].id, lines: [{ fulfillmentOrderLineItemId: order.fulfillmentOrders[0].lineItems[0].id, quantity: 1 }] }, null))).toMatch(/left to fulfill/);

    // cancel the second fulfillment: 2 units go back to the FO and to committed; the order reopens
    await cancelFulfillment(ctx.store.id, f2.id, null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("IN_PROGRESS");
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(2);
    expect(order.lineItems[0].fulfilledQuantity).toBe(1);
    expect(order.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    expect(order.closedAt).toBeNull();
    expect(order.fulfillments.find((f) => f.id === f2.id)!.status).toBe("CANCELLED");
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 2 });
    expect(await ledger(v.inventoryItemId, "FULFILLMENT_CANCELLED")).toEqual([["COMMITTED", 2, 2]]);
    expect(await userError(cancelFulfillment(ctx.store.id, f2.id, null))).toMatch(/already cancelled/);

    // cancel the first one too: back to a fully open fulfillment order
    await cancelFulfillment(ctx.store.id, f1.id, null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("OPEN");
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(3);
    expect(order.lineItems[0].fulfilledQuantity).toBe(0);
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 3 });
  });

  it("rejects the same fulfillment order line listed twice", async () => {
    const v = await makeVariant("Dup Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 3)] }));
    const fo = (await loadOrder(placed.orderId)).fulfillmentOrders[0];
    const foLineId = fo.lineItems[0].id;
    expect(
      await userError(
        createFulfillment(ctx.store.id, placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: foLineId, quantity: 2 }, { fulfillmentOrderLineItemId: foLineId, quantity: 2 }] }, null),
      ),
    ).toMatch(/more than once/);
    const order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(3);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 3 });
  });

  it("cancels a fulfillment once when two requests race", async () => {
    const v = await makeVariant("Race Fulfil Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 4)] }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    const f2 = await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 6, committed: 0 });

    // a double click on "Cancel fulfillment": the second request must not restore the units again
    expect(await race(() => cancelFulfillment(ctx.store.id, f2.id, null))).toMatch(/already cancelled/);
    const order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(2);
    expect(order.fulfillmentOrders[0].status).toBe("IN_PROGRESS");
    expect(order.lineItems[0].fulfilledQuantity).toBe(2);
    expect(order.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    expect(await stock(v.inventoryItemId)).toEqual({ available: 6, committed: 2 });
    expect(await ledger(v.inventoryItemId, "FULFILLMENT_CANCELLED")).toEqual([["COMMITTED", 2, 2]]);
    expect((await orderEvents(placed.orderId)).filter((e) => e.action === "fulfillment_cancelled")).toHaveLength(1);
  });

  it("accepts only http(s) tracking links", async () => {
    const v = await makeVariant("Tracked Tee", { available: 5 });
    const placed = await place(orderInput({ lines: [line(v, 1)] }));
    const fo = (await loadOrder(placed.orderId)).fulfillmentOrders[0];
    const withUrl = (url: string) => ({ fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: fo.lineItems[0].id, quantity: 1 }], tracking: { company: "UPS", number: "1Z999", url }, notifyCustomer: false });

    // the link is rendered on the buyer's order status page and in emails
    await expect(createFulfillment(ctx.store.id, placed.orderId, withUrl("javascript:alert(document.cookie)"), null)).rejects.toThrow();
    expect((await loadOrder(placed.orderId)).fulfillments).toHaveLength(0);

    const f = await createFulfillment(ctx.store.id, placed.orderId, withUrl("https://www.ups.com/track?tracknum=1Z999"), null);
    expect((await db.fulfillmentTrackingInfo.findMany({ where: { fulfillmentId: f.id } })).map((t) => [t.company, t.number, t.url])).toEqual([["UPS", "1Z999", "https://www.ups.com/track?tracknum=1Z999"]]);
    expect(await userError(updateTracking(ctx.store.id, f.id, { number: "1Z999", url: "javascript:alert(1)" }, false, null))).toMatch(/http/);
    expect((await db.fulfillmentTrackingInfo.findMany({ where: { fulfillmentId: f.id } })).map((t) => t.url)).toEqual(["https://www.ups.com/track?tracknum=1Z999"]);
  });
});

describe("refunds", () => {
  it("refunds an unfulfilled unit (CANCEL), then a fulfilled unit (RETURN) with shipping", async () => {
    const v = await makeVariant("Refund Tee", { price: 2500, available: 10 });
    // 2 × 25.00 + 5.00 tax + 5.00 shipping = 60.00, already paid
    const placed = await place(orderInput({ lines: [line(v, 2)], taxLines: [tax(v.id, 500)], shipping: STANDARD, payment: PAID }));
    expect(placed.totalPrice).toBe(6000);
    let order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("PAID");
    const li = order.lineItems[0];
    expect(await stock(v.inventoryItemId)).toEqual({ available: 8, committed: 2 });

    const preview = await previewRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" }] });
    expect([preview.subtotal, preview.tax, preview.total, preview.maxRefundable]).toEqual([2500, 250, 2750, 6000]);

    // 1) unfulfilled unit, restocked by CANCEL: committed → available
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 1 });
    expect(await ledger(v.inventoryItemId, "REFUND_RESTOCK")).toEqual([
      ["AVAILABLE", 1, 9],
      ["COMMITTED", -1, 1],
    ]);
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(1);
    expect(order.fulfillmentOrders[0].lineItems[0].totalQuantity).toBe(1);
    expect(order.fulfillmentOrders[0].status).toBe("OPEN");
    expect([order.lineItems[0].currentQuantity, order.lineItems[0].refundedQuantity]).toEqual([1, 1]);
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentShippingPrice, order.currentTotalPrice]).toEqual([2500, 250, 500, 3250]);
    expect([order.totalRefunded, order.netPayment, order.totalOutstanding]).toEqual([2750, 3250, 0]);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");
    expect(order.refunds).toHaveLength(1);
    expect(order.refunds[0].totalRefunded).toBe(2750);
    expect(order.refunds[0].lineItems.map((r) => [r.quantity, r.restockType, r.restocked, r.subtotal, r.totalTax])).toEqual([[1, "CANCEL", true, 2500, 250]]);
    expect(order.transactions.filter((t) => t.kind === "REFUND").map((t) => [t.status, t.amount, t.gateway])).toEqual([["SUCCESS", 2750, "manual"]]);

    // ship the remaining unit: paid + fulfilled closes the order
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 1 }]);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentStatus).toBe("FULFILLED");
    expect(order.closedAt).not.toBeNull();
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 0 });

    // more than was paid → UserError, nothing written
    expect(await userError(createRefund(ctx.store.id, placed.orderId, { amount: 3251, notifyCustomer: false }, null))).toMatch(/You can refund up to \$32\.50/);
    expect(await userError(createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 2, restockType: "RETURN" }], notifyCustomer: false }, null))).toMatch(/can still be refunded/);
    expect((await loadOrder(placed.orderId)).refunds).toHaveLength(1);

    // 2) the shipped unit comes back (RETURN): available +1 only, plus the shipping
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN" }], shipping: { fullRefund: true }, notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(order.refunds.map((r) => r.totalRefunded).sort((a, b) => a - b)).toEqual([2750, 3250]);
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentShippingPrice, order.currentTotalPrice]).toEqual([0, 0, 0, 0]);
    expect([order.totalRefunded, order.totalRefundedShipping, order.netPayment, order.totalOutstanding]).toEqual([6000, 500, 0, 0]);
    expect(order.financialStatus).toBe("REFUNDED");
    expect([order.lineItems[0].currentQuantity, order.lineItems[0].refundedQuantity]).toEqual([0, 2]);
    expect(order.closedAt).not.toBeNull();

    // nothing left to refund
    expect(await userError(createRefund(ctx.store.id, placed.orderId, { amount: 1, notifyCustomer: false }, null))).toMatch(/You can refund up to \$0\.00/);
  });

  it("prorates an order-level discount through its allocations across partial refunds", async () => {
    const a = await makeVariant("Discount A", { price: 3000, available: 10 });
    const b = await makeVariant("Discount B", { price: 2000, available: 10 });
    // A: 3 × 30.00 with 10.00 of the discount, B: 1 × 20.00 with 2.00; 10% tax on the discounted lines
    const placed = await place(
      orderInput({
        lines: [line(a, 3), line(b, 1)],
        applications: [{ index: 0, type: "MANUAL", discountId: null, title: "Loyalty", code: null, discountClass: "ORDER", allocationMethod: "ACROSS", targetSelection: "ALL", targetType: "LINE_ITEM", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 1200 }],
        allocations: [
          { applicationIndex: 0, lineKey: a.id, amount: 1000 },
          { applicationIndex: 0, lineKey: b.id, amount: 200 },
        ],
        taxLines: [tax(a.id, 800), tax(b.id, 180)],
        payment: PAID,
      }),
    );
    let order = await loadOrder(placed.orderId);
    expect([order.totalLineItemsPrice, order.cartDiscountAmount, order.totalDiscounts, order.subtotalPrice, order.totalTax, order.totalPrice]).toEqual([11000, 1200, 1200, 9800, 980, 10780]);
    const [liA, liB] = order.lineItems;
    expect(liA.discountAllocations.map((x) => x.allocatedAmount)).toEqual([1000]);

    // first unit of A: 30.00 − round(10.00/3) = 26.67, tax round(8.00/3) = 2.67
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: liA.id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    let refund = order.refunds[0];
    expect(refund.totalRefunded).toBe(2934);
    expect(refund.lineItems.map((r) => [r.subtotal, r.totalTax, r.price])).toEqual([[2667, 267, 2667]]);
    expect(order.lineItems[0].discountAllocations[0].refundedAmount).toBe(333);
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentTotalDiscounts, order.currentTotalPrice]).toEqual([7133, 713, 867, 7846]);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");

    // second unit of A, not restocked: cumulative proration gives 3.34 of discount this time
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: liA.id, quantity: 1, restockType: "NO_RESTOCK" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    refund = order.refunds.find((r) => r.id !== refund.id)!;
    expect(refund.totalRefunded).toBe(2932);
    expect(refund.lineItems.map((r) => [r.subtotal, r.totalTax, r.restocked])).toEqual([[2666, 266, false]]);
    expect(order.lineItems[0].discountAllocations[0].refundedAmount).toBe(667);
    // unfulfilled units leave the FO either way; NO_RESTOCK does not return them to available
    expect(await stock(a.inventoryItemId)).toEqual({ available: 8, committed: 1 });
    expect(await ledger(a.inventoryItemId, "ORDER_LINE_REMOVED")).toEqual([["COMMITTED", -1, 1]]);

    const preview = await previewRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: liA.id, quantity: 1 }, { lineItemId: liB.id, quantity: 1 }] });
    expect(preview.lineItems.map((l) => [l.subtotal, l.totalTax])).toEqual([
      [2667, 267],
      [1800, 180],
    ]);
    expect(preview.total).toBe(4914);

    // the rest: every allocation is fully given back and the refunds add up to the order total
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: liA.id, quantity: 1, restockType: "CANCEL" }, { lineItemId: liB.id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(order.refunds.map((r) => r.totalRefunded).reduce((s, x) => s + x, 0)).toBe(10780);
    expect(order.lineItems.map((l) => l.discountAllocations[0].refundedAmount)).toEqual([1000, 200]);
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentTotalDiscounts, order.currentTotalPrice]).toEqual([0, 0, 0, 0]);
    expect(order.financialStatus).toBe("REFUNDED");
    expect(order.fulfillmentOrders[0].status).toBe("CLOSED");
    expect(order.closedAt).not.toBeNull();
    expect(await stock(a.inventoryItemId)).toEqual({ available: 9, committed: 0 });
    expect(await stock(b.inventoryItemId)).toEqual({ available: 10, committed: 0 });
  });

  it("gives product-level discounts back in currentTotalDiscounts", async () => {
    const v = await makeVariant("Sale Tee", { price: 2000, available: 10 });
    // 2 × 20.00 with a 4.00 product discount on the line
    const placed = await place(
      orderInput({
        lines: [line(v, 2, { discountedTotal: 3600 })],
        applications: [{ index: 0, type: "AUTOMATIC", discountId: null, title: "10% off tees", code: null, discountClass: "PRODUCT", allocationMethod: "ACROSS", targetSelection: "ENTITLED", targetType: "LINE_ITEM", valueType: "PERCENTAGE", percentageBps: 1000, amount: null }],
        allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 400 }],
        payment: PAID,
      }),
    );
    let order = await loadOrder(placed.orderId);
    expect([order.totalDiscounts, order.currentTotalDiscounts, order.subtotalPrice, order.totalPrice]).toEqual([400, 400, 3600, 3600]);
    expect(order.lineItems[0].totalDiscount).toBe(400);

    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: order.lineItems[0].id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect([order.totalRefunded, order.currentSubtotalPrice, order.currentTotalDiscounts, order.currentTotalPrice]).toEqual([1800, 1800, 200, 1800]);

    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: order.lineItems[0].id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect([order.totalRefunded, order.currentSubtotalPrice, order.currentTotalDiscounts, order.currentTotalPrice]).toEqual([3600, 0, 0, 0]);
    expect(order.financialStatus).toBe("REFUNDED");
  });

  it("refuses to cancel a fulfillment whose units were refunded", async () => {
    const v = await makeVariant("Returned Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    const f = await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN" }], notifyCustomer: false }, null);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 0 });

    expect(await userError(cancelFulfillment(ctx.store.id, f.id, null))).toMatch(/refunded/);
    const order = await loadOrder(placed.orderId);
    expect(order.fulfillments[0].status).toBe("SUCCESS");
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(0);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 0 });
  });

  it("refunds unshipped units before shipped ones when a partly fulfilled line comes back", async () => {
    const v = await makeVariant("Mixed Tee", { price: 1000, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 1 }]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 2 });

    // the refund screen sends RETURN once the quantity reaches into shipped units
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 3, restockType: "RETURN" }], notifyCustomer: false }, null);
    const order = await loadOrder(placed.orderId);
    // 2 unshipped units: committed → available; the shipped one: back into available
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(await ledger(v.inventoryItemId, "REFUND_RESTOCK")).toEqual([
      ["AVAILABLE", 1, 10],
      ["AVAILABLE", 2, 9],
      ["COMMITTED", -2, 0],
    ]);
    expect(order.fulfillmentOrders[0].lineItems.map((l) => [l.totalQuantity, l.remainingQuantity])).toEqual([[1, 0]]);
    expect(order.fulfillmentOrders[0].status).toBe("CLOSED");
    expect([order.lineItems[0].currentQuantity, order.lineItems[0].refundedQuantity, order.lineItems[0].fulfilledQuantity]).toEqual([0, 3, 1]);
    expect(order.refunds[0].lineItems.map((r) => [r.quantity, r.restockType, r.restocked, r.subtotal])).toEqual([[3, "RETURN", true, 3000]]);
    expect([order.financialStatus, order.totalRefunded, order.currentTotalPrice, order.totalOutstanding]).toEqual(["REFUNDED", 3000, 0, 0]);
    expect(order.closedAt).not.toBeNull();
  });

  it("keeps an order settled after a goodwill refund and a restocking fee", async () => {
    const v = await makeVariant("Goodwill Tee", { price: 2500, available: 10 });
    // 2 × 25.00 + 5.00 shipping, paid and shipped: the order is closed
    const placed = await place(orderInput({ email: "goodwill@example.com", lines: [line(v, 2)], shipping: STANDARD, payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    let order = await loadOrder(placed.orderId);
    const closedAt = order.closedAt;
    expect(closedAt).not.toBeNull();
    expect(await amountSpent("goodwill@example.com")).toBe(5500);

    // 10.00 back for a late delivery, no items: a refund discrepancy, never a balance the buyer owes
    await createRefund(ctx.store.id, placed.orderId, { amount: 1000, reason: "Late delivery", notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(await discrepancies(placed.orderId)).toEqual([1000]);
    expect([order.totalRefunded, order.netPayment, order.totalOutstanding]).toEqual([1000, 4500, 0]);
    expect([order.currentSubtotalPrice, order.currentShippingPrice, order.currentTotalPrice]).toEqual([5000, 500, 5500]);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");
    expect(order.closedAt).toEqual(closedAt);
    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null))).toMatch(/no outstanding balance/);

    // one unit comes back and is refunded 5.00 short of its price (restocking fee)
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN" }], amount: 2000, notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(await discrepancies(placed.orderId)).toEqual([-500, 1000]);
    expect([order.totalRefunded, order.netPayment, order.totalOutstanding]).toEqual([3000, 2500, 0]);
    expect([order.currentSubtotalPrice, order.currentTotalPrice]).toEqual([2500, 3000]);
    expect(order.closedAt).toEqual(closedAt);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 0 });
    // the buyer's lifetime spend follows the money: 55.00 − 10.00 − 20.00
    expect(await amountSpent("goodwill@example.com")).toBe(2500);
  });

  it("takes items off an unpaid order, then collects only the reduced balance", async () => {
    const v = await makeVariant("Unpaid Edit Tee", { price: 2500, available: 10 });
    // 2 × 25.00 + 5.00 tax + 5.00 shipping, payment pending
    const placed = await place(orderInput({ email: "unpaid-edit@example.com", lines: [line(v, 2)], taxLines: [tax(v.id, 500)], shipping: STANDARD }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    const request = { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" as const }] };
    const preview = await previewRefund(ctx.store.id, placed.orderId, request);
    expect([preview.subtotal, preview.tax, preview.total, preview.maxRefundable]).toEqual([2500, 250, 0, 0]);

    // the order page's "Restock" action on an unpaid order: a zero-amount refund
    await createRefund(ctx.store.id, placed.orderId, { ...request, notifyCustomer: true }, null);
    let order = await loadOrder(placed.orderId);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 1 });
    expect([order.currentSubtotalPrice, order.currentTotalTax, order.currentShippingPrice, order.currentTotalPrice]).toEqual([2500, 250, 500, 3250]);
    expect([order.financialStatus, order.totalOutstanding, order.totalRefunded]).toEqual(["PENDING", 3250, 0]);
    expect(order.refunds.map((r) => r.totalRefunded)).toEqual([0]);
    expect(order.transactions.map((t) => [t.kind, t.status])).toEqual([["SALE", "PENDING"]]);
    expect((await orderEvents(placed.orderId)).filter((e) => e.action === "refunded").map((e) => e.message)).toEqual(["1 item was removed from the order and restocked"]);
    // no "refund of $0.00" email for money that was never taken
    expect(await db.job.count({ where: { storeId: ctx.store.id, type: "SEND_EMAIL", payload: { path: ["refundId"], equals: order.refunds[0].id } } })).toBe(0);
    expect(await amountSpent("unpaid-edit@example.com")).toBe(3250);

    await markAsPaid(ctx.store.id, placed.orderId, null);
    order = await loadOrder(placed.orderId);
    expect(order.transactions.map((t) => [t.kind, t.status, t.amount])).toEqual([["SALE", "SUCCESS", 3250]]);
    expect([order.financialStatus, order.totalReceived, order.totalOutstanding]).toEqual(["PAID", 3250, 0]);
    expect(await amountSpent("unpaid-edit@example.com")).toBe(3250);
  });

  it("restocks returns only at one of the store's own locations", async () => {
    const v = await makeVariant("Return Desk Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 2 }]);
    const refundAt = (locationId: string) => createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN", locationId }], notifyCustomer: false }, null);

    // another tenant's location: refused, and no stock row appears there
    expect(await userError(refundAt(other.location.id))).toMatch(/location/);
    expect((await loadOrder(placed.orderId)).refunds).toHaveLength(0);
    expect(await db.inventoryLevel.count({ where: { inventoryItemId: v.inventoryItemId, locationId: other.location.id } })).toBe(0);

    // a second location of this store (not used for online orders, so routing ignores it)
    const desk = await db.location.create({ data: { storeId: ctx.store.id, name: "Returns desk", countryCode: "US", fulfillsOnlineOrders: false } });
    await refundAt(desk.id);
    const order = await loadOrder(placed.orderId);
    expect(order.refunds[0].lineItems.map((r) => r.locationId)).toEqual([desk.id]);
    const deskLevel = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: desk.id } } });
    expect([deskLevel.available, deskLevel.committed]).toEqual([1, 0]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 8, committed: 0 });
  });
});

/**
 * A line that shipped from two locations (docs/PLAN.md Appendix U: routing splits a line since
 * Phase 6, so one line item legally sits in two fulfillment orders and leaves in two parcels).
 * What comes back on a refund goes to the shelf each parcel actually shipped from — and the units
 * an earlier refund already took are attributed the same way, oldest parcel first, which is the
 * walk the order page's Fulfillments card shows.
 */
describe("restocking a refund of a line that shipped from two locations", () => {
  let annexId: string;

  beforeAll(async () => {
    annexId = (await db.location.create({ data: { storeId: ctx.store.id, name: "Annex", countryCode: "US", fulfillmentPriority: 1 } })).id;
  });

  afterAll(async () => {
    // fulfillment orders reference the location with ON DELETE RESTRICT
    await db.order.deleteMany({ where: { storeId: ctx.store.id, fulfillmentOrders: { some: { assignedLocationId: annexId } } } });
    await db.location.delete({ where: { id: annexId } });
  });

  /** A tracked variant stocked at both shelves, so a line neither can cover alone is split. */
  async function splitVariant(title: string, warehouse: number, annex: number) {
    const { id } = await saveProduct(
      ctx.store.id,
      null,
      product({
        title,
        variants: [
          variant({
            price: 1000,
            inventory: [
              { locationId: ctx.location.id, available: warehouse },
              { locationId: annexId, available: annex },
            ],
          }),
        ],
      }),
    );
    return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
  }

  /** `available` at [warehouse, annex] — the only two shelves in play. */
  async function shelves(inventoryItemId: string) {
    const rows = await db.inventoryLevel.findMany({ where: { inventoryItemId, locationId: { in: [ctx.location.id, annexId] } }, select: { locationId: true, available: true } });
    return [ctx.location.id, annexId].map((id) => rows.find((r) => r.locationId === id)?.available ?? 0);
  }

  /** [location, units] per fulfillment order line, warehouse first. */
  async function parcels(orderId: string) {
    const rows = await db.fulfillmentOrderLineItem.findMany({
      where: { fulfillmentOrder: { orderId } },
      orderBy: { fulfillmentOrder: { assignedLocation: { fulfillmentPriority: "asc" } } },
      select: { totalQuantity: true, fulfillmentOrder: { select: { assignedLocationId: true } } },
    });
    return rows.map((r) => [r.fulfillmentOrder.assignedLocationId === annexId ? "annex" : "warehouse", r.totalQuantity]);
  }

  /** Ship every open fulfillment order whole, warehouse first: one parcel per location. */
  async function shipEverything(orderId: string) {
    const fos = await db.fulfillmentOrder.findMany({
      where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } },
      orderBy: { assignedLocation: { fulfillmentPriority: "asc" } },
      include: { lineItems: true },
    });
    for (const fo of fos) {
      await createFulfillment(
        ctx.store.id,
        orderId,
        { fulfillmentOrderId: fo.id, lines: fo.lineItems.map((l) => ({ fulfillmentOrderLineItemId: l.id, quantity: l.remainingQuantity })), notifyCustomer: false },
        null,
      );
    }
  }

  /**
   * Every `available` movement a refund made, as [location, delta], warehouse first.
   *
   * Sorted here rather than read in row order on purpose: within one refund the service writes one
   * movement per location in location-id order (the order `lockStockRows` holds them in), which is
   * not parcel age and would only *look* like it because the fixture happens to create the
   * warehouse first. What proves the split is `shelves()`, which reads where the stock actually is.
   */
  async function restockMoves(inventoryItemId: string) {
    const rows = await db.inventoryAdjustment.findMany({
      where: { inventoryItemId, reason: "REFUND_RESTOCK", name: "AVAILABLE" },
      orderBy: { createdAt: "asc" },
      select: { locationId: true, delta: true },
    });
    const first = (name: string) => (name === "warehouse" ? 0 : 1);
    return rows.map((r) => [r.locationId === annexId ? "annex" : "warehouse", r.delta] as [string, number]).sort((a, b) => first(a[0]) - first(b[0]) || a[1] - b[1]);
  }

  /** The refund screen's own view of a line: the parcels it still owes back, oldest parcel first. */
  async function refundScreenLine(orderId: string, lineItemId: string) {
    const detail = await getOrderDetail(ctx.store.id, orderId);
    const suggestion = await previewRefund(ctx.store.id, orderId, { lines: [], shipping: null });
    const data = await loadRefundPageData(ctx.store.id, detail!.order, suggestion);
    return data.lines.find((l) => l.id === lineItemId)!;
  }

  /** What the screen prints under "back to where each parcel shipped from" for a draft of `units`. */
  const splitLabel = (line: Awaited<ReturnType<typeof refundScreenLine>>, units: number) => {
    const names = new Map(line.shipments.map((s) => [s.locationId, s.locationName]));
    return shipmentLocations(takeFromShipments(line.shipments, Math.max(0, units - line.unfulfilled)))
      .map((s) => `${names.get(s.locationId)} (${s.quantity})`)
      .join(", ");
  };

  /** The order page's Fulfillments card: [location, units shown, units struck through] per parcel. */
  async function shipmentCard(orderId: string) {
    const detail = await getOrderDetail(ctx.store.id, orderId);
    const extras = await loadOrderExtras(ctx.store.id, detail!.order);
    const view = buildOrderView(detail!, { handle: "demo", timeZone: "UTC", imageFor: extras.imageFor, customerOrdinal: extras.customerOrdinal, draftOrder: extras.draftOrder, disputes: extras.disputes, locations: extras.locations });
    return view.fulfillments.map((f) => [f.locationName, f.lines[0].quantity, f.lines[0].struckQuantity]);
  }

  const refundLine = (orderId: string, lineItemId: string, quantity: number, locationId: string | null = null) =>
    createRefund(ctx.store.id, orderId, { lines: [{ lineItemId, quantity, restockType: "RETURN", locationId }], notifyCustomer: false }, null);

  it("puts each parcel's units back where that parcel shipped from", async () => {
    const v = await splitVariant("Split Restock Tee", 2, 1);
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    // one line item, two shipments: neither shelf could cover three units alone
    expect(await parcels(placed.orderId)).toEqual([
      ["warehouse", 2],
      ["annex", 1],
    ]);
    await shipEverything(placed.orderId);
    expect(await shelves(v.inventoryItemId)).toEqual([0, 0]);

    // the refund screen sends no location for a line that shipped from more than one place
    await refundLine(placed.orderId, li.id, 3);

    expect(await shelves(v.inventoryItemId)).toEqual([2, 1]);
    expect(await restockMoves(v.inventoryItemId)).toEqual([
      ["warehouse", 2],
      ["annex", 1],
    ]);
    const order = await loadOrder(placed.orderId);
    // no single location on the refund line: the parcels decided, not the merchant
    expect(order.refunds[0].lineItems.map((r) => [r.quantity, r.restockType, r.restocked, r.locationId])).toEqual([[3, "RETURN", true, null]]);
    expect([order.lineItems[0].currentQuantity, order.lineItems[0].refundedQuantity]).toEqual([0, 3]);
  });

  it("sends every unit to the one location the merchant picked", async () => {
    const v = await splitVariant("Split Override Tee", 2, 1);
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await shipEverything(placed.orderId);

    // an explicit choice still wins: the merchant is holding the box and knows where it is
    await refundLine(placed.orderId, li.id, 3, annexId);

    expect(await shelves(v.inventoryItemId)).toEqual([0, 3]);
    expect(await restockMoves(v.inventoryItemId)).toEqual([["annex", 3]]);
    expect((await loadOrder(placed.orderId)).refunds[0].lineItems.map((r) => r.locationId)).toEqual([annexId]);
  });

  it("does not give the first parcel's units back twice when the refund comes in two parts", async () => {
    const v = await splitVariant("Split Twice Tee", 2, 1);
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await shipEverything(placed.orderId);

    // the refund screen offers no dropdown here and says where each parcel's units are going. The
    // sentence is about THIS refund, not about what the parcels still hold: a draft of two units is
    // the warehouse's two, and the annex — which would get nothing — is not named at all.
    const screen = await refundScreenLine(placed.orderId, li.id);
    expect(screen.shipments.map((s) => [s.locationName, s.quantity])).toEqual([
      ["Warehouse", 2],
      ["Annex", 1],
    ]);
    expect(splitLabel(screen, 2)).toBe("Warehouse (2)");
    expect(splitLabel(screen, 3)).toBe("Warehouse (2), Annex (1)");

    // two units back: both of them are the warehouse parcel's
    await refundLine(placed.orderId, li.id, 2);
    expect(await shelves(v.inventoryItemId)).toEqual([2, 0]);
    // and the order page strikes those two off the same parcel, which is what makes the split honest
    expect(await shipmentCard(placed.orderId)).toEqual([
      ["Warehouse", 0, 2],
      ["Annex", 1, null],
    ]);

    // …and the screen has forgotten the parcel it already took from: one unit left, the annex's
    const left = await refundScreenLine(placed.orderId, li.id);
    expect(left.shipments.map((s) => [s.locationName, s.quantity])).toEqual([["Annex", 1]]);

    // the last unit is the annex's, not a third warehouse unit
    await refundLine(placed.orderId, li.id, 1);
    expect(await shelves(v.inventoryItemId)).toEqual([2, 1]);
    expect(await restockMoves(v.inventoryItemId)).toEqual([
      ["warehouse", 2],
      ["annex", 1],
    ]);
    expect(await shipmentCard(placed.orderId)).toEqual([
      ["Warehouse", 0, 2],
      ["Annex", 0, 1],
    ]);
  });
});

describe("cancelOrder", () => {
  it("cancels an unpaid manual order: stock restored, payment voided, order closed", async () => {
    const v = await makeVariant("Cancel Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], shipping: STANDARD }));
    expect(await stock(v.inventoryItemId)).toEqual({ available: 8, committed: 2 });

    await cancelOrder(ctx.store.id, placed.orderId, { reason: "CUSTOMER", restock: true, notifyCustomer: false }, null);
    const order = await loadOrder(placed.orderId);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(await ledger(v.inventoryItemId, "ORDER_CANCELLED")).toEqual([
      ["AVAILABLE", 2, 10],
      ["COMMITTED", -2, 0],
    ]);
    expect(order.fulfillmentOrders.map((fo) => fo.status)).toEqual(["CANCELLED"]);
    expect(order.fulfillmentOrders[0].lineItems[0].remainingQuantity).toBe(0);
    expect(order.transactions.map((t) => [t.kind, t.status])).toEqual([["SALE", "FAILURE"]]);
    expect(order.financialStatus).toBe("VOIDED");
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");
    expect(order.cancelledAt).not.toBeNull();
    expect(order.cancelReason).toBe("CUSTOMER");
    expect(order.closedAt).not.toBeNull();
    // a cancelled order owes nothing
    expect(order.totalOutstanding).toBe(0);
    expect(order.refunds).toHaveLength(0);
    expect((await orderEvents(placed.orderId)).map((e) => e.action)).toContain("cancelled");

    expect(await userError(cancelOrder(ctx.store.id, placed.orderId, {}, null))).toMatch(/already cancelled/);
    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null))).toMatch(/Cancelled orders/);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
  });

  it("cancels a paid order by refunding and restocking every unit", async () => {
    const v = await makeVariant("Cancel Paid Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], taxLines: [tax(v.id, 500)], shipping: STANDARD, payment: PAID }));
    await cancelOrder(ctx.store.id, placed.orderId, { reason: "INVENTORY", refund: true, restock: true, notifyCustomer: false }, null);
    const order = await loadOrder(placed.orderId);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(order.refunds.map((r) => r.totalRefunded)).toEqual([6000]);
    expect(order.financialStatus).toBe("REFUNDED");
    expect([order.totalRefunded, order.currentTotalPrice, order.totalOutstanding]).toEqual([6000, 0, 0]);
    // the refund removed the units, so the FO closed before the cancellation
    expect(order.fulfillmentOrders.map((fo) => fo.status)).toEqual(["CLOSED"]);
    expect(order.cancelledAt).not.toBeNull();
    expect(order.closedAt).not.toBeNull();
  });

  it("refuses to cancel an order with fulfilled items", async () => {
    const v = await makeVariant("Shipped Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)] }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await fulfill(placed.orderId, [{ lineItemId: li.id, quantity: 1 }]);

    expect(await userError(cancelOrder(ctx.store.id, placed.orderId, { restock: true }, null))).toMatch(/fulfilled/);
    const order = await loadOrder(placed.orderId);
    expect(order.cancelledAt).toBeNull();
    expect(order.financialStatus).toBe("PENDING");
    expect(order.transactions.map((t) => t.status)).toEqual(["PENDING"]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 8, committed: 1 });
  });

  it("cancels an order once when two requests race", async () => {
    const v = await makeVariant("Race Cancel Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ email: "race-cancel@example.com", lines: [line(v, 2)] }));
    expect(await amountSpent("race-cancel@example.com")).toBe(5000);

    expect(await race(() => cancelOrder(ctx.store.id, placed.orderId, { restock: true, notifyCustomer: false }, null))).toMatch(/already cancelled/);
    const order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("VOIDED");
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(await ledger(v.inventoryItemId, "ORDER_CANCELLED")).toEqual([
      ["AVAILABLE", 2, 10],
      ["COMMITTED", -2, 0],
    ]);
    expect((await orderEvents(placed.orderId)).filter((e) => e.action === "cancelled")).toHaveLength(1);
    // nothing was paid and nothing is owed any more
    expect(await amountSpent("race-cancel@example.com")).toBe(0);
  });
});

describe("placeOrder guards", () => {
  it("rejects a DENY line beyond stock before money is taken, writing nothing", async () => {
    const v = await makeVariant("Scarce Tee", { available: 2, policy: "DENY" });
    const before = await storeState();
    const levelBefore = await level(v.inventoryItemId);

    expect(await userError(place(orderInput({ lines: [line(v, 3)] })))).toMatch(/no longer available/);

    expect(await storeState()).toEqual(before);
    const levelAfter = await level(v.inventoryItemId);
    expect([levelAfter.available, levelAfter.committed, levelAfter.updatedAt.getTime()]).toEqual([levelBefore.available, levelBefore.committed, levelBefore.updatedAt.getTime()]);
    expect(await ledger(v.inventoryItemId, "ORDER_PLACED")).toEqual([]);
  });

  it("keeps a card-paid order that oversold a DENY line, on an out-of-stock hold", async () => {
    const v = await makeVariant("Raced Tee", { price: 2500, available: 2, policy: "DENY" });
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: card(7500), paymentTaken: true }));
    const order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.fulfillmentStatus).toBe("ON_HOLD");
    expect(order.fulfillmentOrders).toHaveLength(1);
    expect(order.fulfillmentOrders[0].status).toBe("ON_HOLD");
    expect(order.fulfillmentOrders[0].holds.map((h) => [h.reason, h.reasonNotes])).toEqual([["INVENTORY_OUT_OF_STOCK", "Raced Tee"]]);
    // the stock is committed anyway (available goes negative)
    expect(await stock(v.inventoryItemId)).toEqual({ available: -1, committed: 3 });
    const critical = (await orderEvents(placed.orderId)).filter((e) => e.criticalAlert);
    expect(critical.map((e) => e.message)).toEqual([expect.stringMatching(/Not enough stock for Raced Tee/)]);
  });

  it("allows CONTINUE lines to oversell without a hold", async () => {
    const v = await makeVariant("Preorder Tee", { available: 1, policy: "CONTINUE" });
    const placed = await place(orderInput({ lines: [line(v, 3)] }));
    const order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("OPEN");
    expect(order.fulfillmentOrders[0].holds).toEqual([]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: -2, committed: 3 });
  });

  it("enforces a discount usage limit on the manual path", async () => {
    const v = await makeVariant("Coupon Tee", { price: 2500, available: 10 });
    const discount = await db.discount.create({
      data: { storeId: ctx.store.id, title: "WELCOME5", method: "CODE", type: "BASIC", discountClass: "ORDER", usageLimit: 1, valueType: "FIXED_AMOUNT", amount: 500 },
    });
    const withCode = (over: Partial<PlaceOrderInput> = {}) =>
      orderInput({
        lines: [line(v, 1)],
        applications: [{ index: 0, type: "DISCOUNT_CODE", discountId: discount.id, title: "WELCOME5", code: "WELCOME5", discountClass: "ORDER", allocationMethod: "ACROSS", targetSelection: "ALL", targetType: "LINE_ITEM", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 500 }],
        allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 500 }],
        ...over,
      });

    const first = await place(withCode());
    expect(first.totalPrice).toBe(2000);
    let d = await db.discount.findUniqueOrThrow({ where: { id: discount.id } });
    expect([d.usageCount, d.totalSales]).toEqual([1, 2000]);
    expect(await db.discountUsage.count({ where: { discountId: discount.id } })).toBe(1);
    const firstOrder = await db.order.findUniqueOrThrow({ where: { id: first.orderId }, include: { discountApplications: { include: { allocations: true } } } });
    expect(firstOrder.discountApplications.map((x) => [x.code, x.totalAllocated, x.allocations.length])).toEqual([["WELCOME5", 500, 1]]);

    const before = await storeState();
    expect(await userError(place(withCode({ email: "second@example.com" })))).toMatch(/WELCOME5 has reached its usage limit/);
    expect(await storeState()).toEqual(before);
    d = await db.discount.findUniqueOrThrow({ where: { id: discount.id } });
    expect(d.usageCount).toBe(1);

    // once a card was charged the order is kept and flagged instead
    const kept = await place(withCode({ email: "third@example.com", payment: card(2000), paymentTaken: true }));
    const critical = (await orderEvents(kept.orderId)).filter((e) => e.criticalAlert);
    expect(critical.map((e) => e.message)).toEqual([expect.stringMatching(/usage limit/)]);
    d = await db.discount.findUniqueOrThrow({ where: { id: discount.id } });
    expect(d.usageCount).toBe(2);
  });

  it("allocates gapless order numbers, skipping nothing on a failed placement", async () => {
    const v = await makeVariant("Number Tee", { available: 5 });
    const { nextOrderNumber } = await storeState();
    const a = await place(orderInput({ lines: [line(v, 1)] }));
    await userError(place(orderInput({ lines: [line(v, 50)] })));
    const b = await place(orderInput({ lines: [line(v, 1)] }));
    const [oa, ob] = await Promise.all([loadOrder(a.orderId), loadOrder(b.orderId)]);
    expect([oa.number, ob.number]).toEqual([nextOrderNumber, nextOrderNumber + 1]);
    expect([a.name, b.name]).toEqual([`#${nextOrderNumber}`, `#${nextOrderNumber + 1}`]);
    expect((await storeState()).nextOrderNumber).toBe(nextOrderNumber + 2);
  });

  it("throws on inconsistent pricing before any write when no payment was taken", async () => {
    const v = await makeVariant("Mispriced Tee", { price: 2500, available: 5 });
    // the line claims a 5.00 product discount but its allocations only add up to 3.00
    const input = orderInput({
      lines: [line(v, 2, { discountedTotal: 4500 })],
      applications: [{ index: 0, type: "AUTOMATIC", discountId: null, title: "Promo", code: null, discountClass: "PRODUCT", allocationMethod: "ACROSS", targetSelection: "ENTITLED", targetType: "LINE_ITEM", valueType: "FIXED_AMOUNT", percentageBps: null, amount: 300 }],
      allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 300 }],
    });
    expect(orderTotals(input).problems).toEqual([`line ${v.id} product discounts do not match its allocations`]);

    const before = await storeState();
    await expect(place(input)).rejects.toThrow(/Order pricing is inconsistent: line .* product discounts do not match its allocations/);
    await expect(place({ ...input, expectedTotal: 4400, allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 500 }] })).rejects.toThrow(/expected total 4400 but the parts add up to 4500/);
    // a tax line for a line that is not on the order is a pricing bug too
    await expect(place({ ...input, allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 500 }], taxLines: [tax("nope", 100)] })).rejects.toThrow(/tax line for unknown line nope/);
    expect(await storeState()).toEqual(before);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 5, committed: 0 });

    // after a card was charged the order is still recorded, with a critical event
    const kept = await place({ ...input, payment: card(4500), paymentTaken: true });
    const critical = (await orderEvents(kept.orderId)).filter((e) => e.criticalAlert);
    expect(critical.map((e) => e.message)).toEqual([expect.stringMatching(/product discounts do not match/)]);
  });

  it("flags discount allocations aimed at the wrong target and repeated line keys", async () => {
    const v = await makeVariant("Target Tee", { price: 1000, available: 5 });
    const base = orderInput({ lines: [line(v, 1)], shipping: STANDARD });
    // an order discount parked on shipping could never be given back by a refund
    expect(orderTotals({ ...base, applications: [discountApp({ amount: 200 })], allocations: [{ applicationIndex: 0, lineKey: null, amount: 200 }] }).problems).toEqual(["order discount allocated to shipping"]);
    const shippingApp = discountApp({ discountClass: "SHIPPING", targetType: "SHIPPING_LINE", amount: 200 });
    expect(orderTotals({ ...base, shipping: { ...STANDARD, discountedPrice: 300 }, applications: [shippingApp], allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 200 }] }).problems).toEqual([`shipping discount allocated to line ${v.id}`]);

    // two lines sharing a key would attach allocations, taxes and fulfillment to the wrong line
    const twice = { ...base, lines: [line(v, 1), line(v, 2)] };
    expect(orderTotals(twice).problems).toEqual([`line key ${v.id} is used more than once`]);
    const before = await storeState();
    await expect(place(twice)).rejects.toThrow(/Order pricing is inconsistent: line key .* is used more than once/);
    expect(await storeState()).toEqual(before);

    // after payment the order is kept and each line still gets its own fulfillment line
    const kept = await place({ ...twice, payment: { ...card(3500), paymentIntentId: piId("dup") }, paymentTaken: true });
    const order = await loadOrder(kept.orderId);
    expect(order.lineItems.map((l) => l.quantity).sort()).toEqual([1, 2]);
    const foLines = order.fulfillmentOrders.flatMap((fo) => fo.lineItems);
    expect(foLines.map((fl) => [order.lineItems.find((l) => l.id === fl.lineItemId)!.quantity, fl.totalQuantity]).sort()).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 2, committed: 3 });
  });

  it("never links a deleted or another store's discount to an order", async () => {
    const v = await makeVariant("Gone Coupon Tee", { price: 2500, available: 10 });
    const gone = await db.discount.create({ data: { storeId: ctx.store.id, title: "GONE10", method: "CODE", type: "BASIC", discountClass: "ORDER", valueType: "FIXED_AMOUNT", amount: 1000 } });
    await db.discount.delete({ where: { id: gone.id } });
    const foreign = await db.discount.create({ data: { storeId: other.store.id, title: "THEIRS10", method: "CODE", type: "BASIC", discountClass: "ORDER", valueType: "FIXED_AMOUNT", amount: 1000 } });
    const withDiscount = (d: { id: string; title: string }, over: Partial<PlaceOrderInput> = {}) =>
      orderInput({
        lines: [line(v, 1)],
        applications: [discountApp({ type: "DISCOUNT_CODE", discountId: d.id, title: d.title, code: d.title, amount: 1000 })],
        allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 1000 }],
        ...over,
      });

    // before payment: refused, nothing written
    const before = await storeState();
    expect(await userError(place(withDiscount(gone)))).toMatch(/GONE10 is no longer available/);
    expect(await userError(place(withDiscount(foreign)))).toMatch(/THEIRS10 is no longer available/);
    expect(await storeState()).toEqual(before);

    // after the card was charged: the order is recorded and flagged, without linking or counting the discount
    for (const d of [gone, foreign]) {
      const kept = await place(withDiscount(d, { payment: { ...card(1500), paymentIntentId: piId("coupon") }, paymentTaken: true }));
      const order = await db.order.findUniqueOrThrow({ where: { id: kept.orderId }, include: { discountApplications: { include: { allocations: true } } } });
      expect(order.totalPrice).toBe(1500);
      expect(order.discountApplications.map((a) => [a.code, a.discountId, a.totalAllocated, a.allocations.length])).toEqual([[d.title, null, 1000, 1]]);
      expect(await db.discountUsage.count({ where: { orderId: kept.orderId } })).toBe(0);
      const critical = (await orderEvents(kept.orderId)).filter((e) => e.criticalAlert);
      expect(critical.map((e) => e.message)).toEqual([expect.stringContaining(`${d.title} is no longer available`)]);
    }
    const theirs = await db.discount.findUniqueOrThrow({ where: { id: foreign.id } });
    expect([theirs.usageCount, theirs.totalSales]).toEqual([0, 0]);
  });
});

describe("card payments (Stripe mocked)", () => {
  beforeEach(() => stripe.reset());

  it("captures part of an authorization, releases the rest and refunds to the card", async () => {
    const v = await makeVariant("Card Tee", { price: 2000, available: 10 });
    const pi = piId("auth");
    const placed = await place(orderInput({ email: "card@example.com", lines: [line(v, 3)], payment: authorization(6000, pi), paymentTaken: true }));
    let order = await loadOrder(placed.orderId);
    expect(order.financialStatus).toBe("AUTHORIZED");
    expect([order.totalCapturable, order.totalReceived, order.totalOutstanding]).toEqual([6000, 0, 6000]);
    // an authorized card is captured, never marked as paid by hand (the buyer would pay twice)
    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null))).toMatch(/authorized card payment/);

    await capturePayment(ctx.store.id, placed.orderId, 4000, null);
    expect(stripe.state.captures).toEqual([{ paymentIntent: pi, amount: 4000 }]);
    order = await loadOrder(placed.orderId);
    const auth = order.transactions.find((t) => t.kind === "AUTHORIZATION")!;
    // final_capture releases the other 20.00 in Stripe: recorded as a VOID of the authorization
    expect(sortedTxns(order)).toEqual([
      ["AUTHORIZATION", "SUCCESS", 6000],
      ["CAPTURE", "SUCCESS", 4000],
      ["VOID", "SUCCESS", 2000],
    ]);
    expect(order.transactions.filter((t) => t.kind !== "AUTHORIZATION").map((t) => t.parentTransactionId)).toEqual([auth.id, auth.id]);
    expect(order.financialStatus).toBe("PARTIALLY_PAID");
    expect([order.totalCapturable, order.totalReceived, order.totalOutstanding]).toEqual([0, 4000, 2000]);
    expect(await userError(capturePayment(ctx.store.id, placed.orderId, null, null))).toMatch(/no authorized payment/);
    expect(stripe.state.captures).toHaveLength(1);

    // one unit goes back to the card
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: order.lineItems[0].id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    expect(stripe.state.refunds).toEqual([{ paymentIntent: pi, amount: 2000 }]);
    order = await loadOrder(placed.orderId);
    const refund = order.transactions.find((t) => t.kind === "REFUND")!;
    expect([refund.status, refund.amount, refund.gateway, refund.parentTransactionId]).toEqual(["SUCCESS", 2000, "stripe", order.transactions.find((t) => t.kind === "CAPTURE")!.id]);
    expect(refund.stripeRefundId).toMatch(/^re_/);
    expect(order.refunds.map((r) => r.totalRefunded)).toEqual([2000]);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");
    expect([order.totalRefunded, order.netPayment, order.currentTotalPrice, order.totalOutstanding]).toEqual([2000, 2000, 4000, 2000]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 8, committed: 2 });
    // 2 units kept: 20.00 paid and 20.00 still owed
    expect(await amountSpent("card@example.com")).toBe(4000);
  });

  it("records a capture once when the Stripe webhook got there first", async () => {
    const v = await makeVariant("Webhook Tee", { price: 1500, available: 10 });
    const pi = piId("race");
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: authorization(3000, pi), paymentTaken: true }));
    const auth = (await loadOrder(placed.orderId)).transactions[0];
    // payment_intent.succeeded is processed while our capture request is still waiting on Stripe
    stripe.state.duringCapture = async (id, amount) => {
      await db.orderTransaction.create({
        data: { storeId: ctx.store.id, orderId: placed.orderId, kind: "CAPTURE", status: "SUCCESS", amount, currencyCode: "USD", gateway: "stripe", formattedGateway: "Card", parentTransactionId: auth.id, stripePaymentIntentId: id },
      });
    };
    await capturePayment(ctx.store.id, placed.orderId, null, null);
    const order = await loadOrder(placed.orderId);
    expect(sortedTxns(order)).toEqual([
      ["AUTHORIZATION", "SUCCESS", 3000],
      ["CAPTURE", "SUCCESS", 3000],
    ]);
    expect([order.financialStatus, order.totalReceived, order.netPayment, order.totalCapturable, order.totalOutstanding]).toEqual(["PAID", 3000, 3000, 0, 0]);
  });

  it("keeps the money on the order when a card refund fails, and flags it", async () => {
    const v = await makeVariant("Declined Refund Tee", { price: 2500, available: 10 });
    const pi = piId("sale");
    const placed = await place(orderInput({ email: "declined@example.com", lines: [line(v, 2)], payment: { ...card(5000), paymentIntentId: pi }, paymentTaken: true }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];

    stripe.state.refundOutcome = "error";
    const { refundId } = await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" }], notifyCustomer: false }, null);
    let order = await loadOrder(placed.orderId);
    const failed = order.transactions.find((t) => t.kind === "REFUND")!;
    expect([failed.status, failed.amount, failed.refundId, failed.message]).toEqual(["FAILURE", 2500, refundId, "Your card was declined"]);
    expect(order.refunds.map((r) => r.totalRefunded)).toEqual([0]);
    expect([order.financialStatus, order.totalRefunded, order.netPayment, order.totalOutstanding]).toEqual(["PAID", 0, 5000, 0]);
    // items and stock move independently of the money (Appendix E)
    expect([order.lineItems[0].currentQuantity, order.currentTotalPrice]).toEqual([1, 2500]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 1 });
    const critical = (await orderEvents(placed.orderId)).filter((e) => e.criticalAlert);
    expect(critical.map((e) => e.message)).toEqual(["Card refund of $25.00 failed: Your card was declined"]);
    expect(await amountSpent("declined@example.com")).toBe(5000);

    // a refund Stripe is still processing stays pending and moves no money yet
    stripe.state.refundOutcome = "pending";
    await createRefund(ctx.store.id, placed.orderId, { amount: 1000, notifyCustomer: false }, null);
    order = await loadOrder(placed.orderId);
    expect(order.transactions.filter((t) => t.kind === "REFUND").map((t) => t.status).sort()).toEqual(["FAILURE", "PENDING"]);
    expect([order.financialStatus, order.totalRefunded, order.totalOutstanding]).toEqual(["PAID", 0, 0]);
  });

  it("voids the card authorization when an authorized order is cancelled", async () => {
    const v = await makeVariant("Void Tee", { price: 2000, available: 10 });
    const pi = piId("void");
    const placed = await place(orderInput({ email: "void@example.com", lines: [line(v, 2)], payment: authorization(4000, pi), paymentTaken: true }));
    expect(await amountSpent("void@example.com")).toBe(4000);

    await cancelOrder(ctx.store.id, placed.orderId, { reason: "DECLINED", restock: true, notifyCustomer: false }, null);
    expect(stripe.state.cancels).toEqual([pi]);
    expect(stripe.state.refunds).toEqual([]);
    const order = await loadOrder(placed.orderId);
    expect(sortedTxns(order)).toEqual([
      ["AUTHORIZATION", "SUCCESS", 4000],
      ["VOID", "SUCCESS", 4000],
    ]);
    expect([order.financialStatus, order.totalCapturable, order.totalOutstanding]).toEqual(["VOIDED", 0, 0]);
    expect(order.fulfillmentOrders.map((fo) => fo.status)).toEqual(["CANCELLED"]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
    expect(await amountSpent("void@example.com")).toBe(0);
  });
});

describe("audit fixes", () => {
  it("lets only one of two simultaneous orders take the last unit", async () => {
    const v = await makeVariant("Last Unit Tee", { available: 1 });
    const results = await Promise.allSettled([place(orderInput({ lines: [line(v, 1)] })), place(orderInput({ lines: [line(v, 1)] }))]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect(failure.reason).toBeInstanceOf(UserError);
    expect((failure.reason as Error).message).toMatch(/no longer available/);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 0, committed: 1 });
  });

  it("records one refund when the same submission arrives twice", async () => {
    const v = await makeVariant("Idempotent Tee", { price: 2000, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    const key = randomUUID();
    const request = { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" as const }], notifyCustomer: false, idempotencyKey: key };
    const [a, b] = await Promise.all([createRefund(ctx.store.id, placed.orderId, request, null), createRefund(ctx.store.id, placed.orderId, request, null)]);
    expect([a.refundId, b.refundId]).toEqual([key, key]);
    const order = await loadOrder(placed.orderId);
    expect(order.refunds).toHaveLength(1);
    expect([order.totalRefunded, order.lineItems[0].currentQuantity]).toEqual([2000, 1]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 9, committed: 1 });

    // the same key can't be replayed against another order
    const other = await place(orderInput({ lines: [line(v, 1)], payment: PAID }));
    const otherLine = (await loadOrder(other.orderId)).lineItems[0];
    expect(await userError(createRefund(ctx.store.id, other.orderId, { ...request, lines: [{ lineItemId: otherLine.id, quantity: 1, restockType: "CANCEL" }] }, null))).toMatch(/another order/);
  });

  it("an unpaid order with every item taken off owes nothing and isn't marked paid", async () => {
    const v = await makeVariant("Removed Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ email: "all-removed@example.com", lines: [line(v, 1)], shipping: STANDARD }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "CANCEL" }], shipping: { fullRefund: true }, amount: 0, notifyCustomer: false }, null);
    const order = await loadOrder(placed.orderId);
    expect([order.currentTotalPrice, order.totalOutstanding, order.totalReceived]).toEqual([0, 0, 0]);
    expect(order.financialStatus).toBe("PENDING");
    expect(order.transactions.map((t) => [t.kind, t.status, t.message])).toEqual([["SALE", "FAILURE", "No payment is due any more"]]);
    expect(await amountSpent("all-removed@example.com")).toBe(0);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 10, committed: 0 });
  });

  it("never offers money a pending card refund already promised back", async () => {
    const v = await makeVariant("Pending Refund Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: { ...card(5000), paymentIntentId: piId("pending") }, paymentTaken: true }));
    stripe.state.refundOutcome = "pending";
    await createRefund(ctx.store.id, placed.orderId, { amount: 3000, notifyCustomer: false }, null);
    expect((await previewRefund(ctx.store.id, placed.orderId, {})).maxRefundable).toBe(2000);
    expect(await userError(createRefund(ctx.store.id, placed.orderId, { amount: 2500, notifyCustomer: false }, null))).toMatch(/up to \$20\.00/);
  });

  it("keeps a paid order when its product was deleted during the payment", async () => {
    const v = await makeVariant("Vanishing Tee", { price: 1500, available: 5 });
    const input = orderInput({ lines: [line(v, 1)], payment: { ...card(1500), paymentIntentId: piId("vanished") }, paymentTaken: true });
    await db.product.delete({ where: { id: v.productId } });
    const kept = await place(input);
    const order = await loadOrder(kept.orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.lineItems.map((l) => [l.title, l.variantId, l.productId, l.quantity])).toEqual([["Vanishing Tee", null, null, 1]]);
    expect(order.fulfillmentOrders.flatMap((fo) => fo.lineItems.map((l) => l.totalQuantity))).toEqual([1]);
  });
});

describe("review fixes", () => {
  it("never captures more than the order still owes", async () => {
    const a = await makeVariant("Capture A", { price: 6000, available: 5 });
    const b = await makeVariant("Capture B", { price: 4000, available: 5 });
    const pi = piId("cap");
    const placed = await place(orderInput({ lines: [line(a, 1), line(b, 1)], payment: authorization(10000, pi), paymentTaken: true }));
    const removed = (await loadOrder(placed.orderId)).lineItems.find((l) => l.productId === b.productId)!;
    // B can't be supplied: taken off the authorized order, no money moves
    await createRefund(ctx.store.id, placed.orderId, { lines: [{ lineItemId: removed.id, quantity: 1, restockType: "CANCEL" }], amount: 0, notifyCustomer: false }, null);
    await capturePayment(ctx.store.id, placed.orderId, null, null);
    expect(stripe.state.captures).toEqual([{ paymentIntent: pi, amount: 6000 }]);
    const order = await loadOrder(placed.orderId);
    expect(sortedTxns(order)).toEqual([
      ["AUTHORIZATION", "SUCCESS", 10000],
      ["CAPTURE", "SUCCESS", 6000],
      ["VOID", "SUCCESS", 4000],
    ]);
    expect([order.financialStatus, order.totalReceived, order.totalOutstanding]).toEqual(["PAID", 6000, 0]);

    // every item taken off: nothing to capture
    const other = await place(orderInput({ lines: [line(a, 1)], payment: authorization(6000, piId("cap-none")), paymentTaken: true }));
    const only = (await loadOrder(other.orderId)).lineItems[0];
    await createRefund(ctx.store.id, other.orderId, { lines: [{ lineItemId: only.id, quantity: 1, restockType: "CANCEL" }], amount: 0, notifyCustomer: false }, null);
    expect(await userError(capturePayment(ctx.store.id, other.orderId, null, null))).toMatch(/Nothing is owed/);
  });

  it("a card refund Stripe didn't answer stays pending until Stripe reports it, and a repeated submit finishes it", async () => {
    const v = await makeVariant("Timeout Tee", { price: 2500, available: 10 });
    const pi = piId("timeout");
    const placed = await place(orderInput({ lines: [line(v, 2)], payment: { ...card(5000), paymentIntentId: pi }, paymentTaken: true }));
    stripe.state.refundOutcome = "network";
    const key = randomUUID();
    await createRefund(ctx.store.id, placed.orderId, { amount: 2000, notifyCustomer: false, idempotencyKey: key }, null);
    let order = await loadOrder(placed.orderId);
    const row = order.transactions.find((t) => t.kind === "REFUND")!;
    expect([row.status, row.stripeRefundId]).toEqual(["PENDING", null]);
    expect([order.totalRefunded, order.financialStatus]).toEqual([0, "PAID"]);
    // nothing more can be refunded than what isn't already on its way back
    expect((await previewRefund(ctx.store.id, placed.orderId, {})).maxRefundable).toBe(3000);

    // Stripe's notification (carrying our metadata) settles it
    await handleStripeEvent({
      id: "evt_refund_timeout",
      type: "refund.updated",
      data: { object: { id: "re_timeout_1", object: "refund", status: "succeeded", amount: 2000, payment_intent: pi, metadata: { refundId: key, orderId: placed.orderId, parentTransactionId: row.parentTransactionId } } },
    } as never);
    order = await loadOrder(placed.orderId);
    expect(order.transactions.find((t) => t.kind === "REFUND")).toMatchObject({ status: "SUCCESS", stripeRefundId: "re_timeout_1" });
    expect([order.totalRefunded, order.financialStatus, order.refunds[0].totalRefunded]).toEqual([2000, "PARTIALLY_REFUNDED", 2000]);

    // no answer again, then the same form is submitted a second time: the call is re-sent with the same key
    const key2 = randomUUID();
    await createRefund(ctx.store.id, placed.orderId, { amount: 1000, notifyCustomer: false, idempotencyKey: key2 }, null);
    stripe.state.refundOutcome = "succeeded";
    await createRefund(ctx.store.id, placed.orderId, { amount: 1000, notifyCustomer: false, idempotencyKey: key2 }, null);
    order = await loadOrder(placed.orderId);
    expect(order.refunds).toHaveLength(2);
    expect(order.transactions.filter((t) => t.kind === "REFUND").map((t) => t.status)).toEqual(["SUCCESS", "SUCCESS"]);
    expect(order.totalRefunded).toBe(3000);
  });

  it("refunding shipping on a cancelled order never drives its totals below zero", async () => {
    const v = await makeVariant("Cancelled Shipping Tee", { price: 2500, available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 1)], shipping: STANDARD, payment: PAID }));
    await cancelOrder(ctx.store.id, placed.orderId, { reason: "CUSTOMER", refund: false, restock: true, notifyCustomer: false }, null);
    await createRefund(ctx.store.id, placed.orderId, { shipping: { fullRefund: true }, notifyCustomer: false }, null);
    const order = await loadOrder(placed.orderId);
    expect([order.currentSubtotalPrice, order.currentShippingPrice, order.currentTotalTax, order.currentTotalPrice]).toEqual([0, 0, 0, 0]);
    expect(order.totalRefunded).toBe(500);
  });
});

// ───────────── fulfillment holds ─────────────

/**
 * A hold belongs to one fulfillment order, not to the order and not to a line item — which is what
 * makes holding one shipment of a line that ships from two locations leave the other fulfillable.
 * The transitions themselves are the engine's (Appendix B.2, unit-tested); what is pinned here is
 * that the service applies them against the real rows: the status a release returns to, the holds
 * the order writer places automatically, and the createFulfillment guard that made this screen
 * necessary in the first place.
 */
describe("fulfillment holds", () => {
  /** Every fulfillment order of an order, highest-priority location first, with all its holds. */
  const shipmentsOf = (orderId: string) =>
    db.fulfillmentOrder.findMany({
      where: { orderId },
      orderBy: [{ assignedLocation: { fulfillmentPriority: "asc" } }, { createdAt: "asc" }],
      include: { lineItems: true, holds: { orderBy: { createdAt: "asc" } } },
    });

  /** Fulfill units of one named fulfillment order (the shared `fulfill` picks the only open one). */
  async function fulfillFrom(orderId: string, fulfillmentOrderId: string, lines: { lineItemId: string; quantity: number }[]) {
    const fo = await db.fulfillmentOrder.findUniqueOrThrow({ where: { id: fulfillmentOrderId }, include: { lineItems: true } });
    return createFulfillment(
      ctx.store.id,
      orderId,
      { fulfillmentOrderId, lines: lines.map((l) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((x) => x.lineItemId === l.lineItemId)!.id, quantity: l.quantity })), notifyCustomer: false },
      null,
    );
  }

  /** A single-variant product stocked at more than one location, so routing has something to split. */
  async function makeStockedVariant(title: string, inventory: { locationId: string; available: number }[]) {
    const { id } = await saveProduct(ctx.store.id, null, product({ title, variants: [variant({ inventory })] }));
    return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
  }

  const holdsOf = (fo: { holds: { reason: string; reasonNotes: string | null; releasedAt: Date | null }[] }) =>
    fo.holds.map((h) => [h.reason, h.reasonNotes, h.releasedAt === null] as const);

  const messagesOf = async (orderId: string, action: string) => (await orderEvents(orderId)).filter((e) => e.action === action).map((e) => e.message);

  /** The order page's own view model, built the way the page builds it — the card reads this, not the rows. */
  async function orderView(orderId: string) {
    const detail = await getOrderDetail(ctx.store.id, orderId);
    if (!detail) throw new Error(`no order ${orderId}`);
    const extras = await loadOrderExtras(ctx.store.id, detail.order);
    return buildOrderView(detail, { handle: "demo", timeZone: "UTC", imageFor: extras.imageFor, customerOrdinal: extras.customerOrdinal, draftOrder: extras.draftOrder, disputes: extras.disputes, locations: extras.locations });
  }

  it("holds a shipment by hand, refuses to fulfill it, and releases it back to where it was", async () => {
    const v = await makeVariant("Hold Tee", { available: 10 });
    const placed = await place(orderInput({ lines: [line(v, 3)], payment: PAID }));
    let order = await loadOrder(placed.orderId);
    const li = order.lineItems[0];
    const foId = order.fulfillmentOrders[0].id;

    await holdFulfillmentOrder(ctx.store.id, foId, "INCORRECT_ADDRESS", "Buyer moved house", null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("ON_HOLD");
    expect(order.fulfillmentStatus).toBe("ON_HOLD");
    expect(holdsOf(order.fulfillmentOrders[0])).toEqual([["INCORRECT_ADDRESS", "Buyer moved house", true]]);
    // a hold moves no stock: the units stay committed for this order
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 3 });
    expect(await messagesOf(placed.orderId, "fulfillment_hold")).toEqual(["Fulfillment put on hold: Incorrect address — Buyer moved house"]);

    // the guard the fulfill screen has always had, now with a control that can clear it
    expect(await userError(fulfillFrom(placed.orderId, foId, [{ lineItemId: li.id, quantity: 1 }]))).toMatch(/Release the hold/);

    const first = (await shipmentsOf(placed.orderId))[0].holds[0];
    await releaseFulfillmentHold(ctx.store.id, first.id, null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("OPEN");
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");
    expect(holdsOf(order.fulfillmentOrders[0])).toEqual([["INCORRECT_ADDRESS", "Buyer moved house", false]]);
    expect(await messagesOf(placed.orderId, "fulfillment_hold_released")).toEqual(["Hold released: Incorrect address"]);

    // a partly shipped fulfillment order resumes as IN_PROGRESS, not OPEN
    await fulfillFrom(placed.orderId, foId, [{ lineItemId: li.id, quantity: 1 }]);
    await holdFulfillmentOrder(ctx.store.id, foId, "HIGH_RISK_OF_FRAUD", null, null);
    await holdFulfillmentOrder(ctx.store.id, foId, "OTHER", "Waiting for the buyer to call back", null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("ON_HOLD");
    // shipped units outrank the hold in the order's own status
    expect(order.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");

    const stacked = (await shipmentsOf(placed.orderId))[0].holds.filter((h) => h.releasedAt === null);
    expect(stacked.map((h) => h.reason)).toEqual(["HIGH_RISK_OF_FRAUD", "OTHER"]);
    // one of two released: the second hold still holds the shipment
    await releaseFulfillmentHold(ctx.store.id, stacked[0].id, null);
    expect((await shipmentsOf(placed.orderId))[0].status).toBe("ON_HOLD");
    await releaseFulfillmentHold(ctx.store.id, stacked[1].id, null);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentOrders[0].status).toBe("IN_PROGRESS");

    await fulfillFrom(placed.orderId, foId, [{ lineItemId: li.id, quantity: 2 }]);
    order = await loadOrder(placed.orderId);
    expect([order.fulfillmentOrders[0].status, order.fulfillmentStatus]).toEqual(["CLOSED", "FULFILLED"]);
    expect(await stock(v.inventoryItemId)).toEqual({ available: 7, committed: 0 });
  });

  it("holds one shipment of a split line and leaves the other one fulfillable", async () => {
    const annex = await db.location.create({ data: { storeId: ctx.store.id, name: "Hold Annex", countryCode: "US", fulfillmentPriority: 1 } });
    const v = await makeStockedVariant("Split Hold Tee", [
      { locationId: ctx.location.id, available: 3 },
      { locationId: annex.id, available: 2 },
    ]);
    const placed = await place(orderInput({ lines: [line(v, 4)], payment: PAID }));
    const li = (await loadOrder(placed.orderId)).lineItems[0];
    let fos = await shipmentsOf(placed.orderId);
    // one line item, two shipments: three units here, the fourth from the annex
    expect(fos.map((f) => [f.assignedLocationId, f.lineItems[0].lineItemId, f.lineItems[0].remainingQuantity, f.status])).toEqual([
      [ctx.location.id, li.id, 3, "OPEN"],
      [annex.id, li.id, 1, "OPEN"],
    ]);

    await holdFulfillmentOrder(ctx.store.id, fos[0].id, "HIGH_RISK_OF_FRAUD", null, null);
    let order = await loadOrder(placed.orderId);
    fos = await shipmentsOf(placed.orderId);
    expect(fos.map((f) => f.status)).toEqual(["ON_HOLD", "OPEN"]);
    // only one of the two open shipments is held, so the order is not "On hold"
    expect(order.fulfillmentStatus).toBe("UNFULFILLED");

    // the other shipment goes out while the first is still held
    await fulfillFrom(placed.orderId, fos[1].id, [{ lineItemId: li.id, quantity: 1 }]);
    order = await loadOrder(placed.orderId);
    fos = await shipmentsOf(placed.orderId);
    expect(fos.map((f) => f.status)).toEqual(["ON_HOLD", "CLOSED"]);
    expect([order.fulfillmentStatus, order.lineItems[0].fulfilledQuantity]).toEqual(["PARTIALLY_FULFILLED", 1]);
    expect(await userError(fulfillFrom(placed.orderId, fos[0].id, [{ lineItemId: li.id, quantity: 3 }]))).toMatch(/Release the hold/);

    await releaseFulfillmentHold(ctx.store.id, fos[0].holds[0].id, null);
    expect((await shipmentsOf(placed.orderId))[0].status).toBe("OPEN");
    await fulfillFrom(placed.orderId, fos[0].id, [{ lineItemId: li.id, quantity: 3 }]);
    order = await loadOrder(placed.orderId);
    expect(order.fulfillmentStatus).toBe("FULFILLED");
    expect(order.lineItems[0].fulfilledQuantity).toBe(4);
  });

  it("refuses a hold on a fulfilled shipment, on a cancelled order and from another store", async () => {
    const v = await makeVariant("Closed Hold Tee", { available: 10 });
    const shipped = await place(orderInput({ lines: [line(v, 1)], payment: PAID }));
    const li = (await loadOrder(shipped.orderId)).lineItems[0];
    await fulfill(shipped.orderId, [{ lineItemId: li.id, quantity: 1 }]);
    const closed = (await shipmentsOf(shipped.orderId))[0];
    expect(closed.status).toBe("CLOSED");
    expect(await userError(holdFulfillmentOrder(ctx.store.id, closed.id, "OTHER", null, null))).toMatch(/already been fulfilled/);

    const cancelled = await place(orderInput({ lines: [line(v, 1)] }));
    const cancelledFo = (await shipmentsOf(cancelled.orderId))[0];
    await cancelOrder(ctx.store.id, cancelled.orderId, { reason: "CUSTOMER", refund: false, restock: true, notifyCustomer: false }, null);
    expect(await userError(holdFulfillmentOrder(ctx.store.id, cancelledFo.id, "OTHER", null, null))).toMatch(/Cancelled orders/);

    // another tenant cannot reach it at all
    const open = await place(orderInput({ lines: [line(v, 1)], payment: PAID }));
    const openFo = (await shipmentsOf(open.orderId))[0];
    expect(await userError(holdFulfillmentOrder(other.store.id, openFo.id, "OTHER", null, null))).toMatch(/not found/);
    // and the system's own reasons are not staff's to write
    await expect(holdFulfillmentOrder(ctx.store.id, openFo.id, "AWAITING_PAYMENT" as never, null, null)).rejects.toThrow();
    expect((await shipmentsOf(open.orderId))[0].holds).toEqual([]);
  });

  it("keeps the automatic holds automatic: payment holds wait for the money, stock holds can be released", async () => {
    const v = await makeVariant("Automatic Hold Tee", { available: 1, policy: "DENY" });
    const unpaid = await place(orderInput({ lines: [line(v, 1)], holdUnpaid: true }));
    const payHold = (await shipmentsOf(unpaid.orderId))[0].holds[0];
    expect(payHold.reason).toBe("AWAITING_PAYMENT");
    // staff cannot hand-release an order into a shipment nobody has paid for
    expect(await userError(releaseFulfillmentHold(ctx.store.id, payHold.id, null))).toMatch(/marked as paid/);
    await markAsPaid(ctx.store.id, unpaid.orderId, null);
    expect((await shipmentsOf(unpaid.orderId))[0].status).toBe("OPEN");
    expect(await userError(releaseFulfillmentHold(ctx.store.id, payHold.id, null))).toMatch(/already been released/);

    // the out-of-stock hold the order writer places on the Stripe path has no automatic release, so
    // staff clear it themselves once the stock is found
    const oversold = await place(orderInput({ lines: [line(v, 2)], payment: card(5000), paymentTaken: true }));
    const stockHold = (await shipmentsOf(oversold.orderId))[0];
    expect([stockHold.status, stockHold.holds[0].reason]).toEqual(["ON_HOLD", "INVENTORY_OUT_OF_STOCK"]);
    await releaseFulfillmentHold(ctx.store.id, stockHold.holds[0].id, null);
    const order = await loadOrder(oversold.orderId);
    expect([order.fulfillmentOrders[0].status, order.fulfillmentStatus]).toEqual(["OPEN", "UNFULFILLED"]);
    expect(await messagesOf(oversold.orderId, "fulfillment_hold_released")).toEqual(["Hold released: Inventory out of stock"]);
  });

  it("releases back to SCHEDULED while the fulfil date is still ahead, and to OPEN once it has passed", async () => {
    const v = await makeVariant("Scheduled Hold Tee", { available: 5 });
    const placed = await place(orderInput({ lines: [line(v, 1)], payment: PAID }));
    const foId = (await shipmentsOf(placed.orderId))[0].id;
    // Nothing writes fulfillAt yet — scheduling is the deferred half of this cluster — so the branch
    // in statusAfterHoldReleased is pinned here against a date written by hand, and a release that
    // stopped honouring it would be caught before the scheduling screen exists to notice.
    await db.fulfillmentOrder.update({ where: { id: foId }, data: { fulfillAt: new Date(Date.now() + 7 * 86_400_000) } });
    await holdFulfillmentOrder(ctx.store.id, foId, "OTHER", null, null);
    await releaseFulfillmentHold(ctx.store.id, (await shipmentsOf(placed.orderId))[0].holds[0].id, null);
    let order = await loadOrder(placed.orderId);
    expect([order.fulfillmentOrders[0].status, order.fulfillmentStatus]).toEqual(["SCHEDULED", "SCHEDULED"]);

    await db.fulfillmentOrder.update({ where: { id: foId }, data: { fulfillAt: new Date(Date.now() - 86_400_000) } });
    await holdFulfillmentOrder(ctx.store.id, foId, "OTHER", null, null);
    const held = (await shipmentsOf(placed.orderId))[0].holds.filter((h) => h.releasedAt === null);
    await releaseFulfillmentHold(ctx.store.id, held[0].id, null);
    order = await loadOrder(placed.orderId);
    expect([order.fulfillmentOrders[0].status, order.fulfillmentStatus]).toEqual(["OPEN", "UNFULFILLED"]);
  });

  /**
   * A payment hold on an order that owes nothing.
   *
   * `markAsPaid` releases AWAITING_PAYMENT holds, and refuses an order with no outstanding balance —
   * so a balance that reaches zero any other way (here: an edit takes the priced line off an unpaid
   * order) leaves a hold that the automatic path can no longer clear. The order page's card hides
   * the Release button for every hold it thinks the payment owns, so the flag it reads has to mean
   * "the payment will clear this", not "the payment path placed it", or the shipment is ON_HOLD for
   * ever with no control anywhere that can move it.
   */
  it("offers a hand release for a payment hold once the order owes nothing", async () => {
    const priced = await makeVariant("Zero Balance Tee", { available: 5 });
    const free = await makeVariant("Free Gift", { price: 0, available: 5 });
    const placed = await place(orderInput({ email: "zero-balance@example.com", lines: [line(priced, 1), line(free, 1)], holdUnpaid: true }));
    let fo = (await shipmentsOf(placed.orderId))[0];
    expect([fo.status, fo.holds[0].reason, fo.holds[0].releasedAt]).toEqual(["ON_HOLD", "AWAITING_PAYMENT", null]);
    // while there is a balance the card points at Mark as paid, and the hold refuses a hand release
    expect((await orderView(placed.orderId)).fulfillmentOrders[0].holds.map((h) => h.releasedByPayment)).toEqual([true]);
    expect(await userError(releaseFulfillmentHold(ctx.store.id, fo.holds[0].id, null))).toMatch(/marked as paid/);

    const pricedLine = (await loadOrder(placed.orderId)).lineItems.find((l) => l.variantId === priced.id)!;
    await editOrder(ctx.store.id, placed.orderId, { id: randomUUID(), additions: [], removals: [{ lineItemId: pricedLine.id, quantity: 1 }] }, null);

    const order = await loadOrder(placed.orderId);
    expect(order.totalOutstanding).toBe(0);
    fo = (await shipmentsOf(placed.orderId))[0];
    expect([fo.status, fo.holds.filter((h) => h.releasedAt === null).map((h) => h.reason)]).toEqual(["ON_HOLD", ["AWAITING_PAYMENT"]]);
    // the automatic release has nothing left to do, so it is not the way out any more
    expect(await userError(markAsPaid(ctx.store.id, placed.orderId, null))).toMatch(/no outstanding balance/);

    // …and the card now offers Release, which is exactly what the service will allow
    expect((await orderView(placed.orderId)).fulfillmentOrders[0].holds.map((h) => [h.reason, h.releasedByPayment])).toEqual([["Awaiting payment", false]]);
    await releaseFulfillmentHold(ctx.store.id, fo.holds[0].id, null);
    expect((await shipmentsOf(placed.orderId))[0].status).toBe("OPEN");
    expect(await messagesOf(placed.orderId, "fulfillment_hold_released")).toEqual(["Hold released: Awaiting payment"]);
  });

  it("says who held the shipment and who released it, staff member or app", async () => {
    const v = await makeVariant("Attributed Hold Tee", { available: 4 });
    const placed = await place(orderInput({ lines: [line(v, 1)], payment: PAID }));
    const foId = (await shipmentsOf(placed.orderId))[0].id;

    await holdFulfillmentOrder(ctx.store.id, foId, "OTHER", "Buyer asked us to wait", { kind: "user", id: "staff-dana", name: "Dana Reed" });
    // a bare user id is an actor too (staff/actor.ts), and it is what the Admin API's services pass
    await releaseFulfillmentHold(ctx.store.id, (await shipmentsOf(placed.orderId))[0].holds[0].id, "staff-morgan");

    const rows = (await orderEvents(placed.orderId)).filter((e) => e.action.startsWith("fulfillment_hold"));
    expect(rows.map((e) => [e.action, e.userId, e.attributeToUser, e.attributeToApp])).toEqual([
      ["fulfillment_hold", "staff-dana", true, false],
      ["fulfillment_hold_released", "staff-morgan", true, false],
    ]);

    // and an app acting through the Admin API is named as the app, not as whoever made its token
    await holdFulfillmentOrder(ctx.store.id, foId, "HIGH_RISK_OF_FRAUD", null, { kind: "app", title: "Fraud Watch" });
    const byApp = (await orderEvents(placed.orderId)).filter((e) => e.action === "fulfillment_hold").at(-1)!;
    expect([byApp.userId, byApp.attributeToUser, byApp.attributeToApp, byApp.appTitle]).toEqual([null, false, true, "Fraud Watch"]);
  });
});
