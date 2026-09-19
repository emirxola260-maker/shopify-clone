import type { WebhookTopic } from "@/generated/prisma/client";

/**
 * The topic catalogue: wire name, label, group and whether Shopcraft emits it yet.
 *
 * Pure data on purpose — no "server-only", no database, no payload builders. The "Add endpoint"
 * dialog is a client component and imports this file, so anything it pulls in ends up in the
 * browser bundle. The topic → payload-builder map lives server-side in payloads.ts instead.
 */

/** The only payload version there is. It travels in the envelope and in X-Shopcraft-Api-Version. */
export const WEBHOOK_API_VERSION = "2026-09";

export type TopicGroup = "orders" | "products" | "collections" | "customers" | "inventory";

export const TOPIC_GROUPS: readonly { id: TopicGroup; title: string }[] = [
  { id: "orders", title: "Orders" },
  { id: "products", title: "Products" },
  { id: "collections", title: "Collections" },
  { id: "customers", title: "Customers" },
  { id: "inventory", title: "Inventory" },
];

export type TopicInfo = {
  topic: WebhookTopic;
  /** what the receiver reads in X-Shopcraft-Topic and in the envelope */
  wire: string;
  label: string;
  group: TopicGroup;
  description: string;
  /** false: the value exists in the Prisma enum (Appendix A.20) but nothing sends it yet */
  emitted: boolean;
};

const notYet = (topic: WebhookTopic, wire: string, label: string, group: TopicGroup, description: string): TopicInfo => ({
  topic,
  wire,
  label,
  group,
  description,
  emitted: false,
});

export const TOPICS: readonly TopicInfo[] = [
  // ── orders ──
  { topic: "ORDERS_CREATE", wire: "orders/create", label: "Order created", group: "orders", description: "A new order was placed, however it was paid.", emitted: true },
  { topic: "ORDERS_UPDATED", wire: "orders/updated", label: "Order updated", group: "orders", description: "Anything about an order changed that isn't covered by a more specific topic.", emitted: true },
  { topic: "ORDERS_PAID", wire: "orders/paid", label: "Order paid", group: "orders", description: "An order became fully paid (a capture, a manual payment, a card charge).", emitted: true },
  { topic: "ORDERS_CANCELLED", wire: "orders/cancelled", label: "Order cancelled", group: "orders", description: "An order was cancelled.", emitted: true },
  { topic: "ORDERS_FULFILLED", wire: "orders/fulfilled", label: "Order fulfilled", group: "orders", description: "Every item on an order has shipped or been picked up.", emitted: true },
  { topic: "ORDERS_PARTIALLY_FULFILLED", wire: "orders/partially_fulfilled", label: "Order partially fulfilled", group: "orders", description: "Some — not all — of an order has shipped.", emitted: true },
  { topic: "REFUNDS_CREATE", wire: "refunds/create", label: "Refund created", group: "orders", description: "Money was refunded, or items were taken off an order.", emitted: true },
  { topic: "FULFILLMENTS_CREATE", wire: "fulfillments/create", label: "Fulfillment created", group: "orders", description: "Items were fulfilled, with their tracking details.", emitted: true },
  notYet("ORDER_TRANSACTIONS_CREATE", "order_transactions/create", "Order transaction created", "orders", "Each payment, capture, refund or void as it is recorded."),
  {
    topic: "ORDER_EDITS_CREATE",
    wire: "order_edits/create",
    label: "Order edited",
    group: "orders",
    description: "An order's items were changed after it was placed: what was added, what was removed and the money either way.",
    emitted: true,
  },
  { topic: "RETURNS_CREATE", wire: "returns/create", label: "Return created", group: "orders", description: "A customer return was recorded or requested.", emitted: true },
  {
    topic: "RETURNS_UPDATE",
    wire: "returns/update",
    label: "Return updated",
    group: "orders",
    description: "A return moved on: approved, declined, items received, closed, or refunded.",
    emitted: true,
  },
  {
    topic: "FULFILLMENTS_UPDATE",
    wire: "fulfillments/update",
    label: "Fulfillment updated",
    group: "orders",
    description: "A fulfillment's tracking or status changed — a new tracking number, or the shipment cancelled.",
    emitted: true,
  },
  {
    topic: "FULFILLMENT_EVENTS_CREATE",
    wire: "fulfillment_events/create",
    label: "Delivery progress",
    group: "orders",
    description: "In transit, out for delivery, delivered — every delivery status the merchant records against a shipment.",
    emitted: true,
  },
  notYet("DRAFT_ORDERS_CREATE", "draft_orders/create", "Draft order created", "orders", "A draft order was created."),
  notYet("DRAFT_ORDERS_UPDATE", "draft_orders/update", "Draft order updated", "orders", "A draft order changed."),
  notYet("DRAFT_ORDERS_DELETE", "draft_orders/delete", "Draft order deleted", "orders", "A draft order was deleted."),
  notYet("CHECKOUTS_CREATE", "checkouts/create", "Checkout started", "orders", "A buyer started checking out."),
  notYet("CHECKOUTS_UPDATE", "checkouts/update", "Checkout updated", "orders", "A checkout in progress changed."),
  notYet("CARTS_CREATE", "carts/create", "Cart created", "orders", "A buyer created a cart."),
  notYet("CARTS_UPDATE", "carts/update", "Cart updated", "orders", "A cart's contents changed."),

  // ── products ──
  { topic: "PRODUCTS_CREATE", wire: "products/create", label: "Product created", group: "products", description: "A product was added to the catalogue.", emitted: true },
  { topic: "PRODUCTS_UPDATE", wire: "products/update", label: "Product updated", group: "products", description: "A product was edited, restatused or retagged.", emitted: true },
  { topic: "PRODUCTS_DELETE", wire: "products/delete", label: "Product deleted", group: "products", description: "A product was deleted; the payload carries what identified it.", emitted: true },
  notYet("VARIANTS_IN_STOCK", "variants/in_stock", "Variant back in stock", "products", "A variant's stock went above zero."),
  notYet("VARIANTS_OUT_OF_STOCK", "variants/out_of_stock", "Variant out of stock", "products", "A variant's stock reached zero."),

  // ── collections ──
  { topic: "COLLECTIONS_CREATE", wire: "collections/create", label: "Collection created", group: "collections", description: "A collection was created.", emitted: true },
  { topic: "COLLECTIONS_UPDATE", wire: "collections/update", label: "Collection updated", group: "collections", description: "A collection was edited, or an automated collection's membership changed.", emitted: true },
  { topic: "COLLECTIONS_DELETE", wire: "collections/delete", label: "Collection deleted", group: "collections", description: "A collection was deleted.", emitted: true },

  // ── customers ──
  { topic: "CUSTOMERS_CREATE", wire: "customers/create", label: "Customer created", group: "customers", description: "A customer record was created.", emitted: true },
  { topic: "CUSTOMERS_UPDATE", wire: "customers/update", label: "Customer updated", group: "customers", description: "A customer's details, tags, consent or addresses changed.", emitted: true },
  { topic: "CUSTOMERS_DELETE", wire: "customers/delete", label: "Customer deleted", group: "customers", description: "A customer was deleted; the payload carries what identified them.", emitted: true },
  notYet("CUSTOMERS_EMAIL_MARKETING_CONSENT_UPDATE", "customers/email_marketing_consent_update", "Marketing consent changed", "customers", "Covered by customers/update in this version."),

  // ── inventory ──
  { topic: "INVENTORY_LEVELS_UPDATE", wire: "inventory_levels/update", label: "Stock changed", group: "inventory", description: "Stock moved at a location — orders, fulfillments, refunds and manual edits.", emitted: true },
  notYet("INVENTORY_ITEMS_CREATE", "inventory_items/create", "Inventory item created", "inventory", "A variant started being stocked."),
  notYet("INVENTORY_ITEMS_UPDATE", "inventory_items/update", "Inventory item updated", "inventory", "An item's cost, SKU or tracking changed."),
  notYet("INVENTORY_ITEMS_DELETE", "inventory_items/delete", "Inventory item deleted", "inventory", "An item stopped being stocked."),
  notYet("INVENTORY_LEVELS_CONNECT", "inventory_levels/connect", "Stocked at a location", "inventory", "An item was stocked at a new location."),
  notYet("INVENTORY_LEVELS_DISCONNECT", "inventory_levels/disconnect", "Unstocked at a location", "inventory", "An item stopped being stocked at a location."),

  // ── the rest of Appendix A.20, kept so a subscription never needs an ALTER TYPE later ──
  notYet("DISCOUNTS_CREATE", "discounts/create", "Discount created", "orders", "A discount was created."),
  notYet("DISCOUNTS_UPDATE", "discounts/update", "Discount updated", "orders", "A discount changed."),
  notYet("DISCOUNTS_DELETE", "discounts/delete", "Discount deleted", "orders", "A discount was deleted."),
  notYet("THEMES_PUBLISH", "themes/publish", "Theme published", "products", "A theme became the live one."),
  notYet("SHOP_UPDATE", "shop/update", "Store settings changed", "products", "The store's own settings changed."),
];

const BY_TOPIC = new Map(TOPICS.map((t) => [t.topic, t]));

/** The topics a merchant may subscribe to: everything Shopcraft actually sends today. */
export const EMITTED_TOPICS: readonly WebhookTopic[] = TOPICS.filter((t) => t.emitted).map((t) => t.topic);

export function topicInfo(topic: WebhookTopic): TopicInfo {
  const info = BY_TOPIC.get(topic);
  if (!info) throw new Error(`Unknown webhook topic ${topic}`);
  return info;
}

/** "orders/paid" — what travels on the wire and in the envelope. */
export const topicWire = (topic: WebhookTopic) => topicInfo(topic).wire;

/** The store stub every envelope carries. */
export type WebhookShop = { id: string; handle: string; name: string; domain: string | null };

export type WebhookEnvelope = {
  apiVersion: string;
  topic: string;
  eventId: string;
  occurredAt: string;
  test: boolean;
  shop: WebhookShop;
  data: unknown;
};

/** Stand-in `data` for the "Send test" button and the payload preview on the endpoint page. */
const SAMPLE_DATA: Partial<Record<WebhookTopic, unknown>> = {
  ORDERS_CREATE: sampleOrder(),
  ORDERS_UPDATED: sampleOrder(),
  ORDERS_PAID: sampleOrder(),
  ORDERS_CANCELLED: sampleOrder(),
  ORDERS_FULFILLED: sampleOrder(),
  ORDERS_PARTIALLY_FULFILLED: sampleOrder(),
  REFUNDS_CREATE: {
    id: "0199f0c2-0000-7000-8000-0000000000aa",
    orderId: "0199f0c2-0000-7000-8000-000000000001",
    orderName: "#1001",
    note: "Wrong size",
    currencyCode: "USD",
    totalRefunded: 2500,
    createdAt: "2026-09-16T10:05:00.000Z",
    lineItems: [{ lineItemId: "0199f0c2-0000-7000-8000-000000000011", quantity: 1, restockType: "RETURN", subtotal: 2500, totalTax: 0 }],
    shippingLines: [],
    transactions: [{ kind: "REFUND", status: "SUCCESS", amount: 2500, gateway: "stripe", currencyCode: "USD" }],
  },
  RETURNS_CREATE: sampleReturn(),
  RETURNS_UPDATE: sampleReturn(),
  ORDER_EDITS_CREATE: {
    id: "0199f0c2-0000-7000-8000-0000000000ee",
    orderId: "0199f0c2-0000-7000-8000-000000000001",
    orderName: "#1001",
    orderFinancialStatus: "PARTIALLY_PAID",
    currencyCode: "USD",
    reason: "Customer added a mug",
    notifyCustomer: true,
    addedSubtotal: 1200,
    addedTax: 0,
    addedTotal: 1200,
    removedSubtotal: 2500,
    removedTax: 0,
    removedTotal: 2500,
    orderTotalPrice: 4200,
    orderCurrentTotalPrice: 1700,
    orderTotalOutstanding: 1200,
    appliedAt: "2026-09-16T12:30:00.000Z",
    createdAt: "2026-09-16T12:30:00.000Z",
    addedLineItems: [
      {
        lineItemId: "0199f0c2-0000-7000-8000-000000000012",
        title: "Enamel camp mug",
        variantTitle: null,
        sku: "MUG-01",
        productId: "0199f0c2-0000-7000-8000-000000000022",
        variantId: "0199f0c2-0000-7000-8000-000000000053",
        quantity: 1,
        originalUnitPrice: 1200,
        discountedTotal: 1200,
        currencyCode: "USD",
      },
    ],
    removedLineItems: [{ lineItemId: "0199f0c2-0000-7000-8000-000000000011", quantity: 1, restockType: "CANCEL", subtotal: 2500, totalTax: 0, currencyCode: "USD" }],
    refundId: "0199f0c2-0000-7000-8000-0000000000ee",
    refundedAmount: 2500,
  },
  FULFILLMENTS_CREATE: sampleFulfillment(),
  // the same shape: one builder serves both, and an update is the shipment as it now reads
  FULFILLMENTS_UPDATE: sampleFulfillment({ displayStatus: "IN_TRANSIT" }),
  FULFILLMENT_EVENTS_CREATE: {
    id: "0199f0c2-0000-7000-8000-0000000000bd",
    fulfillmentId: "0199f0c2-0000-7000-8000-0000000000bb",
    fulfillmentName: "#1001.1",
    fulfillmentDisplayStatus: "IN_TRANSIT",
    orderId: "0199f0c2-0000-7000-8000-000000000001",
    orderName: "#1001",
    status: "IN_TRANSIT",
    happenedAt: "2026-09-16T13:00:00.000Z",
    message: null,
    city: null,
    country: null,
  },
  PRODUCTS_CREATE: sampleProduct(),
  PRODUCTS_UPDATE: sampleProduct(),
  PRODUCTS_DELETE: { id: "0199f0c2-0000-7000-8000-000000000021", title: "Everyday Tee", handle: "everyday-tee", deletedAt: "2026-09-16T10:00:00.000Z" },
  COLLECTIONS_CREATE: sampleCollection(),
  COLLECTIONS_UPDATE: sampleCollection(),
  COLLECTIONS_DELETE: { id: "0199f0c2-0000-7000-8000-000000000031", title: "Summer", handle: "summer", deletedAt: "2026-09-16T10:00:00.000Z" },
  CUSTOMERS_CREATE: sampleCustomer(),
  CUSTOMERS_UPDATE: sampleCustomer(),
  CUSTOMERS_DELETE: { id: "0199f0c2-0000-7000-8000-000000000041", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: null, deletedAt: "2026-09-16T10:00:00.000Z" },
  INVENTORY_LEVELS_UPDATE: {
    inventoryItemId: "0199f0c2-0000-7000-8000-000000000051",
    locationId: "0199f0c2-0000-7000-8000-0000000000cc",
    variantId: "0199f0c2-0000-7000-8000-000000000052",
    productId: "0199f0c2-0000-7000-8000-000000000021",
    sku: "TEE-M-BLK",
    available: 11,
    committed: 1,
    reserved: 0,
    incoming: 0,
    damaged: 0,
    safetyStock: 0,
    qualityControl: 0,
    reason: "ORDER_PLACED",
    referenceDocumentUri: "order:0199f0c2-0000-7000-8000-000000000001",
    changes: { available: -1, committed: 1 },
    updatedAt: "2026-09-16T10:00:00.000Z",
  },
};

function sampleOrder() {
  return {
    id: "0199f0c2-0000-7000-8000-000000000001",
    name: "#1001",
    number: 1001,
    email: "ada@example.com",
    phone: null,
    currencyCode: "USD",
    financialStatus: "PAID",
    fulfillmentStatus: "UNFULFILLED",
    test: false,
    note: null,
    tags: ["vip"],
    totalPrice: 3000,
    currentTotalPrice: 3000,
    subtotalPrice: 2500,
    currentSubtotalPrice: 2500,
    totalTax: 0,
    totalShipping: 500,
    totalDiscounts: 0,
    totalReceived: 3000,
    totalRefunded: 0,
    totalOutstanding: 0,
    customer: { id: "0199f0c2-0000-7000-8000-000000000041", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: null },
    shippingAddress: { firstName: "Ada", lastName: "Lovelace", address1: "1 Main St", address2: null, city: "Springfield", provinceCode: "IL", countryCode: "US", zip: "62701", phone: null },
    billingAddress: null,
    lineItems: [
      {
        id: "0199f0c2-0000-7000-8000-000000000011",
        title: "Everyday Tee",
        variantTitle: "Medium / Black",
        sku: "TEE-M-BLK",
        quantity: 1,
        currentQuantity: 1,
        fulfilledQuantity: 0,
        refundedQuantity: 0,
        originalUnitPrice: 2500,
        discountedTotal: 2500,
        productId: "0199f0c2-0000-7000-8000-000000000021",
        variantId: "0199f0c2-0000-7000-8000-000000000052",
        isGiftCard: false,
        requiresShipping: true,
        currencyCode: "USD",
      },
    ],
    shippingLines: [{ title: "Standard", code: "standard", originalPrice: 500, discountedPrice: 500, currencyCode: "USD" }],
    discountApplications: [],
    taxLines: [],
    fulfillments: [],
    cancelledAt: null,
    cancelReason: null,
    processedAt: "2026-09-16T10:00:00.000Z",
    createdAt: "2026-09-16T10:00:00.000Z",
    updatedAt: "2026-09-16T10:00:00.000Z",
    adminUrl: "https://example.com/store/demo/orders/0199f0c2-0000-7000-8000-000000000001",
  };
}

function sampleFulfillment(over: { displayStatus?: string } = {}) {
  return {
    id: "0199f0c2-0000-7000-8000-0000000000bb",
    name: "#1001.1",
    orderId: "0199f0c2-0000-7000-8000-000000000001",
    orderName: "#1001",
    orderFulfillmentStatus: "FULFILLED",
    status: "SUCCESS",
    displayStatus: over.displayStatus ?? "FULFILLED",
    locationId: "0199f0c2-0000-7000-8000-0000000000cc",
    notifyCustomer: true,
    createdAt: "2026-09-16T11:00:00.000Z",
    trackingInfo: [{ company: "Royal Mail", number: "AB123456789GB", url: "https://example.com/track/AB123456789GB" }],
    lineItems: [{ lineItemId: "0199f0c2-0000-7000-8000-000000000011", quantity: 1 }],
  };
}

function sampleReturn() {
  return {
    id: "0199f0c2-0000-7000-8000-0000000000dd",
    name: "#1001-R1",
    number: 1,
    status: "OPEN",
    orderId: "0199f0c2-0000-7000-8000-000000000001",
    orderName: "#1001",
    orderFinancialStatus: "PAID",
    orderFulfillmentStatus: "FULFILLED",
    note: "Customer is posting it back this week",
    declineReason: null,
    declineNote: null,
    requestedAt: null,
    approvedAt: null,
    declinedAt: null,
    closedAt: null,
    createdAt: "2026-09-16T12:00:00.000Z",
    updatedAt: "2026-09-16T12:00:00.000Z",
    lineItems: [
      {
        id: "0199f0c2-0000-7000-8000-0000000000de",
        lineItemId: "0199f0c2-0000-7000-8000-000000000011",
        title: "Everyday Tee",
        variantTitle: "Medium / Black",
        sku: "TEE-M-BLK",
        productId: "0199f0c2-0000-7000-8000-000000000021",
        variantId: "0199f0c2-0000-7000-8000-000000000052",
        quantity: 1,
        receivedQuantity: 0,
        restockedQuantity: 0,
        damagedQuantity: 0,
        refundedQuantity: 0,
        reason: "SIZE_TOO_SMALL",
        reasonNote: null,
      },
    ],
    refundIds: [],
  };
}

function sampleProduct() {
  return {
    id: "0199f0c2-0000-7000-8000-000000000021",
    title: "Everyday Tee",
    handle: "everyday-tee",
    status: "ACTIVE",
    vendor: "Acme",
    productType: "Shirts",
    tags: ["cotton"],
    descriptionHtml: "<p>A tee for every day.</p>",
    seo: { title: null, description: null },
    publishedAt: "2026-09-16T10:00:00.000Z",
    createdAt: "2026-09-16T10:00:00.000Z",
    updatedAt: "2026-09-16T10:00:00.000Z",
    options: [{ name: "Size", position: 1, values: ["Small", "Medium"] }],
    variants: [
      {
        id: "0199f0c2-0000-7000-8000-000000000052",
        title: "Medium / Black",
        sku: "TEE-M-BLK",
        barcode: null,
        price: 2500,
        compareAtPrice: null,
        currencyCode: "USD",
        position: 1,
        taxable: true,
        requiresShipping: true,
        inventoryPolicy: "DENY",
        inventoryTracked: true,
        inventoryQuantity: 12,
        weightGrams: 200,
      },
    ],
    media: [{ url: "https://example.com/media/tee.jpg", alt: "A black tee" }],
    collectionIds: ["0199f0c2-0000-7000-8000-000000000031"],
  };
}

function sampleCollection() {
  return {
    id: "0199f0c2-0000-7000-8000-000000000031",
    title: "Summer",
    handle: "summer",
    type: "SMART",
    sortOrder: "BEST_SELLING",
    descriptionHtml: "",
    publishedAt: "2026-09-16T10:00:00.000Z",
    productsCount: 4,
    appliedDisjunctively: false,
    rules: [{ column: "TAG", relation: "EQUALS", condition: "summer" }],
    seo: { title: null, description: null },
    createdAt: "2026-09-16T10:00:00.000Z",
    updatedAt: "2026-09-16T10:00:00.000Z",
  };
}

function sampleCustomer() {
  return {
    id: "0199f0c2-0000-7000-8000-000000000041",
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    phone: null,
    note: null,
    tags: ["vip"],
    taxExempt: false,
    verifiedEmail: true,
    emailMarketingState: "SUBSCRIBED",
    emailMarketingOptInLevel: "SINGLE_OPT_IN",
    numberOfOrders: 3,
    amountSpent: 9000,
    currencyCode: "USD",
    defaultAddress: { firstName: "Ada", lastName: "Lovelace", address1: "1 Main St", address2: null, city: "Springfield", provinceCode: "IL", countryCode: "US", zip: "62701", phone: null },
    createdAt: "2026-09-16T10:00:00.000Z",
    updatedAt: "2026-09-16T10:00:00.000Z",
  };
}

/**
 * The envelope a "Send test" delivers and the endpoint page previews. Same shape as a real
 * emission, with `test: true` and stand-in data, so a receiver written against it keeps working.
 */
export function sampleEnvelope(topic: WebhookTopic, shop: WebhookShop, eventId = "0199f0c2-0000-7000-8000-000000000000"): WebhookEnvelope {
  return {
    apiVersion: WEBHOOK_API_VERSION,
    topic: topicWire(topic),
    eventId,
    occurredAt: "2026-09-16T10:00:00.000Z",
    test: true,
    shop,
    data: SAMPLE_DATA[topic] ?? {},
  };
}

export const hasSampleData = (topic: WebhookTopic) => SAMPLE_DATA[topic] !== undefined;
