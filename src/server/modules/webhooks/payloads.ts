import "server-only";
import type { Prisma, WebhookTopic } from "@/generated/prisma/client";
import type { db } from "@/server/db";
import { platformUrl } from "@/lib/hosts";
import { orderMarketInfo } from "@/lib/commerce/markets";

/**
 * The `data` half of every envelope, version 2026-09.
 *
 * Rules that hold for all of them:
 * - money is an integer in minor units, and every object that carries money carries its
 *   `currencyCode` too; tax rates stay ppm and discount percentages bps, exactly as stored;
 * - nothing secret travels: no `Order.statusPageToken` (it is a capability — anyone holding the URL
 *   can read the order), no gift-card codes or their ciphertext, no client IP, no staff user ids,
 *   no session or OTP data;
 * - a builder runs inside the emitting transaction, so it sees the write that caused it.
 */

type Client = Prisma.TransactionClient | typeof db;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function address(a: {
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  provinceCode: string | null;
  country: string | null;
  countryCode: string | null;
  zip: string | null;
  phone: string | null;
} | null) {
  if (!a) return null;
  return {
    firstName: a.firstName,
    lastName: a.lastName,
    company: a.company,
    address1: a.address1,
    address2: a.address2,
    city: a.city,
    province: a.province,
    provinceCode: a.provinceCode,
    country: a.country,
    countryCode: a.countryCode,
    zip: a.zip,
    phone: a.phone,
  };
}

/** The *_DELETE topics: the row is gone, so we send what identified it and when it went. */
export function deletePayload(fields: Record<string, unknown>) {
  return { ...fields, deletedAt: new Date().toISOString() };
}

// ───────────────────────── orders ─────────────────────────

export async function orderPayload(client: Client, storeId: string, orderId: string) {
  // a store IS an organization (same id): the slug is the handle the admin URL uses
  const organization = await client.organization.findUnique({ where: { id: storeId }, select: { slug: true } });
  const order = await client.order.findFirstOrThrow({
    where: { id: orderId, storeId },
    include: {
      customer: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
      shippingAddress: true,
      billingAddress: true,
      lineItems: { orderBy: { createdAt: "asc" }, include: { taxLines: true, discountAllocations: { include: { discountApplication: { select: { index: true, title: true } } } } } },
      shippingLines: { orderBy: { id: "asc" }, include: { taxLines: true } },
      discountApplications: { orderBy: { index: "asc" } },
      taxLines: true,
      fulfillments: { include: { trackingInfo: true, lineItems: true } },
    },
  });
  const currencyCode = order.currencyCode;
  return {
    id: order.id,
    name: order.name,
    number: order.number,
    email: order.email,
    phone: order.phone,
    currencyCode,
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    test: order.test,
    note: order.note,
    tags: order.tags,
    totalPrice: order.totalPrice,
    currentTotalPrice: order.currentTotalPrice,
    subtotalPrice: order.subtotalPrice,
    currentSubtotalPrice: order.currentSubtotalPrice,
    totalTax: order.totalTax,
    currentTotalTax: order.currentTotalTax,
    totalShipping: order.totalShippingPrice,
    currentShippingPrice: order.currentShippingPrice,
    totalDiscounts: order.totalDiscounts,
    currentTotalDiscounts: order.currentTotalDiscounts,
    taxesIncluded: order.taxesIncluded,
    // the market this order was priced in. Every amount here is `currencyCode`, which is what was
    // charged; the presentment pair is only what the storefront printed, and `priceAdjustmentBps` is
    // the adjustment already baked into every `originalUnitPrice` below.
    market: orderMarketInfo(order),
    totalReceived: order.totalReceived,
    totalRefunded: order.totalRefunded,
    totalCapturable: order.totalCapturable,
    totalOutstanding: order.totalOutstanding,
    customer: order.customer,
    shippingAddress: address(order.shippingAddress),
    billingAddress: address(order.billingAddress),
    lineItems: order.lineItems.map((l) => ({
      id: l.id,
      title: l.title,
      variantTitle: l.variantTitle,
      sku: l.sku,
      vendor: l.vendor,
      quantity: l.quantity,
      currentQuantity: l.currentQuantity,
      fulfilledQuantity: l.fulfilledQuantity,
      refundedQuantity: l.refundedQuantity,
      originalUnitPrice: l.originalUnitPrice,
      originalTotal: l.originalTotal,
      discountedTotal: l.discountedTotal,
      totalDiscount: l.totalDiscount,
      productId: l.productId,
      variantId: l.variantId,
      isGiftCard: l.isGiftCard,
      requiresShipping: l.requiresShipping,
      taxable: l.taxable,
      currencyCode,
      discountAllocations: l.discountAllocations.map((a) => ({ applicationIndex: a.discountApplication.index, title: a.discountApplication.title, allocatedAmount: a.allocatedAmount, currencyCode })),
      taxLines: l.taxLines.map((t) => ({ title: t.title, ratePpm: t.ratePpm, price: t.price, currencyCode })),
    })),
    shippingLines: order.shippingLines.map((s) => ({
      id: s.id,
      title: s.title,
      code: s.code,
      deliveryMethodType: s.deliveryMethodType,
      originalPrice: s.originalPrice,
      discountedPrice: s.discountedPrice,
      currentDiscountedPrice: s.currentDiscountedPrice,
      currencyCode,
      taxLines: s.taxLines.map((t) => ({ title: t.title, ratePpm: t.ratePpm, price: t.price, currencyCode })),
    })),
    discountApplications: order.discountApplications.map((d) => ({
      index: d.index,
      type: d.type,
      title: d.title,
      code: d.code,
      discountClass: d.discountClass,
      allocationMethod: d.allocationMethod,
      targetSelection: d.targetSelection,
      targetType: d.targetType,
      valueType: d.valueType,
      percentageBps: d.percentageBps,
      amount: d.amount,
      currencyCode,
    })),
    taxLines: order.taxLines.map((t) => ({ title: t.title, ratePpm: t.ratePpm, price: t.price, currencyCode })),
    fulfillments: order.fulfillments.map((f) => ({
      id: f.id,
      name: f.name,
      status: f.status,
      displayStatus: f.displayStatus,
      locationId: f.locationId,
      createdAt: iso(f.createdAt),
      deliveredAt: iso(f.deliveredAt),
      trackingInfo: f.trackingInfo.map((t) => ({ company: t.company, number: t.number, url: t.url })),
      lineItems: f.lineItems.map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })),
    })),
    cancelledAt: iso(order.cancelledAt),
    cancelReason: order.cancelReason,
    closedAt: iso(order.closedAt),
    processedAt: iso(order.processedAt),
    createdAt: iso(order.createdAt),
    updatedAt: iso(order.updatedAt),
    // deliberately not the customer-facing status page: that URL embeds the order's status-page token
    adminUrl: platformUrl(`/store/${organization?.slug ?? storeId}/orders/${order.id}`),
  };
}

export async function refundPayload(client: Client, storeId: string, refundId: string) {
  const refund = await client.refund.findFirstOrThrow({
    where: { id: refundId, storeId },
    include: {
      order: { select: { id: true, name: true, currencyCode: true, financialStatus: true } },
      lineItems: true,
      shippingLines: { orderBy: { id: "asc" } },
      transactions: { select: { kind: true, status: true, amount: true, gateway: true, formattedGateway: true, currencyCode: true, processedAt: true } },
      adjustments: { select: { kind: true, amount: true, reason: true } },
    },
  });
  const currencyCode = refund.order.currencyCode;
  return {
    id: refund.id,
    orderId: refund.order.id,
    orderName: refund.order.name,
    orderFinancialStatus: refund.order.financialStatus,
    note: refund.note,
    currencyCode,
    totalRefunded: refund.totalRefunded,
    notifyCustomer: refund.notifyCustomer,
    processedAt: iso(refund.processedAt),
    createdAt: iso(refund.createdAt),
    lineItems: refund.lineItems.map((l) => ({
      lineItemId: l.lineItemId,
      quantity: l.quantity,
      restockType: l.restockType,
      restocked: l.restocked,
      locationId: l.locationId,
      price: l.price,
      subtotal: l.subtotal,
      totalTax: l.totalTax,
      currencyCode,
    })),
    shippingLines: refund.shippingLines.map((s) => ({ shippingLineId: s.shippingLineId, subtotalAmount: s.subtotalAmount, taxAmount: s.taxAmount, currencyCode })),
    adjustments: refund.adjustments.map((a) => ({ kind: a.kind, amount: a.amount, reason: a.reason, currencyCode })),
    transactions: refund.transactions.map((t) => ({ kind: t.kind, status: t.status, amount: t.amount, gateway: t.gateway, formattedGateway: t.formattedGateway, currencyCode: t.currencyCode, processedAt: iso(t.processedAt) })),
  };
}

export async function fulfillmentPayload(client: Client, storeId: string, fulfillmentId: string) {
  const fulfillment = await client.fulfillment.findFirstOrThrow({
    where: { id: fulfillmentId, storeId },
    include: { trackingInfo: true, lineItems: true, order: { select: { id: true, name: true, fulfillmentStatus: true } } },
  });
  return {
    id: fulfillment.id,
    name: fulfillment.name,
    orderId: fulfillment.order.id,
    orderName: fulfillment.order.name,
    orderFulfillmentStatus: fulfillment.order.fulfillmentStatus,
    status: fulfillment.status,
    displayStatus: fulfillment.displayStatus,
    locationId: fulfillment.locationId,
    notifyCustomer: fulfillment.notifyCustomer,
    createdAt: iso(fulfillment.createdAt),
    trackingInfo: fulfillment.trackingInfo.map((t) => ({ company: t.company, number: t.number, url: t.url })),
    lineItems: fulfillment.lineItems.map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })),
  };
}

/**
 * One recorded delivery status: in transit, out for delivery, delivered, picked up.
 *
 * The event row is the news; the fulfillment's own `displayStatus` is what the shipment now reads,
 * and the two can differ by design — marking a parcel "in transit" a second time writes a second
 * event while the display status was already IN_TRANSIT. Nothing about the buyer travels here: the
 * order this belongs to arrives as its own orders/updated, and `fulfillmentPayload` carries the
 * shipment itself.
 */
export async function fulfillmentEventPayload(client: Client, storeId: string, eventId: string) {
  const event = await client.fulfillmentEvent.findFirstOrThrow({
    where: { id: eventId, storeId },
    include: { fulfillment: { select: { id: true, name: true, displayStatus: true, order: { select: { id: true, name: true } } } } },
  });
  return {
    id: event.id,
    fulfillmentId: event.fulfillmentId,
    fulfillmentName: event.fulfillment.name,
    fulfillmentDisplayStatus: event.fulfillment.displayStatus,
    orderId: event.fulfillment.order.id,
    orderName: event.fulfillment.order.name,
    status: event.status,
    happenedAt: iso(event.happenedAt),
    message: event.message,
    city: event.city,
    country: event.country,
  };
}

/**
 * A customer return and what has happened to its units so far. Quantities, not money: the refund
 * that settles a return arrives as its own refunds/create, and `refundIds` ties the two together.
 */
export async function returnPayload(client: Client, storeId: string, returnId: string) {
  const row = await client.return.findFirstOrThrow({
    where: { id: returnId, storeId },
    include: {
      order: { select: { id: true, name: true, financialStatus: true, fulfillmentStatus: true } },
      lineItems: { include: { lineItem: { select: { title: true, variantTitle: true, sku: true, productId: true, variantId: true } } } },
      refunds: { select: { id: true, totalRefunded: true } },
    },
  });
  return {
    id: row.id,
    name: row.name,
    number: row.number,
    status: row.status,
    orderId: row.order.id,
    orderName: row.order.name,
    orderFinancialStatus: row.order.financialStatus,
    orderFulfillmentStatus: row.order.fulfillmentStatus,
    note: row.note,
    declineReason: row.declineReason,
    declineNote: row.declineNote,
    requestedAt: iso(row.requestedAt),
    approvedAt: iso(row.approvedAt),
    declinedAt: iso(row.declinedAt),
    closedAt: iso(row.closedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    lineItems: row.lineItems.map((l) => ({
      id: l.id,
      lineItemId: l.lineItemId,
      title: l.lineItem.title,
      variantTitle: l.lineItem.variantTitle,
      sku: l.lineItem.sku,
      productId: l.lineItem.productId,
      variantId: l.lineItem.variantId,
      quantity: l.quantity,
      receivedQuantity: l.receivedQuantity,
      restockedQuantity: l.restockedQuantity,
      damagedQuantity: l.damagedQuantity,
      refundedQuantity: l.refundedQuantity,
      reason: l.reason,
      reasonNote: l.reasonNote,
    })),
    refundIds: row.refunds.map((r) => r.id),
  };
}

/**
 * One order edit: what it added, what it removed and the two figures the merchant saw — what the
 * customer now owes and what went back. Never netted: on a paid order both are non-zero at once.
 * The refund's own money arrives as its own refunds/create, tied here by `refundId`.
 */
export async function orderEditPayload(client: Client, storeId: string, orderEditId: string) {
  const edit = await client.orderEdit.findFirstOrThrow({
    where: { id: orderEditId, storeId },
    include: {
      order: { select: { id: true, name: true, currencyCode: true, financialStatus: true, totalPrice: true, currentTotalPrice: true, totalOutstanding: true } },
      lineItems: { orderBy: { createdAt: "asc" }, select: { id: true, title: true, variantTitle: true, sku: true, productId: true, variantId: true, quantity: true, originalUnitPrice: true, discountedTotal: true } },
      refund: { select: { id: true, totalRefunded: true, lineItems: { select: { lineItemId: true, quantity: true, restockType: true, subtotal: true, totalTax: true } } } },
    },
  });
  const currencyCode = edit.order.currencyCode;
  return {
    id: edit.id,
    orderId: edit.order.id,
    orderName: edit.order.name,
    orderFinancialStatus: edit.order.financialStatus,
    currencyCode,
    reason: edit.reason,
    notifyCustomer: edit.notifyCustomer,
    addedSubtotal: edit.addedSubtotal,
    addedTax: edit.addedTax,
    addedTotal: edit.addedTotal,
    removedSubtotal: edit.removedSubtotal,
    removedTax: edit.removedTax,
    removedTotal: edit.removedTotal,
    orderTotalPrice: edit.order.totalPrice,
    orderCurrentTotalPrice: edit.order.currentTotalPrice,
    orderTotalOutstanding: edit.order.totalOutstanding,
    appliedAt: iso(edit.appliedAt),
    createdAt: iso(edit.createdAt),
    addedLineItems: edit.lineItems.map((l) => ({
      lineItemId: l.id,
      title: l.title,
      variantTitle: l.variantTitle,
      sku: l.sku,
      productId: l.productId,
      variantId: l.variantId,
      quantity: l.quantity,
      originalUnitPrice: l.originalUnitPrice,
      discountedTotal: l.discountedTotal,
      currencyCode,
    })),
    removedLineItems: (edit.refund?.lineItems ?? []).map((l) => ({
      lineItemId: l.lineItemId,
      quantity: l.quantity,
      restockType: l.restockType,
      subtotal: l.subtotal,
      totalTax: l.totalTax,
      currencyCode,
    })),
    refundId: edit.refund?.id ?? null,
    refundedAmount: edit.refund?.totalRefunded ?? 0,
  };
}

// ───────────────────────── catalogue ─────────────────────────

export async function productPayload(client: Client, storeId: string, productId: string) {
  const product = await client.product.findFirstOrThrow({
    where: { id: productId, storeId },
    include: {
      options: { orderBy: { position: "asc" }, include: { optionValues: { orderBy: { position: "asc" } } } },
      variants: { orderBy: { position: "asc" }, include: { inventoryItem: { include: { inventoryLevels: { select: { available: true } } } } } },
      media: { orderBy: { position: "asc" }, include: { mediaFile: { select: { url: true, alt: true } } } },
      collections: { select: { collectionId: true } },
      store: { select: { currencyCode: true } },
    },
  });
  const currencyCode = product.store.currencyCode;
  return {
    id: product.id,
    title: product.title,
    handle: product.handle,
    status: product.status,
    vendor: product.vendor,
    productType: product.productType,
    category: product.category,
    tags: product.tags,
    descriptionHtml: product.descriptionHtml,
    seo: { title: product.seoTitle, description: product.seoDescription },
    templateSuffix: product.templateSuffix,
    publishedAt: iso(product.publishedAt),
    createdAt: iso(product.createdAt),
    updatedAt: iso(product.updatedAt),
    options: product.options.map((o) => ({ name: o.name, position: o.position, values: o.optionValues.map((v) => v.name) })),
    variants: product.variants.map((v) => ({
      id: v.id,
      title: v.title,
      sku: v.sku,
      barcode: v.barcode,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      currencyCode,
      position: v.position,
      taxable: v.taxable,
      requiresShipping: v.inventoryItem.requiresShipping,
      inventoryPolicy: v.inventoryPolicy,
      inventoryTracked: v.inventoryItem.tracked,
      inventoryQuantity: v.inventoryItem.inventoryLevels.reduce((sum, l) => sum + l.available, 0),
      inventoryItemId: v.inventoryItemId,
      weightGrams: v.inventoryItem.weightGrams,
    })),
    media: product.media.map((m) => ({ url: m.mediaFile.url, alt: m.mediaFile.alt })),
    collectionIds: product.collections.map((c) => c.collectionId),
  };
}

export async function collectionPayload(client: Client, storeId: string, collectionId: string) {
  const collection = await client.collection.findFirstOrThrow({
    where: { id: collectionId, storeId },
    include: { rules: { orderBy: { position: "asc" } }, image: { select: { url: true, alt: true } } },
  });
  return {
    id: collection.id,
    title: collection.title,
    handle: collection.handle,
    type: collection.type,
    sortOrder: collection.sortOrder,
    descriptionHtml: collection.descriptionHtml,
    image: collection.image ? { url: collection.image.url, alt: collection.image.alt } : null,
    publishedAt: iso(collection.publishedAt),
    productsCount: collection.productsCount,
    appliedDisjunctively: collection.ruleSetAppliedDisjunctively,
    rules: collection.rules.map((r) => ({ column: r.column, relation: r.relation, condition: r.condition })),
    seo: { title: collection.seoTitle, description: collection.seoDescription },
    templateSuffix: collection.templateSuffix,
    createdAt: iso(collection.createdAt),
    updatedAt: iso(collection.updatedAt),
  };
}

// ───────────────────────── customers ─────────────────────────

export async function customerPayload(client: Client, storeId: string, customerId: string) {
  const customer = await client.customer.findFirstOrThrow({
    where: { id: customerId, storeId },
    include: { defaultAddress: true, store: { select: { currencyCode: true } } },
  });
  return {
    id: customer.id,
    firstName: customer.firstName,
    lastName: customer.lastName,
    email: customer.email,
    phone: customer.phone,
    note: customer.note,
    tags: customer.tags,
    taxExempt: customer.taxExempt,
    verifiedEmail: customer.verifiedEmail,
    emailMarketingState: customer.emailMarketingState,
    emailMarketingOptInLevel: customer.emailMarketingOptInLevel,
    emailMarketingUpdatedAt: iso(customer.emailMarketingUpdatedAt),
    numberOfOrders: customer.numberOfOrders,
    amountSpent: customer.amountSpent,
    currencyCode: customer.store.currencyCode,
    defaultAddress: address(customer.defaultAddress),
    createdAt: iso(customer.createdAt),
    updatedAt: iso(customer.updatedAt),
  };
}

// ───────────────────────── inventory ─────────────────────────

export type InventoryLevelSnapshot = {
  inventoryItemId: string;
  locationId: string;
  available: number;
  committed: number;
  reserved: number;
  incoming: number;
  damaged: number;
  safetyStock: number;
  qualityControl: number;
};

/**
 * One stock change at one location, with the quantities as they are after it. The only lookup is
 * the variant/SKU behind the inventory item, and it only happens when somebody is subscribed.
 */
export async function inventoryLevelPayload(
  client: Client,
  storeId: string,
  input: { level: InventoryLevelSnapshot; reason: string; referenceDocumentUri: string | null; changes: Record<string, number> },
) {
  const item = await client.inventoryItem.findFirst({
    where: { id: input.level.inventoryItemId, storeId },
    select: { variant: { select: { id: true, productId: true, sku: true } } },
  });
  return {
    inventoryItemId: input.level.inventoryItemId,
    locationId: input.level.locationId,
    variantId: item?.variant?.id ?? null,
    productId: item?.variant?.productId ?? null,
    sku: item?.variant?.sku ?? null,
    available: input.level.available,
    committed: input.level.committed,
    reserved: input.level.reserved,
    incoming: input.level.incoming,
    damaged: input.level.damaged,
    safetyStock: input.level.safetyStock,
    qualityControl: input.level.qualityControl,
    reason: input.reason,
    referenceDocumentUri: input.referenceDocumentUri,
    changes: input.changes,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Which builder produces each emitted topic's `data`. Nothing reads this at runtime — it is the
 * coverage assertion tests/unit/webhooks/topics.test.ts makes, kept next to the builders so adding
 * a topic without a payload fails loudly.
 */
export const TOPIC_PAYLOAD_BUILDERS = {
  ORDERS_CREATE: orderPayload,
  ORDERS_UPDATED: orderPayload,
  ORDERS_PAID: orderPayload,
  ORDERS_CANCELLED: orderPayload,
  ORDERS_FULFILLED: orderPayload,
  ORDERS_PARTIALLY_FULFILLED: orderPayload,
  REFUNDS_CREATE: refundPayload,
  FULFILLMENTS_CREATE: fulfillmentPayload,
  FULFILLMENTS_UPDATE: fulfillmentPayload,
  FULFILLMENT_EVENTS_CREATE: fulfillmentEventPayload,
  RETURNS_CREATE: returnPayload,
  RETURNS_UPDATE: returnPayload,
  ORDER_EDITS_CREATE: orderEditPayload,
  PRODUCTS_CREATE: productPayload,
  PRODUCTS_UPDATE: productPayload,
  PRODUCTS_DELETE: deletePayload,
  COLLECTIONS_CREATE: collectionPayload,
  COLLECTIONS_UPDATE: collectionPayload,
  COLLECTIONS_DELETE: deletePayload,
  CUSTOMERS_CREATE: customerPayload,
  CUSTOMERS_UPDATE: customerPayload,
  CUSTOMERS_DELETE: deletePayload,
  INVENTORY_LEVELS_UPDATE: inventoryLevelPayload,
} satisfies Partial<Record<WebhookTopic, (...args: never[]) => unknown>>;
