import type { ProductCard, StorefrontProduct } from "@/server/storefront/queries";
import type { CartView } from "@/server/modules/cart";
import { applyMarketToCard, applyMarketToProduct, orderMarketInfo, type MarketPricing } from "@/lib/commerce/markets";
import type { ProductInput } from "@/lib/schemas/product";
import type { CollectionInput } from "@/lib/schemas/collection";

/**
 * The public JSON shapes. Routes hand these the service's own return value and never a Prisma row,
 * so the wire contract is one small file that can be read — and tested — on its own.
 *
 * House rules: money is an integer in minor units with the store's currencyCode beside it, rates
 * stay in bps, dates are ISO-8601 UTC strings, and ids are the uuid7 strings the admin shows.
 */

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

// ───────────────────────── Admin: products ─────────────────────────

type ProductListRow = {
  id: string;
  title: string;
  handle: string;
  status: string;
  vendor: string;
  productType: string;
  imageUrl: string | null;
  variantCount: number;
  inventory: number;
  updatedAt: Date;
};

export function adminProductListItem(row: ProductListRow, currencyCode: string) {
  return {
    id: row.id,
    title: row.title,
    handle: row.handle,
    status: row.status,
    vendor: row.vendor,
    productType: row.productType,
    imageUrl: row.imageUrl,
    variantCount: row.variantCount,
    /** Units across tracked variants, at every location. */
    inventoryQuantity: row.inventory,
    currencyCode,
    updatedAt: iso(row.updatedAt),
  };
}

type ProductForEdit = {
  id: string;
  input: ProductInput;
  createdAt: Date;
  updatedAt: Date;
  media: { id: string; url: string; alt: string | null; mimeType: string | null }[];
  smartCollections: { id: string; title: string }[];
};

/**
 * One product. `document` is the exact input PUT takes back, so a client can GET, change one field
 * and PUT without inventing a shape; everything beside it is read-only display data.
 */
export function adminProduct(product: ProductForEdit, currencyCode: string) {
  return {
    id: product.id,
    title: product.input.title,
    handle: product.input.handle,
    status: product.input.status,
    currencyCode,
    createdAt: iso(product.createdAt),
    updatedAt: iso(product.updatedAt),
    variants: product.input.variants.map((v) => ({
      id: v.id ?? null,
      optionValues: v.optionValues,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      sku: v.sku,
      barcode: v.barcode,
      tracked: v.tracked,
      inventoryPolicy: v.inventoryPolicy,
      requiresShipping: v.requiresShipping,
      weightGrams: v.weightGrams,
      inventory: v.inventory,
    })),
    media: product.media,
    /** Automated collections the product fell into; they can't be set through `document`. */
    smartCollections: product.smartCollections,
    document: product.input,
  };
}

// ───────────────────────── Admin: collections ─────────────────────────

type CollectionListRow = { id: string; title: string; handle: string; type: string; productsCount: number; imageUrl: string | null; published: boolean };

export function adminCollectionListItem(row: CollectionListRow) {
  return { id: row.id, title: row.title, handle: row.handle, type: row.type, productsCount: row.productsCount, imageUrl: row.imageUrl, published: row.published };
}

type CollectionForEdit = { id: string; input: CollectionInput; productsCount: number; imageUrl: string | null; products: { id: string; title: string; status: string }[] };

/**
 * Same contract as a product: `document` is what PUT takes back. The two product-shaped fields are
 * deliberately different lengths on a long manual collection — `document.productIds` is complete
 * (getCollectionDocument reads every membership row), while `products` carries the first 250 rows
 * with their titles and images, for a client that wants to show the collection rather than replace
 * it. `productsCount` is the real number in both cases. An automated collection's ids stay capped
 * at 250, because its membership is written by its rules and PUT ignores the ids it is sent.
 */
export function adminCollection(collection: CollectionForEdit) {
  return {
    id: collection.id,
    title: collection.input.title,
    handle: collection.input.handle,
    type: collection.input.type,
    published: collection.input.published,
    productsCount: collection.productsCount,
    imageUrl: collection.imageUrl,
    products: collection.products,
    document: collection.input,
  };
}

// ───────────────────────── Admin: customers ─────────────────────────

type CustomerListRow = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  emailMarketingState: string;
  numberOfOrders: number;
  amountSpent: number;
  tags: string[];
  state: string;
  createdAt: Date;
  defaultAddress?: { city: string | null; province: string | null; provinceCode: string | null; country: string | null; countryCode: string | null } | null;
};

export function adminCustomerListItem(row: CustomerListRow, currencyCode: string) {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    state: row.state,
    emailMarketingState: row.emailMarketingState,
    numberOfOrders: row.numberOfOrders,
    amountSpent: row.amountSpent,
    currencyCode,
    tags: row.tags,
    defaultAddress: row.defaultAddress
      ? { city: row.defaultAddress.city, province: row.defaultAddress.province, provinceCode: row.defaultAddress.provinceCode, country: row.defaultAddress.country, countryCode: row.defaultAddress.countryCode }
      : null,
    createdAt: iso(row.createdAt),
  };
}

type CustomerProfileShape = {
  customer: CustomerListRow & { note: string | null; taxExempt: boolean; updatedAt: Date; addresses: unknown[] };
  orderCount: number;
  orders: { id: string; name: string; createdAt: Date; financialStatus: string; fulfillmentStatus: string | null; currentTotalPrice: number; currencyCode: string }[];
};

export function adminCustomer(profile: CustomerProfileShape, currencyCode: string) {
  const c = profile.customer;
  return {
    ...adminCustomerListItem(c, currencyCode),
    note: c.note,
    taxExempt: c.taxExempt,
    updatedAt: iso(c.updatedAt),
    addresses: c.addresses.map((a) => adminAddress(a as Record<string, unknown>)),
    orderCount: profile.orderCount,
    recentOrders: profile.orders.map((o) => ({
      id: o.id,
      name: o.name,
      createdAt: iso(o.createdAt),
      financialStatus: o.financialStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      totalPrice: o.currentTotalPrice,
      currencyCode: o.currencyCode,
    })),
  };
}

const ADDRESS_FIELDS = ["id", "firstName", "lastName", "company", "address1", "address2", "city", "province", "provinceCode", "country", "countryCode", "zip", "phone"] as const;

function adminAddress(address: Record<string, unknown>) {
  return Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, address[f] ?? null]));
}

// ───────────────────────── Admin: orders ─────────────────────────

type OrderCommon = {
  id: string;
  name: string;
  number: number;
  createdAt: Date;
  email: string | null;
  totalPrice: number;
  currentTotalPrice: number;
  currencyCode: string;
  financialStatus: string;
  fulfillmentStatus: string | null;
  cancelledAt: Date | null;
  archivedAt: Date | null;
  closedAt: Date | null;
  tags: string[];
  sourceName: string | null;
};

type OrderListRow = OrderCommon & { itemCount: number; customerName: string | null; customer: { id: string } | null };

function orderCommon(row: OrderCommon, customerId: string | null, customerName: string | null, itemCount: number) {
  return {
    id: row.id,
    name: row.name,
    number: row.number,
    email: row.email,
    customerId,
    customerName,
    financialStatus: row.financialStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    totalPrice: row.totalPrice,
    currentTotalPrice: row.currentTotalPrice,
    currencyCode: row.currencyCode,
    itemCount,
    tags: row.tags,
    sourceName: row.sourceName,
    cancelledAt: iso(row.cancelledAt),
    archivedAt: iso(row.archivedAt),
    closedAt: iso(row.closedAt),
    createdAt: iso(row.createdAt),
  };
}

export function adminOrderListItem(row: OrderListRow) {
  return orderCommon(row, row.customer?.id ?? null, row.customerName, row.itemCount);
}

type OrderDetailShape = {
  order: OrderCommon & {
    note: string | null;
    marketId: string | null;
    marketPriceAdjustmentBps: number;
    presentmentCurrencyCode: string | null;
    presentmentExchangeRate: { toString(): string } | null;
    subtotalPrice: number;
    totalShippingPrice: number;
    totalTax: number;
    totalDiscounts: number;
    processedAt: Date | null;
    updatedAt: Date;
    customer: { id: string; firstName: string | null; lastName: string | null; email: string | null } | null;
    lineItems: {
      id: string;
      title: string;
      variantTitle: string | null;
      sku: string | null;
      quantity: number;
      currentQuantity: number;
      originalUnitPrice: number;
      totalDiscount: number;
      discountedTotal: number;
      variantId: string | null;
    }[];
    shippingLines: { id: string; title: string; discountedPrice: number; currentDiscountedPrice: number }[];
    shippingAddress: Record<string, unknown> | null;
    billingAddress: Record<string, unknown> | null;
  };
};

export function adminOrder(detail: OrderDetailShape) {
  const o = detail.order;
  const name = o.customer ? [o.customer.firstName, o.customer.lastName].filter(Boolean).join(" ") || o.customer.email : o.email;
  return {
    ...orderCommon(
      o,
      o.customer?.id ?? null,
      name,
      o.lineItems.reduce((sum, l) => sum + l.quantity, 0),
    ),
    note: o.note,
    market: orderMarketInfo(o),
    processedAt: iso(o.processedAt),
    updatedAt: iso(o.updatedAt),
    subtotalPrice: o.subtotalPrice,
    totalShippingPrice: o.totalShippingPrice,
    totalTax: o.totalTax,
    totalDiscounts: o.totalDiscounts,
    lineItems: o.lineItems.map((l) => ({
      id: l.id,
      title: l.title,
      variantTitle: l.variantTitle,
      variantId: l.variantId,
      sku: l.sku,
      quantity: l.quantity,
      currentQuantity: l.currentQuantity,
      unitPrice: l.originalUnitPrice,
      totalDiscount: l.totalDiscount,
      discountedTotal: l.discountedTotal,
    })),
    shippingLines: o.shippingLines.map((s) => ({ id: s.id, title: s.title, price: s.discountedPrice, currentPrice: s.currentDiscountedPrice })),
    shippingAddress: o.shippingAddress ? adminAddress(o.shippingAddress) : null,
    billingAddress: o.billingAddress ? adminAddress(o.billingAddress) : null,
  };
}

// ───────────────────────── Admin: locations and inventory ─────────────────────────

type LocationRow = { id: string; name: string; isActive: boolean; isDefault: boolean; fulfillsOnlineOrders: boolean; address1: string | null; city: string | null; countryCode: string | null; zip: string | null };

export function adminLocation(row: LocationRow) {
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    isDefault: row.isDefault,
    fulfillsOnlineOrders: row.fulfillsOnlineOrders,
    address: { address1: row.address1, city: row.city, countryCode: row.countryCode, zip: row.zip },
  };
}

type InventoryRow = {
  variantId: string;
  inventoryItemId: string;
  productId: string;
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  available: number;
  committed: number;
  incoming: number;
  onHand: number;
};

export function adminInventoryLevel(row: InventoryRow, locationId: string) {
  return {
    inventoryItemId: row.inventoryItemId,
    locationId,
    variantId: row.variantId,
    productId: row.productId,
    productTitle: row.productTitle,
    variantTitle: row.variantTitle,
    sku: row.sku,
    available: row.available,
    committed: row.committed,
    incoming: row.incoming,
    onHand: row.onHand,
  };
}

// ───────────────────────── Storefront ─────────────────────────

/**
 * Which market answered, on the answers that are objects rather than bare lists. Prices below it
 * are market money in `currencyCode` — the number the hosted checkout will charge — and the
 * presentment pair is only what a browser storefront would *print* for the same buyer.
 */
export function storefrontMarketInfo(market: MarketPricing) {
  return {
    id: market.id,
    name: market.name,
    priceAdjustmentBps: market.priceAdjustmentBps,
    presentmentCurrencyCode: market.displayCurrency,
    presentmentExchangeRate: market.displayRate,
  };
}

export function storefrontProductCard(card: ProductCard, market: MarketPricing) {
  const priced = applyMarketToCard(card, market);
  return {
    id: priced.id,
    title: priced.title,
    handle: priced.handle,
    vendor: priced.vendor,
    productType: priced.productType,
    image: priced.image,
    price: priced.price,
    compareAtPrice: priced.compareAtPrice,
    priceVaries: priced.priceVaries,
    currencyCode: market.shopCurrency,
    available: priced.available,
    variantCount: priced.variantCount,
    firstVariantId: priced.firstVariantId,
  };
}

export function storefrontProduct(product: StorefrontProduct, market: MarketPricing) {
  const priced = applyMarketToProduct(product, market);
  return {
    id: priced.id,
    title: priced.title,
    handle: priced.handle,
    vendor: priced.vendor,
    productType: priced.productType,
    tags: priced.tags,
    descriptionHtml: priced.descriptionHtml,
    currencyCode: market.shopCurrency,
    market: storefrontMarketInfo(market),
    options: priced.options.map((o) => ({ name: o.name, values: o.values.map((v) => v.name) })),
    media: priced.media,
    variants: priced.variants.map((v) => ({
      id: v.id,
      title: v.title,
      sku: v.sku,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      options: v.options,
      available: v.available,
      quantityAvailable: v.quantityAvailable,
    })),
  };
}

type StorefrontCollectionRow = { id: string | null; title: string; handle: string; descriptionHtml?: string; imageUrl: string | null; productsCount?: number };

export function storefrontCollection(row: StorefrontCollectionRow) {
  return {
    id: row.id,
    title: row.title,
    handle: row.handle,
    descriptionHtml: row.descriptionHtml ?? "",
    imageUrl: row.imageUrl,
    ...(row.productsCount === undefined ? {} : { productsCount: row.productsCount }),
  };
}

/**
 * The cart as the storefront's own cart page sees it — no email, no address, nothing about the
 * buyer — plus the link that hands it to the hosted checkout.
 */
export function storefrontCart(cart: NonNullable<CartView>, checkoutUrl: string | null) {
  return {
    id: cart.id,
    currencyCode: cart.currencyCode,
    // getCart already priced every line in this market; nothing here adjusts anything twice
    market: storefrontMarketInfo(cart.market),
    note: cart.note,
    itemCount: cart.itemCount,
    subtotal: cart.subtotal,
    checkoutUrl,
    lines: cart.lines.map((l) => ({
      id: l.id,
      variantId: l.variantId,
      quantity: l.quantity,
      productTitle: l.productTitle,
      productHandle: l.productHandle,
      variantTitle: l.variantTitle,
      imageUrl: l.imageUrl,
      unitPrice: l.unitPrice,
      compareAtPrice: l.compareAtPrice,
      lineTotal: l.lineTotal,
      maxQuantity: l.maxQuantity,
      available: l.sellable,
      requiresShipping: l.requiresShipping,
    })),
  };
}
