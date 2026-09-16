import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { cancelOrder, createFulfillment, createRefund, previewRefund } from "@/server/modules/orders/operations";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { approveReturn, closeReturn, createReturn, declineReturn, getReturnDetail, listReturns, receiveReturnItems } from "@/server/modules/orders/returns";
import { createSubscription, deleteSubscription } from "@/server/modules/webhooks";
import { topicWire } from "@/server/modules/webhooks/topics";
import { loadRefundPageData } from "@/app/(platform)/store/[handle]/orders/[id]/refund/data";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

/**
 * Returns against the real database (docs/PLAN.md Appendix P): what a return holds, what a receipt
 * moves through the inventory ledger, and — the point of the whole area — that the refund which
 * settles a return never restocks the same unit twice and never touches the units the buyer is
 * still waiting for. Orders are paid manually, so nothing here talks to Stripe.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Returns");
  other = await createTestStore("Other Returns");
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

async function makeVariant(title: string, opts: { available?: number; tracked?: boolean; storeId?: string; locationId?: string } = {}) {
  const storeId = opts.storeId ?? ctx.store.id;
  const locationId = opts.locationId ?? ctx.location.id;
  const tracked = opts.tracked ?? true;
  const { id } = await saveProduct(
    storeId,
    null,
    product({ title, variants: [variant({ tracked, inventory: tracked ? [{ locationId, available: opts.available ?? 10 }] : [] })] }),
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

function place(lines: PlaceOrderLine[], storeId = ctx.store.id) {
  const input: PlaceOrderInput = {
    storeId,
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
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

/** Fulfil units of the order's open fulfillment order, by line item id. */
async function fulfil(orderId: string, lines: { lineItemId: string; quantity: number }[], storeId = ctx.store.id) {
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } }, include: { lineItems: true } });
  return createFulfillment(
    storeId,
    orderId,
    { fulfillmentOrderId: fo.id, lines: lines.map((l) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((x) => x.lineItemId === l.lineItemId)!.id, quantity: l.quantity })), notifyCustomer: false },
    null,
  );
}

/** A paid order of `quantity` units of one new variant, fulfilled as far as `fulfilled` says. */
async function soldAndShipped(title: string, quantity: number, fulfilled = quantity, opts: { available?: number; tracked?: boolean } = {}) {
  const v = await makeVariant(title, opts);
  const placed = await place([orderLine(v, quantity)]);
  const line = await db.lineItem.findFirstOrThrow({ where: { orderId: placed.orderId } });
  if (fulfilled > 0) await fulfil(placed.orderId, [{ lineItemId: line.id, quantity: fulfilled }]);
  return { v, orderId: placed.orderId, lineId: line.id, total: placed.totalPrice };
}

const level = (v: Variant) => db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id } } });
const available = async (v: Variant) => (await level(v)).available;
const ledger = (uri: string) => db.inventoryAdjustment.findMany({ where: { referenceDocumentUri: uri }, orderBy: [{ name: "asc" }] });
const orderRow = (orderId: string) => db.order.findUniqueOrThrow({ where: { id: orderId } });
const actions = async (orderId: string) => (await db.event.findMany({ where: { subjectType: "ORDER", subjectId: orderId }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
const reload = (returnId: string) => db.return.findUniqueOrThrow({ where: { id: returnId }, include: { lineItems: true, refunds: true } });

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

const refund = (orderId: string, input: Record<string, unknown>) => createRefund(ctx.store.id, orderId, { notifyCustomer: false, ...input }, null);

/** The refund screen's own view model for an order, as its loader builds it. */
async function refundScreen(orderId: string, returnId: string | null = null) {
  const detail = await getOrderDetail(ctx.store.id, orderId);
  const suggestion = await previewRefund(ctx.store.id, orderId, { lines: [], shipping: null });
  return loadRefundPageData(ctx.store.id, detail!.order, suggestion, returnId);
}

// ───────────── tests ─────────────

describe("a return from creation to receipt", () => {
  it("holds its units, restocks once at receipt and closes itself", async () => {
    const { v, orderId, lineId } = await soldAndShipped("Return Tee", 2);
    const before = await available(v);

    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1, reason: "SIZE_TOO_SMALL" }], note: "Posting it back" }, null);
    expect(created.name).toMatch(/-R1$/);
    expect(created.status).toBe("OPEN");
    // creating a return moves no stock: the units are still with the customer
    expect(await available(v)).toBe(before);

    const detail = await getReturnDetail(ctx.store.id, created.id);
    expect(detail?.lineItems.map((l) => [l.quantity, l.receivedQuantity, l.reason])).toEqual([[1, 0, "SIZE_TOO_SMALL"]]);

    const receipt = await receiveReturnItems(
      ctx.store.id,
      created.id,
      { locationId: ctx.location.id, lines: [{ returnLineItemId: detail!.lineItems[0].id, quantity: 1, disposition: "RESTOCK" }] },
      null,
    );
    expect(receipt).toMatchObject({ status: "CLOSED", closed: true, received: 1, restocked: 1 });
    expect(await available(v)).toBe(before + 1);

    // exactly one ledger row, and it points at the return
    const rows = await ledger(`return:${created.id}`);
    expect(rows.map((r) => [r.name, r.delta, r.reason])).toEqual([["AVAILABLE", 1, "RESTOCK"]]);

    const after = await reload(created.id);
    expect(after.status).toBe("CLOSED");
    expect(after.closedAt).not.toBeNull();
    expect(after.lineItems.map((l) => [l.receivedQuantity, l.restockedQuantity, l.damagedQuantity])).toEqual([[1, 1, 0]]);
    expect(await actions(orderId)).toEqual(expect.arrayContaining(["return_created", "return_received"]));
  });

  it("bumps the order row, so a refund draft written before the restock is dropped", async () => {
    const { orderId, lineId } = await soldAndShipped("Draft Tee", 1);
    const before = (await orderRow(orderId)).updatedAt;
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const afterCreate = (await orderRow(orderId)).updatedAt;
    expect(afterCreate.getTime()).toBeGreaterThan(before.getTime());

    const detail = await getReturnDetail(ctx.store.id, created.id);
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: detail!.lineItems[0].id, quantity: 1, disposition: "RESTOCK" }] }, null);
    expect((await orderRow(orderId)).updatedAt.getTime()).toBeGreaterThan(afterCreate.getTime());
  });

  it("moves damaged stock, writes nothing for 'don't restock', and nothing at all for an untracked line", async () => {
    const { v, orderId, lineId } = await soldAndShipped("Damaged Tee", 3);
    const beforeLevel = await level(v);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 3, reason: "DEFECTIVE" }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;

    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "DAMAGED" }] }, null);
    const afterDamaged = await level(v);
    expect([afterDamaged.available, afterDamaged.damaged]).toEqual([beforeLevel.available, beforeLevel.damaged + 1]);

    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "NONE" }] }, null);
    const afterNone = await level(v);
    expect([afterNone.available, afterNone.damaged]).toEqual([afterDamaged.available, afterDamaged.damaged]);

    const rows = await ledger(`return:${created.id}`);
    expect(rows.map((r) => [r.name, r.delta, r.reason])).toEqual([["DAMAGED", 1, "DAMAGED"]]);
    const line = (await reload(created.id)).lineItems[0];
    expect([line.receivedQuantity, line.restockedQuantity, line.damagedQuantity]).toEqual([2, 0, 1]);

    // an untracked variant has no stock to move, whatever the disposition says
    const untracked = await soldAndShipped("Untracked Tee", 1, 1, { tracked: false });
    const second = await createReturn(ctx.store.id, untracked.orderId, { lines: [{ lineItemId: untracked.lineId, quantity: 1 }] }, null);
    const secondLine = (await getReturnDetail(ctx.store.id, second.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, second.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: secondLine, quantity: 1, disposition: "RESTOCK" }] }, null);
    expect(await ledger(`return:${second.id}`)).toHaveLength(0);
    expect((await reload(second.id)).lineItems[0].restockedQuantity).toBe(0);
  });
});

describe("the refund that settles a return", () => {
  it("returns the money without restocking a second time", async () => {
    const { v, orderId, lineId } = await soldAndShipped("Settled Tee", 2);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null);
    const afterReceipt = await available(v);

    const { refundId } = await refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 1, restockType: "NO_RESTOCK" }], amount: 2500 });
    expect(await available(v)).toBe(afterReceipt);

    const row = await db.refund.findUniqueOrThrow({ where: { id: refundId } });
    expect(row.returnId).toBe(created.id);
    expect((await reload(created.id)).lineItems[0].refundedQuantity).toBe(1);
    const order = await orderRow(orderId);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");
    expect(order.totalRefunded).toBe(2500);
    expect(order.currentTotalPrice).toBe(2500);
  });

  it("refuses to restock the return's own units", async () => {
    const { orderId, lineId } = await soldAndShipped("Twice Tee", 1);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null);

    const message = await userError(refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 1, restockType: "RETURN", locationId: ctx.location.id }], amount: 2500 }));
    expect(message).toMatch(/can't restock it again/);
  });

  it("stops a plain refund restocking units a return already put back, but not the rest of the line", async () => {
    const { v, orderId, lineId } = await soldAndShipped("Stale Tab Tee", 3);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null);
    const afterReceipt = await available(v);

    // a refund screen loaded before the receipt would ask to restock all three: two of them are legitimate
    const message = await userError(refund(orderId, { lines: [{ lineItemId: lineId, quantity: 3, restockType: "RETURN", locationId: ctx.location.id }], amount: 7500 }));
    expect(message).toMatch(/Only 2 of .* can be restocked/);
    expect(await available(v)).toBe(afterReceipt);

    // the same refund without the returned unit is fine, and puts exactly two back
    await refund(orderId, { lines: [{ lineItemId: lineId, quantity: 2, restockType: "RETURN", locationId: ctx.location.id }], amount: 5000 });
    expect(await available(v)).toBe(afterReceipt + 2);
  });

  it("leaves the units the buyer is still waiting for on their fulfillment order", async () => {
    // 3 ordered, 2 shipped: the customer returns the two that arrived
    const { v, orderId, lineId } = await soldAndShipped("Partly Shipped Tee", 3, 2);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 2, disposition: "RESTOCK" }] }, null);
    const afterReceipt = await level(v);

    await refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 2, restockType: "NO_RESTOCK" }], amount: 5000 });

    // the unshipped unit is untouched: still on the open fulfillment order, still committed
    const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId }, include: { lineItems: true } });
    expect(fo.status).toBe("IN_PROGRESS");
    expect(fo.lineItems.map((l) => [l.totalQuantity, l.remainingQuantity])).toEqual([[3, 1]]);
    const now = await level(v);
    expect([now.available, now.committed]).toEqual([afterReceipt.available, afterReceipt.committed]);

    // and the line reads: 3 ordered, 2 refunded, 1 still owed
    const li = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect([li.quantity, li.refundedQuantity, li.currentQuantity, li.fulfilledQuantity]).toEqual([3, 2, 1, 2]);

    // the last unit can still be taken off the order, and its stock comes back with it
    await refund(orderId, { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL", locationId: ctx.location.id }], amount: 2500 });
    const end = await level(v);
    expect([end.available, end.committed]).toEqual([afterReceipt.available + 1, afterReceipt.committed - 1]);
    const closedFo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId }, include: { lineItems: true } });
    expect(closedFo.lineItems.map((l) => l.remainingQuantity)).toEqual([0]);
  });

  it("still offers the refund screen a restock for the unit the buyer is waiting for", async () => {
    // the state only a return-linked refund reaches: 3 ordered, 2 shipped, both returned, received
    // with Restock and refunded through the return — one unit is still on the fulfillment order
    const { v, orderId, lineId } = await soldAndShipped("Screen Tee", 3, 2);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 2, disposition: "RESTOCK" }] }, null);
    await refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 2, restockType: "NO_RESTOCK" }], amount: 5000 });

    // the screen has to read that unit as unshipped, the way createRefund does. Read as shipped it
    // would offer no restock at all, and the only refund a merchant could make there would release
    // the unit from `committed` without putting it back on the shelf.
    const view = (await refundScreen(orderId)).lines.find((l) => l.id === lineId)!;
    expect([view.refundable, view.unfulfilled, view.canRestock]).toEqual([1, 1, true]);
    expect(view.unfulfilled + view.restockableUnits).toBeGreaterThanOrEqual(view.refundable);

    // exactly what that screen sends for one unit, and the stock lands where it promises
    const before = await level(v);
    await refund(orderId, { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL", locationId: ctx.location.id }], amount: 2500 });
    const after = await level(v);
    expect([after.available, after.committed]).toEqual([before.available + 1, before.committed - 1]);
  });

  it("allows refunding units that have not arrived yet, and the later receipt still restocks once", async () => {
    // two shipped, one of them on a return the customer has posted but not delivered yet
    const { v, orderId, lineId } = await soldAndShipped("Proof Of Postage Tee", 2);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const before = await available(v);

    await refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 1, restockType: "NO_RESTOCK" }], amount: 2500 });
    expect((await reload(created.id)).lineItems[0].refundedQuantity).toBe(1);
    expect(await available(v)).toBe(before);

    // the line has another unit left, but this return has nothing left to settle
    const message = await userError(refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 1, restockType: "NO_RESTOCK" }], amount: 0 }));
    expect(message).toMatch(/already been refunded/);

    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
    await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null);
    expect(await available(v)).toBe(before + 1);
    expect(await ledger(`return:${created.id}`)).toHaveLength(1);
  });
});

describe("the status machine", () => {
  it("approves a recorded request, and a declined one gives its units back", async () => {
    const { orderId, lineId } = await soldAndShipped("Requested Tee", 1);
    const requested = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }], requested: true }, null);
    expect(requested.status).toBe("REQUESTED");
    // its units are held: a second return can't claim the same unit
    expect(await userError(createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null))).toMatch(/can't be returned/);

    expect(await userError(receiveReturnItems(ctx.store.id, requested.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: "x", quantity: 1, disposition: "NONE" }] }, null))).toMatch(
      /Approve this return/,
    );

    await declineReturn(ctx.store.id, requested.id, { reason: "FINAL_SALE", note: "Sale item" }, null);
    expect((await reload(requested.id)).status).toBe("DECLINED");
    // declining frees the unit, so a second return can be recorded
    const second = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }], requested: true }, null);
    await approveReturn(ctx.store.id, second.id, null);
    expect((await reload(second.id)).status).toBe("OPEN");
    expect(await actions(orderId)).toEqual(expect.arrayContaining(["return_requested", "return_declined", "return_approved"]));
  });

  it("won't send money back on a return nobody has agreed to", async () => {
    const { orderId, lineId } = await soldAndShipped("Unapproved Tee", 1);
    const requested = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }], requested: true }, null);
    const settle = (returnId: string, on = orderId, line = lineId) => refund(on, { returnId, lines: [{ lineItemId: line, quantity: 1, restockType: "NO_RESTOCK" }], amount: 2500 });
    expect(await userError(settle(requested.id))).toMatch(/Approve return/);

    await approveReturn(ctx.store.id, requested.id, null);
    await settle(requested.id);
    expect((await reload(requested.id)).lineItems[0].refundedQuantity).toBe(1);

    // and a request the merchant turned down never takes money either
    const turned = await soldAndShipped("Turned Down Tee", 1);
    const declined = await createReturn(ctx.store.id, turned.orderId, { lines: [{ lineItemId: turned.lineId, quantity: 1 }], requested: true }, null);
    await declineReturn(ctx.store.id, declined.id, { reason: "FINAL_SALE", note: null }, null);
    expect(await userError(settle(declined.id, turned.orderId, turned.lineId))).toMatch(/declined return/i);
  });

  it("closing a return nothing came back on frees its units again", async () => {
    const { orderId, lineId } = await soldAndShipped("Never Posted Tee", 2);
    const first = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2 }] }, null);
    expect(await userError(createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null))).toMatch(/can't be returned/);

    await closeReturn(ctx.store.id, first.id, null);
    expect((await reload(first.id)).status).toBe("CLOSED");
    // the parcel turns up a week later after all: it can be recorded as a new return
    const later = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2 }] }, null);
    expect(later.status).toBe("OPEN");
    expect(await userError(receiveReturnItems(ctx.store.id, first.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: "x", quantity: 1, disposition: "NONE" }] }, null))).toMatch(
      /already closed/,
    );
  });

  it("numbers returns per order and lists them for the store", async () => {
    const { orderId, lineId } = await soldAndShipped("Numbered Tee", 2);
    const first = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const second = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const order = await orderRow(orderId);
    expect([first.name, second.name]).toEqual([`${order.name}-R1`, `${order.name}-R2`]);

    const list = await listReturns(ctx.store.id, { q: order.name });
    expect(list.rows.map((r) => r.name)).toEqual([second.name, first.name]);
    expect(list.rows[0]).toMatchObject({ orderName: order.name, itemCount: 1, receivedCount: 0, status: "OPEN" });
    // the tabs count the search, not the whole store: a filtered table under store-wide totals lies
    expect(list.counts).toMatchObject({ all: 2, OPEN: 2 });
    const open = await listReturns(ctx.store.id, { status: "open", q: order.name });
    expect(open.total).toBe(2);
    expect((await listReturns(ctx.store.id, { status: "declined", q: order.name })).total).toBe(0);
  });
});

describe("what a receiver is told", () => {
  /** Fields no payload may carry, the same deny-list the webhooks suite holds over the others. */
  const NEVER_SENT = ["statusPageToken", "clientIp", "codeHash", "encryptedCode", "sharedSecret", "passwordHash", "sessionToken"];

  it("queues returns/create and returns/update, with the return's own state in them", async () => {
    // an endpoint that is never called: the delivery row is what this test is about
    const subs = [
      await createSubscription(ctx.store.id, { topic: "RETURNS_CREATE", uri: "http://127.0.0.1:9/returns-create", enabled: true }),
      await createSubscription(ctx.store.id, { topic: "RETURNS_UPDATE", uri: "http://127.0.0.1:9/returns-update", enabled: true }),
    ];
    try {
      const { orderId, lineId } = await soldAndShipped("Webhook Tee", 1);
      const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1, reason: "DEFECTIVE" }] }, null);
      const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;
      await receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null);

      const rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      expect(rows.map((r) => topicWire(r.topic))).toEqual(["returns/create", "returns/update"]);
      const envelopes = rows.map((r) => r.payload as unknown as { topic: string; data: Record<string, unknown> });
      expect(envelopes[0].data).toMatchObject({ id: created.id, name: created.name, status: "OPEN", orderId });
      expect(envelopes[1].data).toMatchObject({ id: created.id, status: "CLOSED" });
      expect((envelopes[1].data.lineItems as Record<string, unknown>[])[0]).toMatchObject({ lineItemId: lineId, quantity: 1, receivedQuantity: 1, restockedQuantity: 1, reason: "DEFECTIVE" });
      const json = JSON.stringify(envelopes);
      for (const secret of NEVER_SENT) expect(json, `the return payload mentions ${secret}`).not.toContain(secret);
    } finally {
      for (const s of subs) await deleteSubscription(ctx.store.id, s.subscription.id, null);
      const queued = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, select: { jobId: true } });
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
      await db.job.deleteMany({ where: { id: { in: queued.map((q) => q.jobId).filter((id): id is string => Boolean(id)) } } });
    }
  });
});

describe("guards", () => {
  it("refuses more units than shipped, a line of another order and another store's return", async () => {
    const mine = await soldAndShipped("Guarded Tee", 2, 1);
    expect(await userError(createReturn(ctx.store.id, mine.orderId, { lines: [{ lineItemId: mine.lineId, quantity: 2 }] }, null))).toMatch(/Only 1 of/);

    const strangerOrder = await soldAndShipped("Stranger Tee", 1);
    expect(await userError(createReturn(ctx.store.id, mine.orderId, { lines: [{ lineItemId: strangerOrder.lineId, quantity: 1 }] }, null))).toMatch(/can't be returned/);

    const created = await createReturn(ctx.store.id, mine.orderId, { lines: [{ lineItemId: mine.lineId, quantity: 1 }] }, null);
    // another tenant cannot see it, let alone move it
    expect(await getReturnDetail(other.store.id, created.id)).toBeNull();
    expect(await userError(approveReturn(other.store.id, created.id, null))).toMatch(/not found/i);
    expect(await userError(closeReturn(other.store.id, created.id, null))).toMatch(/not found/i);
    expect((await listReturns(other.store.id, {})).rows.some((r) => r.id === created.id)).toBe(false);

    // and a refund can only settle a return of its own order
    expect(await userError(refund(strangerOrder.orderId, { returnId: created.id, lines: [{ lineItemId: strangerOrder.lineId, quantity: 1, restockType: "NO_RESTOCK" }], amount: 0 }))).toMatch(
      /isn't on this order/,
    );
  });

  it("refuses to receive more than the customer is returning, and needs a real location", async () => {
    const { orderId, lineId } = await soldAndShipped("Overcount Tee", 2);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    const rl = (await getReturnDetail(ctx.store.id, created.id))!.lineItems[0].id;

    expect(await userError(receiveReturnItems(ctx.store.id, created.id, { locationId: ctx.location.id, lines: [{ returnLineItemId: rl, quantity: 2, disposition: "RESTOCK" }] }, null))).toMatch(
      /receive up to 1/,
    );
    expect(await userError(receiveReturnItems(ctx.store.id, created.id, { locationId: other.location.id, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null))).toMatch(
      /one of your store's locations/,
    );
    expect(await userError(receiveReturnItems(ctx.store.id, created.id, { locationId: null, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "RESTOCK" }] }, null))).toMatch(
      /one of your store's locations/,
    );
    // nothing to restock: no location needed
    const receipt = await receiveReturnItems(ctx.store.id, created.id, { locationId: null, lines: [{ returnLineItemId: rl, quantity: 1, disposition: "NONE" }] }, null);
    expect(receipt.closed).toBe(true);
  });

  it("won't cancel an order that has a live return", async () => {
    const { orderId, lineId } = await soldAndShipped("Cancelled Tee", 1);
    // every shipped unit is refunded, so the order would otherwise be cancellable
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null);
    await refund(orderId, { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 1, restockType: "NO_RESTOCK" }], amount: 2500 });

    expect(await userError(cancelOrder(ctx.store.id, orderId, { refund: false, restock: false, notifyCustomer: false }, null))).toMatch(/Close or decline return/);
    await closeReturn(ctx.store.id, created.id, null);
    await cancelOrder(ctx.store.id, orderId, { refund: false, restock: false, notifyCustomer: false }, null);
    expect((await orderRow(orderId)).cancelledAt).not.toBeNull();
    // and a cancelled order takes no new return
    expect(await userError(createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 1 }] }, null))).toMatch(/Cancelled orders/);
  });
});
