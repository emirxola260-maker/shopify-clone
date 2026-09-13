import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { orderTotals, placeOrder, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderShipping, type PlaceOrderTaxLine } from "@/server/modules/orders/place";
import { cancelFulfillment, cancelOrder, createFulfillment, createRefund, markAsPaid, previewRefund } from "@/server/modules/orders/operations";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

/**
 * Order domain end to end against the real database: placeOrder (docs/PLAN.md Appendix C),
 * inventory movements (Appendix D), status machines (Appendix B) and refunds (Appendix E).
 * The operations call invalidate()/kickJobs(); both swallow the "outside a request" error,
 * so nothing is mocked here.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Orders");
});
afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: ctx.store.id } });
  await ctx.cleanup();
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
      lineItems: { orderBy: { createdAt: "asc" }, include: { discountAllocations: true } },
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

/** Ledger rows for one item and reason, as sorted [name, delta, quantityAfterChange] triples. */
async function ledger(inventoryItemId: string, reason: string) {
  const rows = await db.inventoryAdjustment.findMany({ where: { inventoryItemId, reason: reason as never } });
  return rows.map((r) => [r.name, r.delta, r.quantityAfterChange] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

const orderEvents = (orderId: string) => db.event.findMany({ where: { subjectType: "ORDER", subjectId: orderId }, orderBy: { createdAt: "asc" } });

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
      ["COMMITTED", -1, 2],
      ["COMMITTED", -2, 0],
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
});
