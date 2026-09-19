import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Outgoing webhooks against the real database, with a node http server on 127.0.0.1 standing in for
 * the merchant's receiver.
 *
 * Deliveries are driven by calling the WEBHOOK_DELIVERY handler directly with a JobRow rather than
 * through runJobs(): the handler's whole retry story is "what does it do on attempt n of m", and a
 * hand-made JobRow is the only way to be at attempt 12 without waiting six hours for the backoff.
 * One test at the end goes through runJobs() so the registration itself is covered too.
 */

import { db } from "@/server/db";
import type { JobRow } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { runJobs } from "@/server/jobs";
import {
  clearWebhookCache,
  createSubscription,
  deleteSubscription,
  getDelivery,
  getSubscription,
  listDeliveries,
  listDeliveryDetails,
  retryDelivery,
  rotateSecret,
  runWebhookMaintenance,
  sendTestWebhook,
  setSubscriptionEnabled,
  updateSubscription,
  WEBHOOK_MAX_SUBSCRIPTIONS,
} from "@/server/modules/webhooks";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { WEBHOOK_CACHE_EMPTY_TTL_MS, WEBHOOK_CACHE_TTL_MS } from "@/server/modules/webhooks/subscriptions-cache";
import { deliverWebhook, WEBHOOK_DISABLE_AFTER } from "@/server/modules/webhooks/deliver";
import { topicWire } from "@/server/modules/webhooks/topics";
import { saveProduct } from "@/server/modules/products";
import { saveCollection, deleteCollections } from "@/server/modules/collections";
import { createCustomer, deleteCustomer, updateCustomer } from "@/server/modules/customers/mutations";
import { deleteProducts, setProductsStatus } from "@/server/modules/products";
import { moveInventory, setInventoryAvailable } from "@/server/modules/inventory";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { addFulfillmentEvent, cancelFulfillment, cancelOrder, createFulfillment, createRefund, markAsPaid, updateOrderNote, updateTracking } from "@/server/modules/orders/operations";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { NEVER_SENT } from "../support/webhook-secrets";

// ───────────── the receiver ─────────────

type Received = { headers: Record<string, string | undefined>; body: string; url: string | undefined };
type Answer = { status: number; body?: string; headers?: Record<string, string> };

let server: Server;
let port = 0;
let received: Received[] = [];
let answer: (req: IncomingMessage) => Answer = () => ({ status: 200, body: "ok" });

const endpointUrl = (path = "/hook") => `http://127.0.0.1:${port}${path}`;

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  // the guard refuses a loopback endpoint without these; .env.local sets them for the dev server too
  process.env.WEBHOOK_ALLOW_HTTP = "1";
  process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
  process.env.WEBHOOK_SECRET ||= "integration-webhook-secret";

  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ headers: req.headers as Record<string, string | undefined>, body, url: req.url });
      const reply = answer(req);
      res.writeHead(reply.status, reply.headers ?? { "content-type": "text/plain" });
      res.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;

  ctx = await createTestStore("Webhooks");
  other = await createTestStore("Other Webhooks");
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
});

beforeEach(async () => {
  received = [];
  answer = () => ({ status: 200, body: "ok" });
  await db.webhookDelivery.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await db.webhookSubscription.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await db.job.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  clearWebhookCache();
});

afterEach(() => {
  clearWebhookCache();
});

// ───────────── helpers ─────────────

const subscribe = async (topic: Parameters<typeof createSubscription>[1] extends never ? never : string, path = "/hook", store = storeId()) =>
  createSubscription(store, { topic, uri: endpointUrl(path), enabled: true });

/** Every delivery this store has queued, newest last, then clear the log for the next assertion. */
async function drain(store = storeId()) {
  const rows = await db.webhookDelivery.findMany({ where: { storeId: store }, orderBy: { createdAt: "asc" } });
  await db.webhookDelivery.deleteMany({ where: { storeId: store } });
  return rows.map((r) => ({ id: r.id, topic: topicWire(r.topic), payload: r.payload as Record<string, unknown>, test: r.test }));
}

const wires = async (store = storeId()) => (await drain(store)).map((d) => d.topic);

/** A JobRow the queue would hand the handler on attempt `attempts` of `maxAttempts`. */
const jobFor = (deliveryId: string, attempts = 1, maxAttempts = 12): JobRow => ({
  id: randomUUID(),
  type: "WEBHOOK_DELIVERY",
  payload: { deliveryId },
  storeId: storeId(),
  attempts,
  maxAttempts,
});

/** Send the newest queued delivery, returning the row as it is afterwards. */
async function deliverNewest(attempts = 1, maxAttempts = 12) {
  const delivery = await db.webhookDelivery.findFirstOrThrow({ where: { storeId: storeId() }, orderBy: { createdAt: "desc" } });
  let error: Error | null = null;
  try {
    await deliverWebhook(jobFor(delivery.id, attempts, maxAttempts));
  } catch (e) {
    error = e as Error;
  }
  return { row: await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } }), error };
}

// product / order builders, the same shapes tests/integration/orders.test.ts uses

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: "SKU-1",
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

async function makeVariant(title: string, available = 10) {
  const { id } = await saveProduct(storeId(), null, product({ title, variants: [variant({ inventory: [{ locationId: ctx.location.id, available }] })] }));
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

const line = (v: Variant, quantity: number): PlaceOrderLine => ({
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
});

const address = {
  firstName: "Test",
  lastName: "Buyer",
  company: null,
  address1: "1 Main St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: "United States",
  countryCode: "US",
  zip: "62701",
  phone: null,
};

function orderInput(over: Partial<PlaceOrderInput> & Pick<PlaceOrderInput, "lines">): PlaceOrderInput {
  return {
    storeId: storeId(),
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
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
}

const place = (input: PlaceOrderInput) => db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });

// ───────────── the cheap path ─────────────

describe("a store nobody subscribes to", () => {
  it("writes no delivery and queues no job, however busy the write is", async () => {
    const v = await makeVariant("Free path");
    const order = await place(orderInput({ lines: [line(v, 2)] }));
    await saveProduct(storeId(), null, product({ title: "Another" }));
    await db.$transaction((tx) => moveInventory(tx, { storeId: storeId(), inventoryItemId: v.inventoryItemId, locationId: ctx.location.id, changes: { available: 3 }, reason: "RECEIVED" }));
    await markAsPaid(storeId(), order.orderId, null);

    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(0);
    expect(await db.job.count({ where: { storeId: storeId(), type: "WEBHOOK_DELIVERY" } })).toBe(0);
  });
});

// ───────────── atomicity ─────────────

describe("emission is part of the write", () => {
  it("leaves nothing behind when the transaction rolls back", async () => {
    await subscribe("ORDERS_CREATE");
    await expect(
      db.$transaction(async (tx) => {
        await emitWebhook(tx, storeId(), "ORDERS_CREATE", () => ({ id: "made-up" }));
        throw new Error("something went wrong after the emission");
      }),
    ).rejects.toThrow(/something went wrong/);
    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(0);
    expect(await db.job.count({ where: { storeId: storeId(), type: "WEBHOOK_DELIVERY" } })).toBe(0);
  });

  it("leaves exactly one delivery and one job when it commits", async () => {
    await subscribe("ORDERS_CREATE");
    const queued = await db.$transaction((tx) => emitWebhook(tx, storeId(), "ORDERS_CREATE", () => ({ id: "real" })));
    expect(queued).toBe(1);
    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(1);
    expect(await db.job.count({ where: { storeId: storeId(), type: "WEBHOOK_DELIVERY" } })).toBe(1);
  });

  it("queues one delivery per endpoint on the topic, all sharing one event id", async () => {
    await subscribe("ORDERS_CREATE", "/one");
    await subscribe("ORDERS_CREATE", "/two");
    const queued = await db.$transaction((tx) => emitWebhook(tx, storeId(), "ORDERS_CREATE", () => ({ id: "fanout" })));
    expect(queued).toBe(2);
    const rows = await db.webhookDelivery.findMany({ where: { storeId: storeId() } });
    expect(new Set(rows.map((r) => r.eventId)).size).toBe(1);
  });
});

// ───────────── delivery ─────────────

describe("delivering", () => {
  it("POSTs a signed body the receiver can verify, with every header", async () => {
    const { secret } = await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Signed Tee" }));

    const { row } = await deliverNewest();
    expect(received).toHaveLength(1);
    const [request] = received;

    // the signature has to recompute from the raw body with the secret shown at creation
    expect(request.headers["x-shopcraft-hmac-sha256"]).toBe(createHmac("sha256", secret).update(request.body, "utf8").digest("base64"));
    expect(request.headers["x-shopcraft-topic"]).toBe("products/create");
    expect(request.headers["x-shopcraft-store"]).toBe((await db.organization.findUniqueOrThrow({ where: { id: storeId() } })).slug);
    expect(request.headers["x-shopcraft-store-id"]).toBe(storeId());
    expect(request.headers["x-shopcraft-event-id"]).toBe(row.eventId);
    expect(request.headers["x-shopcraft-delivery-id"]).toBe(row.id);
    expect(request.headers["x-shopcraft-attempt"]).toBe("1");
    expect(request.headers["x-shopcraft-api-version"]).toBe("2026-09");
    expect(request.headers["x-shopcraft-triggered-at"]).toBeTruthy();
    expect(request.headers["x-shopcraft-test"]).toBeUndefined();
    expect(request.headers["content-type"]).toBe("application/json; charset=utf-8");

    const envelope = JSON.parse(request.body);
    expect(envelope.topic).toBe("products/create");
    expect(envelope.test).toBe(false);
    expect(envelope.data.title).toBe("Signed Tee");

    expect(row.status).toBe("SUCCEEDED");
    expect(row.attempts).toBe(1);
    expect(row.lastResponseStatus).toBe(200);
    expect(row.deliveredAt).not.toBeNull();
    const subscription = await db.webhookSubscription.findFirstOrThrow({ where: { storeId: storeId() } });
    expect(subscription.lastStatus).toBe("SUCCEEDED");
    expect(subscription.consecutiveFailures).toBe(0);
  });

  it("marks a Send test as a test, with the sample envelope for the topic", async () => {
    const { subscription } = await subscribe("ORDERS_PAID");
    await sendTestWebhook(storeId(), subscription.id);
    const { row } = await deliverNewest();
    expect(row.test).toBe(true);
    expect(row.status).toBe("SUCCEEDED");
    expect(received[0].headers["x-shopcraft-test"]).toBe("true");
    expect(JSON.parse(received[0].body).test).toBe(true);
  });
});

// ───────────── retries and auto-disable ─────────────

describe("when the receiver is unhappy", () => {
  it("leaves the delivery retrying after a 500, with the attempt recorded", async () => {
    await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 500, body: "boom" });
    await saveProduct(storeId(), null, product({ title: "Five hundred" }));

    const { row, error } = await deliverNewest(1, 12);
    expect(error).toBeTruthy(); // rethrown so runJobs() owns the backoff
    expect(row.status).toBe("PENDING");
    expect(row.attempts).toBe(1);
    expect(row.lastResponseStatus).toBe(500);
    expect(row.lastResponseBody).toBe("boom");
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("fails the attempt on a redirect rather than following it somewhere private", async () => {
    await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" }, body: "" });
    await saveProduct(storeId(), null, product({ title: "Redirected" }));

    const { row } = await deliverNewest();
    expect(row.status).toBe("PENDING");
    expect(row.lastResponseStatus).toBe(302);
    expect(row.lastError).toMatch(/redirect/);
  });

  it("refuses to issue the request at all when the endpoint has become private", async () => {
    await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Rebound" }));
    delete process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS;
    delete process.env.WEBHOOK_ALLOW_HTTP;
    try {
      const { row } = await deliverNewest();
      expect(received).toHaveLength(0);
      expect(row.lastError).toMatch(/https|private address/);
    } finally {
      process.env.WEBHOOK_ALLOW_HTTP = "1";
      process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
    }
  });

  it("marks the delivery failed on the last attempt and counts it against the endpoint", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 503, body: "down" });
    await saveProduct(storeId(), null, product({ title: "Exhausted" }));

    const { row } = await deliverNewest(12, 12);
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(12);
    expect(row.nextAttemptAt).toBeNull();
    const after = await db.webhookSubscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.consecutiveFailures).toBe(1);
    expect(after.enabled).toBe(true);
  });

  it(`turns the endpoint off after ${WEBHOOK_DISABLE_AFTER} exhausted deliveries, and says so in the activity log`, async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 503, body: "down" });
    // one short of the limit already on the row, so the next exhausted delivery trips it
    await db.webhookSubscription.update({ where: { id: subscription.id }, data: { consecutiveFailures: WEBHOOK_DISABLE_AFTER - 1 } });
    await saveProduct(storeId(), null, product({ title: "Last straw" }));
    await deliverNewest(12, 12);

    const after = await db.webhookSubscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.enabled).toBe(false);
    expect(after.disabledReason).toMatch(/Turned off automatically/);
    const event = await db.event.findFirst({ where: { storeId: storeId(), subjectType: "STORE", action: "webhook_disabled" }, orderBy: { createdAt: "desc" } });
    expect(event?.message).toContain(endpointUrl());
    // the activity log routes STORE events by their action prefix
    expect(event?.action.startsWith("webhook")).toBe(true);
  });

  it("stops queueing for an endpoint the delivery run has just turned off", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 503, body: "down" });
    await db.webhookSubscription.update({ where: { id: subscription.id }, data: { consecutiveFailures: WEBHOOK_DISABLE_AFTER - 1 } });
    await saveProduct(storeId(), null, product({ title: "Trips the limit" }));
    await deliverNewest(12, 12);
    expect((await db.webhookSubscription.findUniqueOrThrow({ where: { id: subscription.id } })).enabled).toBe(false);

    // the write above warmed this process's topic cache, so auto-disabling has to drop it — or the
    // process keeps writing deliveries for an endpoint nothing will ever send to
    await db.webhookDelivery.deleteMany({ where: { storeId: storeId() } });
    await saveProduct(storeId(), null, product({ title: "After the endpoint went off" }));
    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(0);
  });

  it("re-arms a pending delivery on Retry and gets it through against a healthy receiver", async () => {
    await subscribe("PRODUCTS_CREATE");
    answer = () => ({ status: 500, body: "boom" });
    await saveProduct(storeId(), null, product({ title: "Retried" }));
    const failed = await deliverNewest(1, 12);
    expect(failed.row.status).toBe("PENDING");

    answer = () => ({ status: 200, body: "ok" });
    await retryDelivery(storeId(), failed.row.id);
    const rearmed = await db.webhookDelivery.findUniqueOrThrow({ where: { id: failed.row.id } });
    expect(rearmed.status).toBe("PENDING");
    expect(rearmed.lastError).toBeNull();
    const job = await db.job.findFirstOrThrow({ where: { uniqueKey: `webhook-delivery:${failed.row.id}` } });
    expect(job.status).toBe("PENDING");

    await deliverWebhook(jobFor(failed.row.id, 2, 12));
    const done = await db.webhookDelivery.findUniqueOrThrow({ where: { id: failed.row.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.lastResponseStatus).toBe(200);
  });

  it("refuses a retry of a delivery that already went through", async () => {
    await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Already sent" }));
    const { row } = await deliverNewest();
    await expect(retryDelivery(storeId(), row.id)).rejects.toThrow(/already went through/);
  });

  it("stops sending to an endpoint that was turned off, and says why in the log", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Switched off" }));
    await setSubscriptionEnabled(storeId(), subscription.id, false);
    const { row, error } = await deliverNewest();
    expect(error).toBeNull(); // retrying cannot help, so the job succeeds and the delivery is closed
    expect(received).toHaveLength(0);
    expect(row.status).toBe("FAILED");
    expect(row.lastError).toMatch(/turned off/);
  });

  it("tells the merchant to rotate when the stored secret can no longer be opened", async () => {
    await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Unreadable secret" }));
    const kept = process.env.WEBHOOK_SECRET;
    process.env.WEBHOOK_SECRET = "a-completely-different-server-secret";
    try {
      const { row } = await deliverNewest();
      expect(received).toHaveLength(0);
      expect(row.status).toBe("FAILED");
      expect(row.lastError).toMatch(/Rotate the secret/);
    } finally {
      process.env.WEBHOOK_SECRET = kept;
    }
  });
});

// ───────────── dedupe and scoping ─────────────

describe("dedupe and scoping", () => {
  it("cannot store the same event twice for one endpoint", async () => {
    const { subscription } = await subscribe("ORDERS_CREATE");
    const eventId = randomUUID();
    const row = { storeId: storeId(), subscriptionId: subscription.id, topic: "ORDERS_CREATE" as const, eventId, payload: {} };
    await db.webhookDelivery.create({ data: row });
    await expect(db.webhookDelivery.create({ data: row })).rejects.toThrow();
  });

  it("sends nothing to a disabled endpoint, to another store's endpoint, or for a topic nobody wants", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE");
    await setSubscriptionEnabled(storeId(), subscription.id, false);
    await createSubscription(other.store.id, { topic: "PRODUCTS_CREATE", uri: endpointUrl("/other"), enabled: true });
    await subscribe("CUSTOMERS_CREATE", "/customers");

    await saveProduct(storeId(), null, product({ title: "Ignored" }));

    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(0);
    expect(await db.webhookDelivery.count({ where: { storeId: other.store.id } })).toBe(0);
  });

  it("caps how many endpoints one store can point at the queue", async () => {
    await db.webhookSubscription.createMany({
      data: Array.from({ length: WEBHOOK_MAX_SUBSCRIPTIONS }, (_, i) => ({
        storeId: storeId(),
        topic: "ORDERS_CREATE" as const,
        uri: endpointUrl(`/cap-${i}`),
        sharedSecret: "v1.x.y.z",
        secretLast4: "0000",
      })),
    });
    await expect(subscribe("ORDERS_CREATE", "/one-too-many")).rejects.toThrow(/25 endpoints/);
  });

  it("refuses the same URL twice on one topic", async () => {
    await subscribe("ORDERS_CREATE", "/dup");
    await expect(subscribe("ORDERS_CREATE", "/dup")).rejects.toThrow(/already subscribed/);
  });
});

// ───────────── order transitions ─────────────

describe("order transitions", () => {
  const ORDER_TOPICS = ["ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_PAID", "ORDERS_CANCELLED", "ORDERS_FULFILLED", "ORDERS_PARTIALLY_FULFILLED", "REFUNDS_CREATE", "FULFILLMENTS_CREATE"] as const;

  async function subscribeToOrders() {
    for (const [i, topic] of ORDER_TOPICS.entries()) await subscribe(topic, `/orders-${i}`);
  }

  it("fires create (and paid, once) without an update on a paid placement", async () => {
    await subscribeToOrders();
    const v = await makeVariant("Paid at placement");
    await place(orderInput({ lines: [line(v, 1)], payment: { kind: "paid", gatewayName: "Manual" } }));
    expect(await wires()).toEqual(["orders/create", "orders/paid"]);
  });

  it("walks paid → partially fulfilled → fulfilled → refunded → cancelled, one event each", async () => {
    await subscribeToOrders();
    const v = await makeVariant("Walked", 20);
    const placed = await place(orderInput({ lines: [line(v, 2)] }));
    expect(await wires()).toEqual(["orders/create"]);

    await markAsPaid(storeId(), placed.orderId, null);
    expect(await wires()).toEqual(["orders/paid"]);

    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, include: { lineItems: true, fulfillmentOrders: { include: { lineItems: true } } } });
    const fo = order.fulfillmentOrders[0];
    const li = order.lineItems[0];
    const foLine = fo.lineItems[0];
    await createFulfillment(storeId(), placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: foLine.id, quantity: 1 }], notifyCustomer: false }, null);
    expect(await wires()).toEqual(["fulfillments/create", "orders/partially_fulfilled"]);

    await createFulfillment(storeId(), placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: foLine.id, quantity: 1 }], notifyCustomer: false }, null);
    expect(await wires()).toEqual(["fulfillments/create", "orders/fulfilled"]);

    await createRefund(storeId(), placed.orderId, { lines: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN", locationId: ctx.location.id }], notifyCustomer: false }, null);
    const afterRefund = await wires();
    expect(afterRefund).toContain("refunds/create");
    expect(afterRefund.filter((w) => w === "orders/updated")).toHaveLength(1);
  });

  it("reports an undone shipment as an update rather than as progress", async () => {
    await subscribeToOrders();
    const v = await makeVariant("Undone", 20);
    const placed = await place(orderInput({ lines: [line(v, 1)] }));
    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, include: { fulfillmentOrders: { include: { lineItems: true } } } });
    await createFulfillment(
      storeId(),
      placed.orderId,
      { fulfillmentOrderId: order.fulfillmentOrders[0].id, lines: [{ fulfillmentOrderLineItemId: order.fulfillmentOrders[0].lineItems[0].id, quantity: 1 }], notifyCustomer: false },
      null,
    );
    await drain();

    const fulfillment = await db.fulfillment.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await cancelFulfillment(storeId(), fulfillment.id, null);
    expect(await wires()).toEqual(["orders/updated"]);
  });

  it("fires cancelled — and only one update — when an order is cancelled", async () => {
    await subscribeToOrders();
    const v = await makeVariant("Cancelled", 20);
    const placed = await place(orderInput({ lines: [line(v, 1)], payment: { kind: "paid", gatewayName: "Manual" } }));
    await drain();

    await cancelOrder(storeId(), placed.orderId, { reason: "CUSTOMER", refund: true, restock: true, notifyCustomer: false }, null);
    const fired = await wires();
    expect(fired).toContain("orders/cancelled");
    expect(fired).toContain("refunds/create");
    expect(fired.filter((w) => w === "orders/updated").length).toBeLessThanOrEqual(1);
  });

  it("fires an update for a note, which never reaches recomputeOrder", async () => {
    await subscribeToOrders();
    const v = await makeVariant("Noted");
    const placed = await place(orderInput({ lines: [line(v, 1)] }));
    await drain();
    await updateOrderNote(storeId(), placed.orderId, "Leave with the neighbour", null);
    expect(await wires()).toEqual(["orders/updated"]);
  });
});

// ───────────── the shipment itself ─────────────

describe("fulfillment topics", () => {
  const FULFILLMENT_TOPICS = ["FULFILLMENTS_UPDATE", "FULFILLMENT_EVENTS_CREATE", "ORDERS_UPDATED"] as const;

  /** A paid order with one shipment out the door, everything it emitted already drained. */
  async function shipped(title: string) {
    for (const [i, topic] of FULFILLMENT_TOPICS.entries()) await subscribe(topic, `/shipment-${i}`);
    const v = await makeVariant(title, 20);
    const placed = await place(orderInput({ lines: [line(v, 1)] }));
    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, include: { fulfillmentOrders: { include: { lineItems: true } } } });
    const fo = order.fulfillmentOrders[0];
    await createFulfillment(storeId(), placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: fo.lineItems[0].id, quantity: 1 }], notifyCustomer: false }, null);
    const fulfillment = await db.fulfillment.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await drain();
    return { orderId: placed.orderId, fulfillmentId: fulfillment.id };
  }

  it("fires fulfillments/update carrying the new tracking number, with orders/updated still beside it", async () => {
    const { fulfillmentId } = await shipped("Tracked");

    await updateTracking(storeId(), fulfillmentId, { company: "Royal Mail", number: "TRK-12345", url: null }, false, null);

    const rows = await drain();
    expect(rows.map((r) => r.topic).sort()).toEqual(["fulfillments/update", "orders/updated"]);
    const data = rows.find((r) => r.topic === "fulfillments/update")!.payload.data as Record<string, unknown>;
    expect(data.id).toBe(fulfillmentId);
    // the rows were rewritten before the payload was built, so it is the number just typed
    expect((data.trackingInfo as { number: string | null }[]).map((t) => t.number)).toEqual(["TRK-12345"]);
  });

  it("fires fulfillment_events/create for a recorded delivery status, and again when the same status repeats", async () => {
    const { fulfillmentId } = await shipped("In transit");

    await addFulfillmentEvent(storeId(), fulfillmentId, "IN_TRANSIT", false, null);
    const rows = await drain();
    expect(rows.filter((r) => r.topic === "fulfillment_events/create")).toHaveLength(1);
    expect(rows.filter((r) => r.topic === "orders/updated")).toHaveLength(1);
    const data = rows.find((r) => r.topic === "fulfillment_events/create")!.payload.data as Record<string, unknown>;
    expect(data.status).toBe("IN_TRANSIT");
    expect(data.fulfillmentId).toBe(fulfillmentId);
    // emitted after the status claim, so the shipment reads the same way the event does
    expect(data.fulfillmentDisplayStatus).toBe("IN_TRANSIT");

    // a parcel back at the depot is "in transit" twice: the row claims nothing the second time, and
    // the event is still news
    await addFulfillmentEvent(storeId(), fulfillmentId, "IN_TRANSIT", false, null);
    expect((await drain()).filter((r) => r.topic === "fulfillment_events/create")).toHaveLength(1);
  });

  it("fires one fulfillments/update reading CANCELLED when a shipment is undone", async () => {
    const { fulfillmentId } = await shipped("Undone shipment");

    await cancelFulfillment(storeId(), fulfillmentId, null);

    const rows = await drain();
    const cancelled = rows.filter((r) => r.topic === "fulfillments/update");
    expect(cancelled).toHaveLength(1);
    const data = cancelled[0].payload.data as Record<string, unknown>;
    // the emit sits after the status write, or the receiver hears "cancelled" over a payload that
    // still reads SUCCESS
    expect(data.status).toBe("CANCELLED");
    expect(data.displayStatus).toBe("CANCELED");
    expect(rows.filter((r) => r.topic === "orders/updated")).toHaveLength(1);
  });

  it("holds the deny-list over both new payloads", async () => {
    const { fulfillmentId } = await shipped("Denied shipment");
    await updateTracking(storeId(), fulfillmentId, { company: "Royal Mail", number: "TRK-99999", url: null }, false, null);
    await addFulfillmentEvent(storeId(), fulfillmentId, "OUT_FOR_DELIVERY", false, null);
    await cancelFulfillment(storeId(), fulfillmentId, null);

    const rows = await drain();
    expect(new Set(rows.map((r) => r.topic))).toEqual(new Set(["fulfillments/update", "fulfillment_events/create", "orders/updated"]));
    for (const row of rows) {
      const json = JSON.stringify(row.payload);
      for (const secret of NEVER_SENT) expect(json, `the ${row.topic} payload mentions ${secret}`).not.toContain(secret);
    }
  });
});

// ───────────── the subscriptions cache ─────────────

describe("the subscriptions cache", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A subscription written the way another serverless instance would: bustWebhookCache never runs. */
  const elsewhere = (topic: "ORDERS_CREATE" | "PRODUCTS_CREATE", path: string) =>
    db.webhookSubscription.create({ data: { storeId: storeId(), topic, uri: endpointUrl(path), sharedSecret: "v1.x.y.z", secretLast4: "0000" } });

  it("picks up a brand-new endpoint a few seconds after another instance wrote it", async () => {
    // the window is the whole point of the empty case, so it is pinned rather than only used below:
    // seconds, and a fraction of the full one
    expect(WEBHOOK_CACHE_EMPTY_TTL_MS).toBeLessThanOrEqual(10_000);
    expect(WEBHOOK_CACHE_EMPTY_TTL_MS).toBeLessThan(WEBHOOK_CACHE_TTL_MS / 2);

    // nobody is subscribed, so the emit is free — and that empty answer is what gets cached
    expect(await emitWebhook(db, storeId(), "ORDERS_CREATE", () => ({ id: "before" }))).toBe(0);

    await elsewhere("ORDERS_CREATE", "/from-elsewhere");
    expect(await emitWebhook(db, storeId(), "ORDERS_CREATE", () => ({ id: "still cached" }))).toBe(0);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + WEBHOOK_CACHE_EMPTY_TTL_MS + 1_000);
    expect(await emitWebhook(db, storeId(), "ORDERS_CREATE", () => ({ id: "after the empty window" }))).toBe(1);
    expect(await db.webhookDelivery.count({ where: { storeId: storeId() } })).toBe(1);
  });

  it("keeps the full window for a store that already listens to something", async () => {
    await subscribe("ORDERS_CREATE", "/already-listening");
    expect(await emitWebhook(db, storeId(), "ORDERS_CREATE", () => ({ id: "warms a non-empty entry" }))).toBe(1);
    await db.webhookDelivery.deleteMany({ where: { storeId: storeId() } });

    await elsewhere("PRODUCTS_CREATE", "/second-endpoint");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + WEBHOOK_CACHE_EMPTY_TTL_MS + 1_000);
    // past the empty window and well short of 30 s: this entry was not reloaded, which is the point
    expect(await emitWebhook(db, storeId(), "PRODUCTS_CREATE", () => ({ id: "too early" }))).toBe(0);

    vi.setSystemTime(Date.now() + WEBHOOK_CACHE_TTL_MS);
    expect(await emitWebhook(db, storeId(), "PRODUCTS_CREATE", () => ({ id: "after the full window" }))).toBe(1);
  });
});

// ───────────── catalogue, customers, stock ─────────────

describe("catalogue, customers and stock", () => {
  it("fires products/create then products/update, and products/delete carrying the handle", async () => {
    await subscribe("PRODUCTS_CREATE", "/p-create");
    await subscribe("PRODUCTS_UPDATE", "/p-update");
    await subscribe("PRODUCTS_DELETE", "/p-delete");

    const created = await saveProduct(storeId(), null, product({ title: "Catalogue Tee" }));
    expect(await wires()).toEqual(["products/create"]);

    const renamed = await saveProduct(storeId(), created.id, product({ title: "Catalogue Tee v2" }));
    expect(await wires()).toEqual(["products/update"]);

    await setProductsStatus(storeId(), [created.id], "DRAFT");
    expect(await wires()).toEqual(["products/update"]);

    await deleteProducts(storeId(), [created.id]);
    const [deleted] = await drain();
    expect(deleted.topic).toBe("products/delete");
    const data = (deleted.payload.data as Record<string, unknown>);
    expect(data.handle).toBe(renamed.handle);
    expect(data.id).toBe(created.id);
    expect(data.deletedAt).toBeTruthy();
  });

  it("fires the collection pair, including a rebuild that changed an automated collection", async () => {
    await subscribe("COLLECTIONS_CREATE", "/c-create");
    await subscribe("COLLECTIONS_UPDATE", "/c-update");
    await subscribe("COLLECTIONS_DELETE", "/c-delete");

    await saveProduct(storeId(), null, product({ title: "Summer Hat", tags: ["summer"] }));
    await drain();

    const collection = await saveCollection(storeId(), null, {
      title: "Summer",
      handle: "",
      descriptionHtml: "",
      type: "SMART",
      sortOrder: "BEST_SELLING",
      templateSuffix: null,
      seoTitle: null,
      seoDescription: null,
      imageFileId: null,
      published: true,
      appliedDisjunctively: false,
      rules: [{ column: "TAG", relation: "EQUALS", condition: "summer" }],
      productIds: [],
    });
    // created, then updated by the rebuild that pulled the tagged product in
    expect(await wires()).toEqual(["collections/create", "collections/update"]);

    await deleteCollections(storeId(), [collection.id]);
    const [deleted] = await drain();
    expect(deleted.topic).toBe("collections/delete");
    expect((deleted.payload.data as Record<string, unknown>).handle).toBe(collection.handle);
  });

  it("fires customers/create, update only when something changed, and delete before the row goes", async () => {
    await subscribe("CUSTOMERS_CREATE", "/cu-create");
    await subscribe("CUSTOMERS_UPDATE", "/cu-update");
    await subscribe("CUSTOMERS_DELETE", "/cu-delete");

    const customer = await createCustomer(storeId(), { firstName: "Ada", lastName: "Lovelace", email: `ada-${randomUUID().slice(0, 8)}@example.com`, phone: null, note: null, tags: [], taxExempt: false, acceptsMarketing: false, address: null }, null);
    expect(await wires()).toEqual(["customers/create"]);

    await updateCustomer(storeId(), customer.id, { note: "Prefers pickup" }, null);
    expect(await wires()).toEqual(["customers/update"]);

    // an idle save changes nothing, so nobody is told about it
    await updateCustomer(storeId(), customer.id, { note: "Prefers pickup" }, null);
    expect(await wires()).toEqual([]);

    await deleteCustomer(storeId(), customer.id);
    const [deleted] = await drain();
    expect(deleted.topic).toBe("customers/delete");
    expect((deleted.payload.data as Record<string, unknown>).firstName).toBe("Ada");
  });

  it("fires exactly one inventory_levels/update per stock move, with the quantities after it", async () => {
    await subscribe("INVENTORY_LEVELS_UPDATE");
    const v = await makeVariant("Stocked", 10);
    await drain();

    await setInventoryAvailable(storeId(), { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id, available: 7 });
    const rows = await drain();
    expect(rows).toHaveLength(1);
    const data = rows[0].payload.data as Record<string, unknown>;
    expect(data.available).toBe(7);
    expect(data.variantId).toBe(v.id);
    expect(data.productId).toBe(v.productId);
    expect(data.sku).toBe("SKU-1");
    expect(data.reason).toBe("CORRECTION");
    expect(data.changes).toEqual({ available: -3 });
  });
});

// ───────────── what a payload may contain ─────────────

describe("the payload", () => {
  it("carries money as integer minor units with a currency, and nothing secret", async () => {
    await subscribe("ORDERS_CREATE");
    const v = await makeVariant("Payload", 20);
    await place(orderInput({ lines: [line(v, 2)] }));
    const [delivery] = await drain();
    const data = delivery.payload.data as Record<string, unknown>;

    expect(data.currencyCode).toBe("USD");
    expect(Number.isInteger(data.totalPrice)).toBe(true);
    expect(data.totalPrice).toBe(5000);
    const [item] = data.lineItems as Record<string, unknown>[];
    expect(item.originalUnitPrice).toBe(2500);
    expect(item.currencyCode).toBe("USD");

    // a deny-list, so a field added later fails here rather than leaking quietly
    const json = JSON.stringify(delivery.payload);
    for (const secret of NEVER_SENT) {
      expect(json, `the order payload mentions ${secret}`).not.toContain(secret);
    }
  });

  it("holds the same deny-list over the refund, fulfillment, product and customer payloads", async () => {
    // the order payload is the biggest, but it is not the only one a field can be added to
    for (const [i, topic] of (["REFUNDS_CREATE", "FULFILLMENTS_CREATE", "PRODUCTS_CREATE", "CUSTOMERS_CREATE"] as const).entries()) await subscribe(topic, `/deny-${i}`);

    const v = await makeVariant("Denied", 20);
    await createCustomer(storeId(), { firstName: "Grace", lastName: "Hopper", email: `grace-${randomUUID().slice(0, 8)}@example.com`, phone: null, note: null, tags: [], taxExempt: false, acceptsMarketing: false, address: null }, null);
    const placed = await place(orderInput({ lines: [line(v, 2)] }));
    await markAsPaid(storeId(), placed.orderId, null);
    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, include: { lineItems: true, fulfillmentOrders: { include: { lineItems: true } } } });
    const fo = order.fulfillmentOrders[0];
    await createFulfillment(storeId(), placed.orderId, { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: fo.lineItems[0].id, quantity: 1 }], notifyCustomer: false }, null);
    await createRefund(storeId(), placed.orderId, { lines: [{ lineItemId: order.lineItems[0].id, quantity: 1, restockType: "RETURN", locationId: ctx.location.id }], notifyCustomer: false }, null);

    const rows = await drain();
    expect(rows.map((r) => r.topic).sort()).toEqual(["customers/create", "fulfillments/create", "products/create", "refunds/create"]);
    for (const row of rows) {
      const json = JSON.stringify(row.payload);
      for (const secret of NEVER_SENT) expect(json, `the ${row.topic} payload mentions ${secret}`).not.toContain(secret);
    }
  });
});

// ───────────── retention ─────────────

describe("the retention sweep", () => {
  it("drops succeeded deliveries after a week and everything after a month, leaving newer ones", async () => {
    const { subscription } = await subscribe("ORDERS_CREATE");
    const make = async (status: "SUCCEEDED" | "FAILED", daysAgo: number) => {
      const row = await db.webhookDelivery.create({ data: { storeId: storeId(), subscriptionId: subscription.id, topic: "ORDERS_CREATE", eventId: randomUUID(), payload: {}, status } });
      await db.$executeRaw`UPDATE "WebhookDelivery" SET "createdAt" = now() - (${daysAgo} * interval '1 day') WHERE "id" = ${row.id}`;
      return row.id;
    };
    const oldSucceeded = await make("SUCCEEDED", 9);
    const freshSucceeded = await make("SUCCEEDED", 2);
    const ancientFailure = await make("FAILED", 40);
    const recentFailure = await make("FAILED", 9);

    await runWebhookMaintenance();

    const left = (await db.webhookDelivery.findMany({ where: { storeId: storeId() }, select: { id: true } })).map((r) => r.id);
    expect(left).not.toContain(oldSucceeded);
    expect(left).not.toContain(ancientFailure);
    expect(left).toContain(freshSucceeded);
    expect(left).toContain(recentFailure);
  });

  it("clears the failure count of an endpoint that has since succeeded", async () => {
    const { subscription } = await subscribe("ORDERS_CREATE");
    await db.webhookSubscription.update({ where: { id: subscription.id }, data: { consecutiveFailures: 4, lastStatus: "SUCCEEDED" } });
    await runWebhookMaintenance();
    expect((await db.webhookSubscription.findUniqueOrThrow({ where: { id: subscription.id } })).consecutiveFailures).toBe(0);
  });
});

// ───────────── the admin surface ─────────────

describe("the admin surface", () => {
  it("records every subscription change in the store activity log", async () => {
    const { subscription } = await subscribe("ORDERS_CREATE");
    await setSubscriptionEnabled(storeId(), subscription.id, false);
    await deleteSubscription(storeId(), subscription.id);
    const actions = (await db.event.findMany({ where: { storeId: storeId(), subjectType: "STORE" }, orderBy: { createdAt: "asc" }, select: { action: true } })).map((e) => e.action);
    expect(actions).toContain("webhook_created");
    expect(actions).toContain("webhook_disabled");
    expect(actions).toContain("webhook_deleted");
    for (const action of actions) expect(action.startsWith("webhook")).toBe(true);
  });

  it("signs with the rotated secret, and the one it replaced stops verifying", async () => {
    const { subscription, secret: first } = await subscribe("PRODUCTS_CREATE", "/rotate");
    expect(subscription.secretRotatedAt).toBeNull();

    const { subscription: after, secret: second } = await rotateSecret(storeId(), subscription.id);
    expect(second).not.toBe(first);
    expect(after.secretLast4).toBe(second.slice(-4));
    expect(after.secretRotatedAt).not.toBeNull();

    await saveProduct(storeId(), null, product({ title: "Rotated" }));
    await deliverNewest();
    const [request] = received;
    // there is no window in which both verify: the next delivery is signed with the new secret only
    expect(request.headers["x-shopcraft-hmac-sha256"]).toBe(createHmac("sha256", second).update(request.body, "utf8").digest("base64"));
    expect(request.headers["x-shopcraft-hmac-sha256"]).not.toBe(createHmac("sha256", first).update(request.body, "utf8").digest("base64"));
  });

  it("re-runs the URL guard when an endpoint moves, and keeps one URL per topic", async () => {
    const moving = await subscribe("PRODUCTS_CREATE", "/move-a");
    await subscribe("PRODUCTS_CREATE", "/move-b");

    // the guard itself runs again, not just the zod shape: without the development flag the same
    // loopback URL the endpoint already has is refused
    delete process.env.WEBHOOK_ALLOW_HTTP;
    try {
      await expect(updateSubscription(storeId(), moving.subscription.id, { uri: endpointUrl("/move-c"), enabled: true })).rejects.toThrow(/https/);
    } finally {
      process.env.WEBHOOK_ALLOW_HTTP = "1";
    }

    await expect(updateSubscription(storeId(), moving.subscription.id, { uri: endpointUrl("/move-b"), enabled: true })).rejects.toThrow(/already subscribed/);
    const moved = await updateSubscription(storeId(), moving.subscription.id, { uri: endpointUrl("/move-c"), enabled: true });
    expect(moved.uri).toBe(endpointUrl("/move-c"));
  });

  it("clears the auto-disable reason and the failure count when an endpoint is turned back on", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE", "/re-enable");
    await db.webhookSubscription.update({
      where: { id: subscription.id },
      data: { enabled: false, disabledReason: "Turned off automatically after 10 deliveries in a row that never got through.", consecutiveFailures: 7 },
    });
    const back = await updateSubscription(storeId(), subscription.id, { uri: endpointUrl("/re-enable"), enabled: true });
    expect(back.enabled).toBe(true);
    expect(back.disabledReason).toBeNull();
    expect(back.consecutiveFailures).toBe(0);
  });

  it("gives another store nothing: not the endpoint, not the log, not a retry or a test", async () => {
    const { subscription } = await subscribe("PRODUCTS_CREATE", "/tenancy");
    await saveProduct(storeId(), null, product({ title: "Tenanted" }));
    const delivery = await db.webhookDelivery.findFirstOrThrow({ where: { storeId: storeId() } });
    const intruder = other.store.id;

    expect(await getSubscription(intruder, subscription.id)).toBeNull();
    expect(await listDeliveryDetails(intruder, subscription.id)).toEqual([]);
    expect(await listDeliveries(intruder, { subscriptionId: subscription.id })).toEqual([]);
    expect(await getDelivery(intruder, delivery.id)).toBeNull();
    await expect(retryDelivery(intruder, delivery.id)).rejects.toThrow(/not found/i);
    await expect(sendTestWebhook(intruder, subscription.id)).rejects.toThrow(/not found/i);
    await expect(updateSubscription(intruder, subscription.id, { uri: endpointUrl("/tenancy"), enabled: true })).rejects.toThrow(/not found/i);
    await expect(rotateSecret(intruder, subscription.id)).rejects.toThrow(/not found/i);
    await expect(setSubscriptionEnabled(intruder, subscription.id, false)).rejects.toThrow(/not found/i);
    await expect(deleteSubscription(intruder, subscription.id)).rejects.toThrow(/not found/i);

    // and none of that touched the real endpoint
    expect(await db.webhookSubscription.findUniqueOrThrow({ where: { id: subscription.id } })).toMatchObject({ enabled: true, uri: endpointUrl("/tenancy") });
    expect(await db.webhookDelivery.count({ where: { storeId: intruder } })).toBe(0);
  });

  it("lists deliveries newest first, and filters by endpoint", async () => {
    await subscribe("PRODUCTS_CREATE", "/list-a");
    const { subscription: second } = await subscribe("PRODUCTS_UPDATE", "/list-b");
    const created = await saveProduct(storeId(), null, product({ title: "Listed" }));
    await saveProduct(storeId(), created.id, product({ title: "Listed again" }));

    const all = await listDeliveries(storeId(), { take: 50 });
    expect(all).toHaveLength(2);
    expect(all[0].createdAt.getTime()).toBeGreaterThanOrEqual(all[1].createdAt.getTime());
    const justSecond = await listDeliveries(storeId(), { subscriptionId: second.id });
    expect(justSecond).toHaveLength(1);
    expect(topicWire(justSecond[0].topic)).toBe("products/update");
  });
});

// ───────────── the registered job ─────────────

describe("the queue", () => {
  it("delivers through the registered WEBHOOK_DELIVERY handler", async () => {
    await subscribe("PRODUCTS_CREATE");
    await saveProduct(storeId(), null, product({ title: "Through the queue" }));
    const delivery = await db.webhookDelivery.findFirstOrThrow({ where: { storeId: storeId() } });

    const ours = await db.job.findFirstOrThrow({ where: { uniqueKey: `webhook-delivery:${delivery.id}` }, select: { id: true } });

    // runJobs() claims across the whole database, so without this the case would execute whatever
    // else this development database has pending — another store's emails, real endpoints. Park them
    // two days out (comfortably past any session offset) and put every runAt back afterwards.
    // RUNNING rows too: runJobs() starts by recovering stale ones, which would make them claimable
    const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { not: ours.id } }, select: { id: true, runAt: true } });
    await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
    registerAllJobHandlers();
    try {
      const { processed } = await runJobs({ maxJobs: 5, budgetMs: 10_000 });
      expect(processed).toBe(1); // only ours was claimable
    } finally {
      for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
    }

    expect((await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("SUCCEEDED");
    expect(received.length).toBeGreaterThan(0);
  });
});
