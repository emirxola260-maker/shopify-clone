import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { cancelOrder, createFulfillment, createRefund, markAsPaid, setOrdersArchived } from "@/server/modules/orders/operations";
import { createReturn } from "@/server/modules/orders/returns";
import { editOrder, getOrderEditState, previewOrderEdit } from "@/server/modules/orders/edit";
import { createSubscription, deleteSubscription } from "@/server/modules/webhooks";
import { renderNotificationPreview } from "@/server/modules/notifications";
import { NOTIFICATIONS, SENDABLE_KINDS, kindFromSlug, notificationSlug } from "@/server/modules/notifications/catalog";
import { saveNotificationSchema } from "@/server/modules/notifications/validation";
import { EMITTED_TOPICS, topicWire } from "@/server/modules/webhooks/topics";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { NEVER_SENT } from "../support/webhook-secrets";

/**
 * Order editing against the real database (docs/PLAN.md Appendix Q). Orders are paid manually, so
 * nothing here talks to Stripe.
 *
 * The thing worth proving over and over: the two halves of an edit are independent. What was added
 * becomes a balance the customer owes; what was removed goes back through the refund engine; and
 * the order's own columns end up saying exactly that.
 */

/**
 * The window between the edit's transactions, on purpose. `before` runs after the additions have
 * committed and before the refund starts — a real shipment in there, refused by the real guard —
 * and `crashAfter` kills the edit once the refund has committed. Both are off unless a test arms
 * them, so every other test here runs the untouched service.
 */
const refundHook = vi.hoisted(() => ({ before: null as null | (() => Promise<void>), crashAfter: false }));
vi.mock("@/server/modules/orders/operations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/modules/orders/operations")>();
  return {
    ...actual,
    createRefund: async (...args: Parameters<typeof actual.createRefund>) => {
      const before = refundHook.before;
      refundHook.before = null;
      if (before) await before();
      const result = await actual.createRefund(...args);
      if (refundHook.crashAfter) {
        refundHook.crashAfter = false;
        throw new Error("the process died after the refund committed");
      }
      return result;
    },
  };
});

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Order edits");
  other = await createTestStore("Other edits");
});
afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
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

async function makeVariant(title: string, opts: { available?: number; tracked?: boolean; price?: number; policy?: "DENY" | "CONTINUE"; storeId?: string; locationId?: string } = {}) {
  const storeId = opts.storeId ?? ctx.store.id;
  const locationId = opts.locationId ?? ctx.location.id;
  const tracked = opts.tracked ?? true;
  const { id } = await saveProduct(
    storeId,
    null,
    productInput({
      title,
      variants: [variantInput({ tracked, price: opts.price ?? 2500, inventoryPolicy: opts.policy ?? "DENY", inventory: tracked ? [{ locationId, available: opts.available ?? 10 }] : [] })],
    }),
  );
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

function orderLine(v: Variant, quantity: number): PlaceOrderLine {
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
  };
}

const address = { firstName: "Test", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: "United States", countryCode: "US", zip: "62701", phone: null };

function place(lines: PlaceOrderLine[], over: Partial<PlaceOrderInput> = {}) {
  const input: PlaceOrderInput = {
    storeId: ctx.store.id,
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines,
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "paid", gatewayName: "Manual" },
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

/** A paid order of `quantity` units of one new variant. */
async function sold(title: string, quantity: number, opts: Parameters<typeof makeVariant>[1] = {}) {
  const v = await makeVariant(title, opts);
  const placed = await place([orderLine(v, quantity)]);
  const line = await db.lineItem.findFirstOrThrow({ where: { orderId: placed.orderId } });
  return { v, orderId: placed.orderId, lineId: line.id, total: placed.totalPrice };
}

const level = (v: Variant) => db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id } } });
const orderRow = (orderId: string) => db.order.findUniqueOrThrow({ where: { id: orderId } });
const lineRows = (orderId: string) => db.lineItem.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
const actions = async (orderId: string) => (await db.event.findMany({ where: { subjectType: "ORDER", subjectId: orderId }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
const ledgerFor = (orderId: string) => db.inventoryAdjustment.findMany({ where: { referenceDocumentUri: `order:${orderId}` }, orderBy: [{ createdAt: "asc" }, { name: "asc" }] });

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

const edit = (orderId: string, input: Record<string, unknown>, storeId = ctx.store.id) => editOrder(storeId, orderId, { id: crypto.randomUUID(), ...input }, null);

/** Fulfil units of the order's open fulfillment order, by line item id. */
async function fulfil(orderId: string, lines: { lineItemId: string; quantity: number }[]) {
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } }, include: { lineItems: true } });
  return createFulfillment(
    ctx.store.id,
    orderId,
    { fulfillmentOrderId: fo.id, lines: lines.map((l) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((x) => x.lineItemId === l.lineItemId)!.id, quantity: l.quantity })), notifyCustomer: false },
    null,
  );
}

// ───────────── adding ─────────────

describe("adding an item to a paid order", () => {
  it("writes the line, commits its stock and leaves exactly its price owed", async () => {
    const { orderId, total } = await sold("Edit Tee", 2);
    const extra = await makeVariant("Edit Mug", { price: 1200, available: 5 });
    const before = await level(extra);
    const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });

    const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 2 }] });
    expect(result.added).toEqual({ subtotal: 2400, tax: 0, total: 2400 });
    expect(result.amountDue).toBe(2400);
    expect(result.amountRefunded).toBe(0);
    expect(result.refundId).toBeNull();

    const lines = await lineRows(orderId);
    expect(lines).toHaveLength(2);
    const added = lines.find((l) => l.orderEditId)!;
    expect(added).toMatchObject({ orderEditId: result.orderEditId, quantity: 2, currentQuantity: 2, originalUnitPrice: 1200, discountedTotal: 2400, totalDiscount: 0, fulfilledQuantity: 0 });

    const order = await orderRow(orderId);
    // additions raise the as-placed columns as well as the current ones: the order page prints them
    expect(order.totalPrice).toBe(total + 2400);
    expect(order.currentTotalPrice).toBe(total + 2400);
    expect(order.totalLineItemsPrice).toBe(total + 2400);
    expect(order.financialStatus).toBe("PARTIALLY_PAID");
    expect(order.totalOutstanding).toBe(2400);
    expect(order.totalWeightGrams).toBe(200 * 2 + 200 * 2);

    // it joined the order's own open fulfillment order rather than making a second shipment
    expect(await db.fulfillmentOrder.count({ where: { orderId } })).toBe(1);
    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { fulfillmentOrderId: fo.id, lineItemId: added.id } });
    expect(foLine).toMatchObject({ totalQuantity: 2, remainingQuantity: 2, inventoryItemId: extra.inventoryItemId });

    const after = await level(extra);
    expect(after.available).toBe(before.available - 2);
    expect(after.committed).toBe(before.committed + 2);
    const ledger = await ledgerFor(orderId);
    expect(ledger.filter((r) => r.inventoryItemId === extra.inventoryItemId).map((r) => [r.name, r.delta, r.reason])).toEqual([
      ["AVAILABLE", -2, "ORDER_PLACED"],
      ["COMMITTED", 2, "ORDER_PLACED"],
    ]);
    expect(await actions(orderId)).toContain("edited");
    const event = await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } });
    expect(event.message).toBe("Order edited: added 2 × Edit Mug ($24.00 owed)");
  });

  it("is collected to the cent by Mark as paid, and no more", async () => {
    const { orderId, total } = await sold("Collect Tee", 1);
    const extra = await makeVariant("Collect Mug", { price: 1500 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect((await orderRow(orderId)).totalOutstanding).toBe(1500);

    await markAsPaid(ctx.store.id, orderId, null);
    const order = await orderRow(orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.totalOutstanding).toBe(0);
    expect(order.totalReceived).toBe(total + 1500);
  });

  it("taxes the added line at today's rates, on a tax line that carries the order", async () => {
    const rate = await db.taxRate.create({ data: { storeId: ctx.store.id, countryCode: "US", provinceCode: "IL", title: "IL state tax", ratePpm: 62_500, position: 0 } });
    try {
      const { orderId } = await sold("Taxed Tee", 1);
      const extra = await makeVariant("Taxed Mug", { price: 1000 });
      const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
      expect(result.added).toEqual({ subtotal: 1000, tax: 63, total: 1063 });

      const added = (await lineRows(orderId)).find((l) => l.orderEditId)!;
      const taxLines = await db.taxLine.findMany({ where: { lineItemId: added.id } });
      // orderId is required, and is also what the order page's payment card sums
      expect(taxLines.map((t) => [t.orderId, t.title, t.ratePpm, t.price])).toEqual([[orderId, "IL state tax", 62_500, 63]]);
      const order = await orderRow(orderId);
      expect(order.totalTax).toBe(63);
      expect(order.totalOutstanding).toBe(1063);
    } finally {
      await db.taxRate.delete({ where: { id: rate.id } });
    }
  });

  it("prices the added line in the order's market, not at the raw catalogue price", async () => {
    const v = await makeVariant("Market Tee", { price: 2000 });
    // the buyer paid +20% for everything on this order; an added item costs the same +20%
    const placed = await place([{ ...orderLine(v, 1), unitPrice: 2400, discountedTotal: 2400 }], { marketPriceAdjustmentBps: 2000 });
    const extra = await makeVariant("Market Mug", { price: 1000 });
    const result = await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect(result.added.subtotal).toBe(1200);
    const added = (await lineRows(placed.orderId)).find((l) => l.orderEditId)!;
    expect(added.originalUnitPrice).toBe(1200);
  });

  it("makes a pickup order's added line join a PICK_UP fulfillment order at the pickup location", async () => {
    const pickup = await db.location.create({ data: { storeId: ctx.store.id, name: "Counter", countryCode: "US" } });
    try {
      const v = await makeVariant("Pickup Tee", { locationId: pickup.id });
      const placed = await place([orderLine(v, 1)], {
        shipping: { title: "Pickup", code: "pickup", handle: null, deliveryMethodType: "PICK_UP", pickupLocationId: pickup.id, originalPrice: 0, discountedPrice: 0 },
      });
      const extra = await makeVariant("Pickup Mug", { price: 900, locationId: pickup.id });
      const result = await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
      const added = (await lineRows(placed.orderId)).find((l) => l.orderEditId)!;
      const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
      expect(foLine.fulfillmentOrder.deliveryMethodType).toBe("PICK_UP");
      expect(foLine.fulfillmentOrder.assignedLocationId).toBe(pickup.id);
      expect(await db.fulfillmentOrder.count({ where: { orderId: placed.orderId } })).toBe(1);
      expect(result.added.subtotal).toBe(900);
      const stock = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: extra.inventoryItemId, locationId: pickup.id } } });
      expect(stock.committed).toBe(1);
    } finally {
      await db.order.deleteMany({ where: { storeId: ctx.store.id, shippingLines: { some: { pickupLocationId: pickup.id } } } });
      await db.location.delete({ where: { id: pickup.id } });
    }
  });

  it("reopens a closed order on a fulfillment order of its own", async () => {
    const { orderId, lineId } = await sold("Closed Tee", 1);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 1 }]);
    const closed = await orderRow(orderId);
    expect(closed.closedAt).not.toBeNull();
    const oldFo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });
    expect(oldFo.status).toBe("CLOSED");

    // nothing open to join, so the added line is routed the way placeOrder routes a new order's
    const extra = await makeVariant("Closed Mug", { price: 900 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });

    const after = await orderRow(orderId);
    expect(after.closedAt).toBeNull();
    expect(after.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    const added = (await lineRows(orderId)).find((l) => l.orderEditId)!;
    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
    expect(foLine.fulfillmentOrder.id).not.toBe(oldFo.id);
    expect(foLine.fulfillmentOrder).toMatchObject({ status: "OPEN", deliveryMethodType: "SHIPPING", assignedLocationId: ctx.location.id });
    expect((await level(extra)).committed).toBe(1);
  });

  it("raises what the customer has spent, before the money arrives", async () => {
    const v = await makeVariant("Spender Tee", { price: 3000 });
    const placed = await place([orderLine(v, 1)], { email: "spender@example.com" });
    const customer = await db.customer.findFirstOrThrow({ where: { storeId: ctx.store.id, email: "spender@example.com" } });
    const before = customer.amountSpent;
    const extra = await makeVariant("Spender Mug", { price: 1100 });
    await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).amountSpent).toBe(before + 1100);
  });
});

// ───────────── removing ─────────────

describe("removing an unshipped unit", () => {
  it("refunds it through the refund engine and puts it back into stock", async () => {
    const { v, orderId, lineId, total } = await sold("Remove Tee", 2);
    const before = await level(v);

    const result = await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(result.amountDue).toBe(0);
    expect(result.amountRefunded).toBe(2500);
    expect(result.removed.total).toBe(2500);

    const refund = await db.refund.findUniqueOrThrow({ where: { id: result.refundId! }, include: { lineItems: true, orderEdit: true } });
    // the edit id is the refund id: one key for the whole submission
    expect(refund.id).toBe(result.orderEditId);
    expect(refund.orderEdit?.id).toBe(result.orderEditId);
    expect(refund.totalRefunded).toBe(2500);
    expect(refund.lineItems.map((l) => [l.quantity, l.restockType])).toEqual([[1, "CANCEL"]]);
    // no discrepancy adjustment: the refund was for exactly what came off
    expect(await db.orderAdjustment.count({ where: { refundId: refund.id } })).toBe(0);

    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ quantity: 2, currentQuantity: 1, refundedQuantity: 1, fulfilledQuantity: 0 });
    const order = await orderRow(orderId);
    // removals lower only the current columns; the as-placed total still says what was ordered
    expect(order.totalPrice).toBe(total);
    expect(order.currentTotalPrice).toBe(total - 2500);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");

    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: lineId } });
    expect(foLine).toMatchObject({ totalQuantity: 1, remainingQuantity: 1 });
    const after = await level(v);
    expect(after.available).toBe(before.available + 1);
    expect(after.committed).toBe(before.committed - 1);
    const restock = await db.inventoryAdjustment.findMany({ where: { referenceDocumentUri: `refund:${refund.id}` }, orderBy: { name: "asc" } });
    expect(restock.map((r) => [r.name, r.delta, r.reason])).toEqual([
      ["AVAILABLE", 1, "REFUND_RESTOCK"],
      ["COMMITTED", -1, "REFUND_RESTOCK"],
    ]);
  });

  it("refuses units that have shipped, and never touches fulfilledQuantity", async () => {
    const { orderId, lineId } = await sold("Shipped Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Only 1 of Shipped Tee can be removed");

    const extra = await makeVariant("Shipped Mug", { price: 800 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ fulfilledQuantity: 2, currentQuantity: 2, refundedQuantity: 1 });
    expect((await orderRow(orderId)).fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
  });
});

// ───────────── both halves at once ─────────────

describe("one save that adds and removes", () => {
  it("owes for what was added and refunds what was removed, without netting them", async () => {
    const { v, orderId, lineId, total } = await sold("Both Tee", 2);
    const extra = await makeVariant("Both Mug", { price: 1800 });
    const beforeTee = await level(v);
    const beforeMug = await level(extra);

    const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(result.amountDue).toBe(1800);
    expect(result.amountRefunded).toBe(2500);

    const order = await orderRow(orderId);
    expect(order.totalPrice).toBe(total + 1800);
    expect(order.currentTotalPrice).toBe(total + 1800 - 2500);
    // the customer owes exactly the added item; the removed one went back on the original payment
    expect(order.totalOutstanding).toBe(1800);
    expect(order.totalRefunded).toBe(2500);

    expect((await level(v)).available).toBe(beforeTee.available + 1);
    expect((await level(extra)).available).toBe(beforeMug.available - 1);
    const event = await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } });
    expect(event.message).toBe("Order edited: added 1 × Both Mug ($18.00 owed); removed 1 × Both Tee ($25.00 refunded)");
  });
});

// ───────────── idempotency ─────────────

describe("the edit id is the idempotency key", () => {
  it("changes nothing when the same submission arrives twice", async () => {
    const { orderId, lineId } = await sold("Replay Tee", 2);
    const extra = await makeVariant("Replay Mug", { price: 1000 });
    const input = { id: crypto.randomUUID(), additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    const first = await editOrder(ctx.store.id, orderId, input, null);
    const snapshot = await orderRow(orderId);
    const second = await editOrder(ctx.store.id, orderId, input, null);

    expect(second).toEqual(first);
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(1);
    expect(await db.refund.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(1);
    const after = await orderRow(orderId);
    expect({ total: after.totalPrice, current: after.currentTotalPrice, outstanding: after.totalOutstanding, refunded: after.totalRefunded }).toEqual({
      total: snapshot.totalPrice,
      current: snapshot.currentTotalPrice,
      outstanding: snapshot.totalOutstanding,
      refunded: snapshot.totalRefunded,
    });
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
  });
});

// ───────────── the balance the screen promises ─────────────

describe("what the customer owes afterwards", () => {
  it("is what the screen said it would be on an order nothing was paid for", async () => {
    const v = await makeVariant("Owed Tee", { price: 2500 });
    // cash on delivery: the balance is the whole order and no money can come back
    const placed = await place([orderLine(v, 2)], { payment: { kind: "manual", providerId: null, gatewayName: "Cash on delivery" } });
    const lineId = (await lineRows(placed.orderId))[0].id;
    const extra = await makeVariant("Owed Mug", { price: 1200 });
    expect((await orderRow(placed.orderId)).totalOutstanding).toBe(5000);

    const request = { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };
    const plan = await previewOrderEdit(ctx.store.id, placed.orderId, request);
    // nothing was received, so the removed unit takes itself off the balance instead of being refunded
    expect(plan.amountToRefund).toBe(0);
    expect(plan.removed.total).toBe(2500);
    expect(plan.newTotalOutstanding).toBe(5000 + 1200 - 2500);

    const result = await edit(placed.orderId, request);
    expect(result.amountRefunded).toBe(0);
    const order = await orderRow(placed.orderId);
    // the number on the screen is the number that was written
    expect(order.totalOutstanding).toBe(plan.newTotalOutstanding);
    expect(order.currentTotalPrice).toBe(3700);
    expect(order.totalRefunded).toBe(0);
    expect(order.financialStatus).toBe("PENDING");
  });

  it("is what the screen said it would be on a paid one", async () => {
    const { orderId, lineId } = await sold("Owed Paid Tee", 2);
    const extra = await makeVariant("Owed Paid Mug", { price: 1200 });
    const request = { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };
    const plan = await previewOrderEdit(ctx.store.id, orderId, request);
    expect(plan.amountToRefund).toBe(2500);
    expect(plan.newTotalOutstanding).toBe(1200);
    await edit(orderId, request);
    expect((await orderRow(orderId)).totalOutstanding).toBe(plan.newTotalOutstanding);
  });
});

// ───────────── an attempt that died halfway ─────────────

describe("an edit that is interrupted between its transactions", () => {
  it("leaves the added items on the order, and the same id finishes it instead of adding them twice", async () => {
    const { orderId, lineId } = await sold("Window Tee", 2);
    const extra = await makeVariant("Window Mug", { price: 1100, available: 5 });
    const beforeMug = await level(extra);
    const id = crypto.randomUUID();

    // the additions commit, then a shipment goes out before the refund can run
    refundHook.before = async () => void (await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]));
    const message = await userError(editOrder(ctx.store.id, orderId, { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] }, null));
    expect(message).toContain("Window Tee has been fulfilled since this was prepared.");
    // and it says so, because telling the merchant to start again would add the mug a second time
    expect(message).toContain("already on this order");

    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).toBeNull();
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
    expect(await actions(orderId)).not.toContain("edited");

    // the retry is the same submission: it resumes the edit rather than starting a second one
    const finished = await editOrder(ctx.store.id, orderId, { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [] }, null);
    expect(finished.orderEditId).toBe(id);
    expect(finished.added.total).toBe(1100);
    expect(finished.removed.total).toBe(0);
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);
    // the stock the first attempt committed was never committed again
    expect((await level(extra)).available).toBe(beforeMug.available - 1);
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe("Order edited: added 1 × Window Mug ($11.00 owed)");
  });

  it("prices only the half a save would still write, and refuses an item picked after the refusal", async () => {
    const { orderId, lineId } = await sold("Drift Tee", 2);
    const mug = await makeVariant("Drift Mug", { price: 1500 });
    const cap = await makeVariant("Drift Cap", { price: 800, available: 5 });
    const capBefore = await level(cap);
    const id = crypto.randomUUID();
    const draft = { additions: [{ variantId: mug.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    const first = await previewOrderEdit(ctx.store.id, orderId, draft);
    expect([first.added.total, first.amountToRefund, first.newOrderTotal]).toEqual([1500, 2500, 6500]);

    // the additions commit, the refund is refused, and the screen keeps this submission's id
    refundHook.before = async () => {
      throw new UserError("The refund was declined.");
    };
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...draft }, null))).toContain("already on this order");
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);

    // The same draft, previewed with that id. The mug is on the order now and inside its totals, so
    // pricing the draft in full would promise $15.00 more than a save can write.
    const resumed = await previewOrderEdit(ctx.store.id, orderId, draft, id);
    expect(resumed.resuming).toMatchObject({ added: { subtotal: 1500, total: 1500 }, refunded: false });
    expect(resumed.resuming!.additions.map((a) => [a.name, a.quantity, a.total])).toEqual([["Drift Mug", 1, 1500]]);
    expect([resumed.added.total, resumed.amountDue]).toEqual([0, 0]);
    expect([resumed.newOrderTotal, resumed.amountToRefund]).toEqual([6500, 2500]);
    expect(resumed.errors).toEqual([]);

    // an item picked after the refusal belongs to no half of this edit, and is named rather than dropped
    const withCap = { additions: [...draft.additions, { variantId: cap.id, quantity: 1 }], removals: draft.removals };
    const locked = await previewOrderEdit(ctx.store.id, orderId, withCap, id);
    expect(locked.errors.map((e) => e.code)).toEqual(["RESUME_ADDITIONS_LOCKED"]);
    expect(locked.errors[0].message).toContain("Drift Cap");
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...withCap }, null))).toContain("Drift Cap");
    expect((await level(cap)).available).toBe(capBefore.available);

    // and what the save writes is what the resumed preview said
    const saved = await editOrder(ctx.store.id, orderId, { id, ...draft }, null);
    expect([saved.added.total, saved.removed.total, saved.amountRefunded]).toEqual([1500, 2500, 2500]);
    const order = await orderRow(orderId);
    expect([order.totalPrice, order.currentTotalPrice]).toEqual([resumed.newOrderTotal, resumed.newCurrentTotal]);
    expect(order.totalOutstanding).toBe(resumed.newTotalOutstanding);
    expect((await lineRows(orderId)).filter((l) => l.variantId === cap.id)).toHaveLength(0);
  });

  it("finishes an edit whose refund committed before the last transaction ran", async () => {
    const { orderId, lineId } = await sold("Resume Tee", 2);
    const extra = await makeVariant("Resume Mug", { price: 900 });
    const id = crypto.randomUUID();
    const request = { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    refundHook.crashAfter = true;
    await expect(editOrder(ctx.store.id, orderId, request, null)).rejects.toThrow("the process died after the refund committed");
    // the money is back and the items are off, but nothing says the edit happened
    expect((await db.refund.findUniqueOrThrow({ where: { id } })).totalRefunded).toBe(2500);
    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).toBeNull();
    expect(await actions(orderId)).not.toContain("edited");

    // saving again re-plans nothing: the removals it would re-plan have already been applied
    const finished = await editOrder(ctx.store.id, orderId, request, null);
    expect(finished).toMatchObject({ orderEditId: id, refundId: id, amountDue: 900, amountRefunded: 2500 });
    expect(finished.removed.total).toBe(2500);
    const applied = await db.orderEdit.findUniqueOrThrow({ where: { id } });
    expect(applied.appliedAt).not.toBeNull();
    expect([applied.refundId, applied.addedTotal, applied.removedTotal]).toEqual([id, 900, 2500]);
    expect(await db.refund.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(1);
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 1, refundedQuantity: 1 });
    // the timeline describes the whole edit, although this attempt planned neither half of it
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe(
      "Order edited: added 1 × Resume Mug ($9.00 owed); removed 1 × Resume Tee ($25.00 refunded)",
    );
  });
});

// ───────────── more than one location ─────────────

describe("a store with a second location", () => {
  it("routes an added line to a location that has it instead of refusing it where the order sits", async () => {
    const second = await db.location.create({ data: { storeId: ctx.store.id, name: "Second shelf", countryCode: "US", fulfillmentPriority: 5 } });
    const orderIds: string[] = [];
    try {
      const { orderId } = await sold("Two Sites Tee", 1);
      orderIds.push(orderId);
      const openFo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });
      expect(openFo.assignedLocationId).toBe(ctx.location.id);

      // stocked only at the shelf the order's fulfillment order is not at
      const far = await makeVariant("Far Mug", { price: 700, available: 6, locationId: second.id });
      const plan = await previewOrderEdit(ctx.store.id, orderId, { additions: [{ variantId: far.id, quantity: 2 }], removals: [] });
      expect(plan.errors).toEqual([]);

      await edit(orderId, { additions: [{ variantId: far.id, quantity: 2 }] });
      const added = (await lineRows(orderId)).find((l) => l.variantId === far.id)!;
      const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
      // a shipment of its own, from the shelf that can actually send it
      expect(foLine.fulfillmentOrder.id).not.toBe(openFo.id);
      expect(foLine.fulfillmentOrder).toMatchObject({ status: "OPEN", deliveryMethodType: "SHIPPING", assignedLocationId: second.id });
      const there = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: far.inventoryItemId, locationId: second.id } } });
      expect([there.available, there.committed]).toEqual([4, 2]);
      expect(await db.inventoryLevel.count({ where: { inventoryItemId: far.inventoryItemId, locationId: ctx.location.id, NOT: { available: 0 } } })).toBe(0);

      // an item no location can supply still joins the order's open shipment rather than opening one
      // for nothing: CONTINUE means the merchant has said oversellling is fine
      const nowhere = await makeVariant("Nowhere Mug", { price: 400, available: 0, policy: "CONTINUE" });
      await edit(orderId, { additions: [{ variantId: nowhere.id, quantity: 1 }] });
      const oversold = (await lineRows(orderId)).find((l) => l.variantId === nowhere.id)!;
      const oversoldFo = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: oversold.id }, include: { fulfillmentOrder: true } });
      expect(oversoldFo.fulfillmentOrderId).toBe(openFo.id);
      expect((await level(nowhere)).available).toBe(-1);
      expect(await db.fulfillmentOrder.count({ where: { orderId } })).toBe(2);
    } finally {
      await db.order.deleteMany({ where: { id: { in: orderIds } } });
      await db.location.delete({ where: { id: second.id } });
    }
  });
});

// ───────────── guards ─────────────

describe("what an edit refuses", () => {
  it("refuses a cancelled order, an archived one and another store's", async () => {
    const { orderId } = await sold("Guard Tee", 1);
    const extra = await makeVariant("Guard Mug", { price: 500 });
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }, other.store.id))).toBe("Order not found");

    await setOrdersArchived(ctx.store.id, [orderId], true, null);
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }))).toBe("Unarchive this order before editing it");
    await setOrdersArchived(ctx.store.id, [orderId], false, null);

    await cancelOrder(ctx.store.id, orderId, { reason: "STAFF", refund: true, restock: true, notifyCustomer: false }, null);
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }))).toBe("Cancelled orders can't be edited");
  });

  it("refuses a DENY variant that is short of stock, and writes nothing at all", async () => {
    const { orderId } = await sold("Deny Tee", 1);
    const short = await makeVariant("Deny Mug", { price: 700, available: 1 });
    const before = await level(short);
    expect(await userError(edit(orderId, { additions: [{ variantId: short.id, quantity: 4 }] }))).toBe("Only 1 of Deny Mug available");
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(0);
    expect((await level(short)).available).toBe(before.available);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(0);
  });

  it("lets a CONTINUE variant oversell, as the storefront would", async () => {
    const { orderId } = await sold("Oversell Tee", 1);
    const oversell = await makeVariant("Oversell Mug", { price: 700, available: 1, policy: "CONTINUE" });
    await edit(orderId, { additions: [{ variantId: oversell.id, quantity: 3 }] });
    expect((await level(oversell)).available).toBe(-2);
  });

  it("refuses an edit that asks for nothing", async () => {
    const { orderId } = await sold("Nothing Tee", 1);
    expect(await userError(edit(orderId, { additions: [], removals: [] }))).toBe("Add or remove at least one item");
  });

  it("refuses an edit whose units have shipped since the plan was made, in both places that check", async () => {
    const { orderId, lineId } = await sold("Race Tee", 2);
    // the plan the screen shows is made here…
    const plan = await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [{ lineItemId: lineId, quantity: 2 }] });
    expect(plan.errors).toEqual([]);
    // …and a shipment goes out before it is saved
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Race Tee can't be removed: it has shipped or is on a return");
    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ currentQuantity: 2, refundedQuantity: 0, fulfilledQuantity: 2 });

    // the same guard again inside the refund, for the window between the edit's transactions: the
    // plan the merchant saw is the contract, and a shipment in that window voids it
    const refusal = createRefund(
      ctx.store.id,
      orderId,
      { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL" }], amount: null, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
      null,
      { expectFulfilled: { [lineId]: 0 } },
    );
    expect(await userError(refusal)).toBe("Race Tee has been fulfilled since this was prepared.");
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
  });

  it("leaves the units a live return is holding where they are", async () => {
    const { orderId, lineId } = await sold("Return Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2, reason: "UNWANTED" }], note: null, requested: false }, null);

    // 3 ordered, 2 shipped and on their way back: only the unshipped one can come off
    const state = await getOrderEditState(ctx.store.id, orderId);
    expect(state.lines[0]).toMatchObject({ quantity: 3, fulfilledQuantity: 2, removable: 1 });
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Only 1 of Return Tee can be removed");
    await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 2, fulfilledQuantity: 2, refundedQuantity: 1 });
    expect(await db.return.count({ where: { orderId, status: "OPEN" } })).toBe(1);
  });

  it("still offers the unshipped unit once a return's refund has settled the shipped ones", async () => {
    const { orderId, lineId } = await sold("Settled Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2, reason: "UNWANTED" }], note: null, requested: false }, null);
    await createRefund(
      ctx.store.id,
      orderId,
      { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 2, restockType: "NO_RESTOCK" }], amount: 5000, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
      null,
    );

    // the state a settled return leaves: currentQuantity is now *below* fulfilledQuantity, and the
    // return holds units the refund has already taken off the line. Neither makes the third unit —
    // never shipped, still on the open fulfillment order — any less removable.
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ quantity: 3, currentQuantity: 1, fulfilledQuantity: 2, refundedQuantity: 2 });
    const state = await getOrderEditState(ctx.store.id, orderId);
    expect(state.lines[0]).toMatchObject({ quantity: 1, fulfilledQuantity: 2, removable: 1 });
    expect((await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] })).errors).toEqual([]);

    await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 0, refundedQuantity: 3 });
  });
});

// ───────────── webhooks ─────────────

describe("webhooks", () => {
  afterEach(async () => {
    const queued = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, select: { jobId: true } });
    await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
    await db.job.deleteMany({ where: { id: { in: queued.map((q) => q.jobId).filter((id): id is string => Boolean(id)) } } });
  });

  it("emits order_edits/create once and orders/updated exactly once, however many transactions it took", async () => {
    // an endpoint that is never called: the delivery rows are what this test is about
    const subs = [
      await createSubscription(ctx.store.id, { topic: "ORDER_EDITS_CREATE", uri: "http://127.0.0.1:9/edits", enabled: true }),
      await createSubscription(ctx.store.id, { topic: "ORDERS_UPDATED", uri: "http://127.0.0.1:9/updated", enabled: true }),
      await createSubscription(ctx.store.id, { topic: "REFUNDS_CREATE", uri: "http://127.0.0.1:9/refunds", enabled: true }),
    ];
    try {
      const { orderId, lineId } = await sold("Hook Tee", 2);
      const extra = await makeVariant("Hook Mug", { price: 1300 });
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
      const rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      const topics = rows.map((r) => topicWire(r.topic));
      // one edit, one refund, and — the guarantee — one single orders/updated for the whole save
      expect(topics.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(topics.filter((t) => t === "order_edits/create")).toHaveLength(1);
      expect(topics.filter((t) => t === "refunds/create")).toHaveLength(1);

      const envelope = rows.find((r) => topicWire(r.topic) === "order_edits/create")!.payload as unknown as { data: Record<string, unknown> };
      expect(envelope.data).toMatchObject({
        id: result.orderEditId,
        orderId,
        currencyCode: "USD",
        addedTotal: 1300,
        removedTotal: 2500,
        refundId: result.refundId,
        refundedAmount: 2500,
        orderTotalOutstanding: 1300,
      });
      expect((envelope.data.addedLineItems as Record<string, unknown>[])[0]).toMatchObject({ quantity: 1, originalUnitPrice: 1300, title: "Hook Mug" });
      expect((envelope.data.removedLineItems as Record<string, unknown>[])[0]).toMatchObject({ lineItemId: lineId, quantity: 1, restockType: "CANCEL" });
      // nothing secret travels — the whole deny-list, the way the webhooks and returns suites hold it
      const json = JSON.stringify(envelope);
      for (const secret of NEVER_SENT) expect(json, `the order_edits/create payload mentions ${secret}`).not.toContain(secret);
    } finally {
      for (const s of subs) await deleteSubscription(ctx.store.id, s.subscription.id, null);
    }
  });

  it("never calls a removal a shipment, and still says the money moved", async () => {
    // every topic the platform emits, so a topic that should not have gone out is visible here
    const subs = [];
    for (const topic of EMITTED_TOPICS) subs.push(await createSubscription(ctx.store.id, { topic, uri: `http://127.0.0.1:9/${topic.toLowerCase()}`, enabled: true }));
    const sent = async () => {
      const rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      return rows.map((r) => topicWire(r.topic));
    };
    try {
      const { orderId, lineId } = await sold("Ladder Tee", 2);
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      // one unit really ships: that is progress, and it gets the specific topic instead of an update
      await fulfil(orderId, [{ lineItemId: lineId, quantity: 1 }]);
      const shipping = await sent();
      expect(shipping).toContain("orders/partially_fulfilled");
      expect(shipping).not.toContain("orders/updated");
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      // now the last *unshipped* unit is refunded off. Nothing ships, so nothing is fulfilled —
      // although the derived status rises to FULFILLED, because nothing remains to ship.
      await createRefund(
        ctx.store.id,
        orderId,
        { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL" }], amount: null, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
        null,
      );
      expect((await orderRow(orderId)).fulfillmentStatus).toBe("FULFILLED");
      const removing = await sent();
      expect(removing).not.toContain("orders/fulfilled");
      expect(removing).not.toContain("orders/partially_fulfilled");
      // and the update the false shipment topic used to swallow: financialStatus, totalRefunded and
      // currentTotalPrice all moved, and orders/updated is the only topic that carries them
      expect(removing.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(removing.filter((t) => t === "refunds/create")).toHaveLength(1);

      // the same through an edit's removal half
      const { orderId: editedId, lineId: editedLine } = await sold("Ladder Mug", 2, { price: 1200 });
      await fulfil(editedId, [{ lineItemId: editedLine, quantity: 1 }]);
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
      await edit(editedId, { removals: [{ lineItemId: editedLine, quantity: 1 }] });
      const edited = await sent();
      expect(edited).not.toContain("orders/fulfilled");
      expect(edited.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(edited.filter((t) => t === "order_edits/create")).toHaveLength(1);
    } finally {
      for (const s of subs) await deleteSubscription(ctx.store.id, s.subscription.id, null);
    }
  });
});

// ───────────── notification ─────────────

describe("notifying the customer", () => {
  it("queues one ORDER_EDITED email when asked, and none when not", async () => {
    const { orderId } = await sold("Email Tee", 1);
    const extra = await makeVariant("Email Mug", { price: 600 });
    const quiet = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect(await db.job.count({ where: { storeId: ctx.store.id, type: "SEND_EMAIL", uniqueKey: `order-edited:${quiet.orderEditId}` } })).toBe(0);

    const loud = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], notifyCustomer: true });
    const job = await db.job.findFirstOrThrow({ where: { storeId: ctx.store.id, uniqueKey: `order-edited:${loud.orderEditId}` } });
    expect(job.payload).toMatchObject({ kind: "ORDER_EDITED", orderId, orderEditId: loud.orderEditId });
    await db.job.deleteMany({ where: { storeId: ctx.store.id, type: "SEND_EMAIL" } });
  });
});

// ───────────── Settings › Notifications ─────────────

describe("the Order edited notification", () => {
  it("is listed, routable and previewable the way the settings screen needs", async () => {
    // the settings page renders NOTIFICATIONS group by group, and its editor route is reached by slug
    const info = NOTIFICATIONS.find((n) => n.kind === "ORDER_EDITED");
    expect(info).toMatchObject({ group: "orders", sent: true, audience: "customer", control: "toggle" });
    expect(SENDABLE_KINDS).toContain("ORDER_EDITED");
    expect(kindFromSlug(notificationSlug("ORDER_EDITED"))).toBe("ORDER_EDITED");
    // the editor's own draft schema: a ZodError here is what a kind missing from SENDABLE_KINDS looks like
    expect(saveNotificationSchema.parse({ kind: "ORDER_EDITED", enabled: true, subject: "", intro: "" }).kind).toBe("ORDER_EDITED");

    // the preview card: the real template, with the sample data the editor shows
    const preview = await renderNotificationPreview(ctx.store.id, "ORDER_EDITED", { subject: "", intro: "" });
    expect(preview.subject).toBe(`Order #1001 was updated`);
    expect(preview.html).toContain("Your order has changed");
    expect(preview.html).toContain("Added to your order");
    expect(preview.html).toContain("Removed from your order");
  });
});
