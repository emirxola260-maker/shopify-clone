import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { UserError } from "@/lib/action";
import { indexStock, routeLines } from "@/lib/commerce/routing";
import { initialFulfillmentOrderStatus } from "@/lib/commerce/order-status";
import { formatMoney } from "@/lib/money";
import { normalizeEmail } from "@/lib/customers/schemas";
import { invalidate, tags } from "@/server/cache";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { lockStockRows, moveInventory } from "@/server/modules/inventory";
import { consumeCartReservations, consumeDraftOrderReservations } from "@/server/modules/inventory/reservations";
import {
  consumeCartGiftCardHolds,
  creditGiftCard,
  giftCardRejectionMessage,
  spendGiftCard,
  stampHoldDebit,
  GIFT_CARD_HOLD_RETURN_NOTE,
  GIFT_CARD_HOLD_RETURNED_NOTE,
  type ConsumedGiftCardHold,
  type GiftCardRejection,
} from "@/server/modules/gift-cards";
import { allocateOrderNumber, confirmationNumber, findOrCreateCustomer, logOrderEvent, recordCheckoutOptIn, snapshotAddress, type AddressInput } from "./core";
import { recomputeOrder } from "./operations";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { orderPayload } from "@/server/modules/webhooks/payloads";

type Tx = Prisma.TransactionClient;

/**
 * The single writer that turns a fully priced purchase into an order (docs/PLAN.md Appendix C,
 * "Write set"). Checkout, Stripe webhooks and draft-order completion all normalize their data
 * into PlaceOrderInput and call placeOrder inside their own transaction. Nothing here re-prices:
 * the figures passed in are authoritative, placeOrder only derives totals and checks they add up.
 */

export type PlaceOrderLine = {
  /** caller key, used to attach allocations and tax lines */
  key: string;
  variantId: string | null;
  productId: string | null;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  vendor: string | null;
  imageUrl: string | null;
  quantity: number;
  unitPrice: number;
  /** after PRODUCT-class discounts (Shopify semantics) */
  discountedTotal: number;
  taxable: boolean;
  requiresShipping: boolean;
  /** per unit */
  weightGrams: number;
  inventoryItemId: string | null;
  tracked: boolean;
  inventoryPolicy: "DENY" | "CONTINUE";
  /** a gift card purchase (issued once the order is paid) */
  isGiftCard?: boolean;
  customAttributes?: { key: string; value: string }[];
};

export type PlaceOrderDiscountApplication = {
  index: number;
  type: "AUTOMATIC" | "DISCOUNT_CODE" | "MANUAL";
  discountId: string | null;
  redeemCodeId?: string | null;
  title: string | null;
  code: string | null;
  description?: string | null;
  discountClass: "PRODUCT" | "ORDER" | "SHIPPING";
  allocationMethod: "ACROSS" | "EACH";
  targetSelection: "ALL" | "ENTITLED" | "EXPLICIT";
  targetType: "LINE_ITEM" | "SHIPPING_LINE";
  valueType: "PERCENTAGE" | "FIXED_AMOUNT";
  percentageBps: number | null;
  amount: number | null;
};

export type PlaceOrderAllocation = { applicationIndex: number; lineKey: string | null; amount: number };

/** lineKey null = shipping tax */
export type PlaceOrderTaxLine = { lineKey: string | null; title: string; ratePpm: number; price: number; taxRateId: string | null };

export type PlaceOrderShipping = {
  title: string;
  code: string | null;
  handle: string | null;
  deliveryMethodType: "SHIPPING" | "PICK_UP" | "LOCAL" | "NONE";
  pickupLocationId: string | null;
  originalPrice: number;
  /** after SHIPPING-class discounts */
  discountedPrice: number;
  custom?: boolean;
};

export type PlaceOrderPayment =
  | { kind: "manual"; providerId: string | null; gatewayName: string }
  | {
      kind: "stripe";
      transactionKind: "SALE" | "AUTHORIZATION";
      amount: number;
      paymentIntentId: string;
      chargeId: string | null;
      balanceTransactionId?: string | null;
      paymentDetails?: Prisma.InputJsonValue | null;
      accountNumber?: string | null;
      formattedGateway?: string;
      authorizationExpiresAt: Date | null;
      providerId: string | null;
      test: boolean;
    }
  | { kind: "paid"; gatewayName: string }
  | { kind: "none" };

export type PlaceOrderInput = {
  storeId: string;
  currencyCode: string;
  taxesIncluded: boolean;
  taxExempt: boolean;
  email: string | null;
  phone: string | null;
  customerId?: string | null;
  userId?: string | null;
  acceptsMarketing: boolean;
  customerLocale?: string | null;
  shippingAddress: AddressInput | null;
  billingAddress: AddressInput | null;
  lines: PlaceOrderLine[];
  applications: PlaceOrderDiscountApplication[];
  allocations: PlaceOrderAllocation[];
  shipping: PlaceOrderShipping | null;
  taxLines: PlaceOrderTaxLine[];
  payment: PlaceOrderPayment;
  /** gift cards paying part of the total; `payment` covers the rest */
  giftCards?: { giftCardId: string; amount: number }[];
  /** total the buyer saw/paid; a mismatch is a pricing bug */
  expectedTotal?: number;
  /**
   * The market the buyer bought in, and what the storefront printed for them. Every money column
   * below stays in `currencyCode`; the adjustment is already baked into the line prices and is kept
   * here so the order still explains its own prices after the market is edited or removed.
   */
  marketId?: string | null;
  marketPriceAdjustmentBps?: number;
  presentmentCurrencyCode?: string | null;
  presentmentExchangeRate?: string | null;
  note?: string | null;
  customAttributes?: { key: string; value: string }[];
  tags?: string[];
  sourceName: "web" | "draft_order" | "admin";
  cartId?: string | null;
  draftOrderId?: string | null;
  landingSite?: string | null;
  referringSite?: string | null;
  clientIp?: string | null;
  /** staff member who created it (draft orders) */
  createdByUserId?: string | null;
  /**
   * True once money has been taken (Stripe path): placing the order must never fail on stock or
   * discount limits then; shortfalls become fulfillment holds and critical timeline events.
   */
  paymentTaken: boolean;
  /** store setting: put manual-payment orders on hold until paid */
  holdUnpaid?: boolean;
  test?: boolean;
  notifyCustomer?: boolean;
};

export type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Derive order-level totals from the priced parts and list any inconsistency. */
export function orderTotals(input: Pick<PlaceOrderInput, "lines" | "applications" | "allocations" | "shipping" | "taxLines" | "taxesIncluded">) {
  const problems: string[] = [];
  const classOf = new Map(input.applications.map((a) => [a.index, a.discountClass]));
  const lineKeys = new Set(input.lines.map((l) => l.key));
  for (const a of input.allocations) {
    if (!classOf.has(a.applicationIndex)) problems.push(`allocation for unknown discount application ${a.applicationIndex}`);
    if (a.lineKey !== null && !lineKeys.has(a.lineKey)) problems.push(`allocation for unknown line ${a.lineKey}`);
    if (!Number.isInteger(a.amount) || a.amount < 0) problems.push(`invalid allocation amount ${a.amount}`);
    const cls = classOf.get(a.applicationIndex);
    // refunds give discounts back per target, so each class must sit on the right kind of line
    if (cls && cls !== "SHIPPING" && a.lineKey === null && a.amount > 0) problems.push(`${cls === "ORDER" ? "order" : "product"} discount allocated to shipping`);
    if (cls === "SHIPPING" && a.lineKey !== null && a.amount > 0) problems.push(`shipping discount allocated to line ${a.lineKey}`);
  }
  const repeated = new Set(input.lines.map((l) => l.key).filter((k, i, all) => all.indexOf(k) !== i));
  for (const key of repeated) problems.push(`line key ${key} is used more than once`);
  const allocated = (cls: "PRODUCT" | "ORDER" | "SHIPPING", lineKey?: string) =>
    sum(input.allocations.filter((a) => classOf.get(a.applicationIndex) === cls && (lineKey === undefined || a.lineKey === lineKey)).map((a) => a.amount));

  const totalLineItemsPrice = sum(input.lines.map((l) => l.unitPrice * l.quantity));
  const productDiscount = sum(input.lines.map((l) => l.unitPrice * l.quantity - l.discountedTotal));
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) problems.push(`line ${l.key} has an invalid quantity`);
    if (l.discountedTotal < 0 || l.discountedTotal > l.unitPrice * l.quantity) problems.push(`line ${l.key} has an invalid discounted total`);
    if (allocated("PRODUCT", l.key) !== l.unitPrice * l.quantity - l.discountedTotal) problems.push(`line ${l.key} product discounts do not match its allocations`);
    if (allocated("ORDER", l.key) > l.discountedTotal) problems.push(`line ${l.key} order discount exceeds its price`);
  }
  for (const t of input.taxLines) {
    if (!Number.isInteger(t.price) || t.price < 0) problems.push(`invalid tax amount ${t.price}`);
    // a tax line nothing on the order carries would be charged but could never be refunded
    if (t.lineKey !== null && !lineKeys.has(t.lineKey)) problems.push(`tax line for unknown line ${t.lineKey}`);
    if (t.lineKey === null && !input.shipping && t.price > 0) problems.push("shipping tax without a shipping line");
  }
  const orderDiscount = allocated("ORDER");
  const shippingDiscount = input.shipping ? input.shipping.originalPrice - input.shipping.discountedPrice : 0;
  if (input.shipping && allocated("SHIPPING") !== shippingDiscount) problems.push("shipping discount does not match its allocations");
  if (!input.shipping && allocated("SHIPPING") > 0) problems.push("shipping discount without a shipping line");
  const subtotalPrice = sum(input.lines.map((l) => l.discountedTotal)) - orderDiscount;
  const totalShippingPrice = input.shipping?.discountedPrice ?? 0;
  const totalTax = sum(input.taxLines.map((t) => t.price));
  const totalPrice = subtotalPrice + totalShippingPrice + (input.taxesIncluded ? 0 : totalTax);
  return {
    totalLineItemsPrice,
    productDiscount,
    orderDiscount,
    shippingDiscount,
    subtotalPrice,
    totalDiscounts: productDiscount + orderDiscount + shippingDiscount,
    totalShippingPrice,
    totalTax,
    totalPrice,
    totalWeightGrams: sum(input.lines.map((l) => l.weightGrams * l.quantity)),
    requiresShipping: input.lines.some((l) => l.requiresShipping),
    problems,
  };
}

export async function placeOrder(tx: Tx, input: PlaceOrderInput): Promise<PlacedOrder> {
  const { storeId } = input;
  if (!input.lines.length) throw new UserError("There are no items to order");
  const totals = orderTotals(input);
  const problems = [...totals.problems];
  if (input.expectedTotal !== undefined && input.expectedTotal !== totals.totalPrice) problems.push(`expected total ${input.expectedTotal} but the parts add up to ${totals.totalPrice}`);
  const giftCardPayments = (input.giftCards ?? []).filter((g) => g.amount > 0);
  const giftCardTotal = sum(giftCardPayments.map((g) => g.amount));
  const giftCardLinesTotal = sum(input.lines.filter((l) => l.isGiftCard).map((l) => l.discountedTotal));
  if (giftCardPayments.some((g) => !Number.isInteger(g.amount))) problems.push("invalid gift card amount");
  if (new Set(giftCardPayments.map((g) => g.giftCardId)).size !== giftCardPayments.length) problems.push("a gift card is used more than once");
  if (giftCardTotal > totals.totalPrice - giftCardLinesTotal) problems.push(`gift cards pay ${giftCardTotal} but can cover at most ${Math.max(0, totals.totalPrice - giftCardLinesTotal)}`);
  if (input.payment.kind === "stripe" && input.payment.amount + giftCardTotal !== totals.totalPrice) problems.push(`card payment of ${input.payment.amount} plus gift cards of ${giftCardTotal} differs from the order total ${totals.totalPrice}`);
  if (input.payment.kind === "none" && giftCardTotal !== totals.totalPrice && totals.totalPrice > 0) problems.push(`nothing pays the ${totals.totalPrice - giftCardTotal} left after gift cards`);
  // before money is taken an inconsistent price is a hard stop; afterwards we record it loudly
  if (problems.length && !input.paymentTaken) throw new Error(`Order pricing is inconsistent: ${problems.join("; ")}`);

  // discount limits are re-checked under a row lock on the manual path (Appendix C)
  const discountIds = [...new Set(input.applications.map((a) => a.discountId).filter((x): x is string => Boolean(x)))];
  const limitProblems: string[] = [];
  const liveDiscountIds = new Set<string>();
  if (discountIds.length) {
    await tx.$queryRaw`SELECT "id" FROM "Discount" WHERE "id" = ANY(${discountIds}::text[]) AND "storeId" = ${storeId} FOR UPDATE`;
    const discounts = await tx.discount.findMany({ where: { id: { in: discountIds }, storeId }, select: { id: true, title: true, usageLimit: true, usageCount: true, appliesOncePerCustomer: true } });
    for (const d of discounts) liveDiscountIds.add(d.id);
    // deleted after the cart was priced: linking it would violate the foreign key
    for (const id of discountIds) {
      if (liveDiscountIds.has(id)) continue;
      const app = input.applications.find((a) => a.discountId === id)!;
      limitProblems.push(`${app.code ?? app.title ?? "code"} is no longer available`);
    }
    for (const d of discounts) {
      if (d.usageLimit !== null && d.usageCount >= d.usageLimit) limitProblems.push(`${d.title} has reached its usage limit`);
      if (d.appliesOncePerCustomer && (input.email || input.customerId)) {
        // The same fold checkout priced with (checkout/context.ts), re-run here under the discount's
        // row lock: `=` on `lower("email")`, never `mode: "insensitive"`, which is ILIKE with the
        // buyer's own address as the pattern — `_` and `%` are ordinary characters in a local part,
        // so a stranger's redemption would refuse this order. A null parameter matches nothing,
        // which is what omitting that branch meant; the guard above skips the read when both are
        // absent. `@@index([discountId, email])` does not serve a `lower()` predicate, so this
        // scans one discount's usage rows — accepted rather than adding a second index.
        const used = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "DiscountUsage"
          WHERE "storeId" = ${storeId} AND "discountId" = ${d.id}
            AND ("customerId" = ${input.customerId ?? null}::text OR lower("email") = ${normalizeEmail(input.email)}::text)
          LIMIT 1`;
        if (used.length) limitProblems.push(`${d.title} can only be used once per customer`);
      }
    }
    if (limitProblems.length && !input.paymentTaken) throw new UserError(`Discount ${limitProblems[0]}`);
  }

  // Rows captured at checkout can be deleted before a card payment completes (a product removed
  // mid-payment). The order keeps its titles and prices; dangling references are dropped instead of
  // failing the write (the money may already be taken). Lookups are store-scoped, so a reference can
  // never point into another store either.
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => Boolean(x)))];
  const idSet = (rows: { id: string }[]) => new Set(rows.map((r) => r.id));
  const liveVariantIds = idSet(await tx.productVariant.findMany({ where: { storeId, id: { in: uniq(input.lines.map((l) => l.variantId)) } }, select: { id: true } }));
  const liveProductIds = idSet(await tx.product.findMany({ where: { storeId, id: { in: uniq(input.lines.map((l) => l.productId)) } }, select: { id: true } }));
  const liveItemIds = idSet(await tx.inventoryItem.findMany({ where: { storeId, id: { in: uniq(input.lines.map((l) => l.inventoryItemId)) } }, select: { id: true } }));
  const liveRedeemIds = idSet(await tx.discountRedeemCode.findMany({ where: { storeId, id: { in: uniq(input.applications.map((a) => a.redeemCodeId)) } }, select: { id: true } }));
  const requestedPickup = input.shipping?.pickupLocationId ?? null;
  const livePickupId = requestedPickup && (await tx.location.findFirst({ where: { id: requestedPickup, storeId }, select: { id: true } })) ? requestedPickup : null;
  // a market deleted between the price freeze and the payment must not fail the write: the order
  // keeps its adjustment and presentment columns, which is what those denormalized columns are for
  const requestedMarket = input.marketId ?? null;
  const liveMarketId = requestedMarket && (await tx.market.findFirst({ where: { id: requestedMarket, storeId }, select: { id: true } })) ? requestedMarket : null;

  const { number, name } = await allocateOrderNumber(tx, storeId);
  const nameParts = input.shippingAddress ?? input.billingAddress;
  const customer = await findOrCreateCustomer(tx, storeId, {
    email: input.email,
    firstName: nameParts?.firstName ?? null,
    lastName: nameParts?.lastName ?? null,
    phone: input.phone,
    userId: input.userId ?? null,
    customerId: input.customerId ?? null,
  });
  const shippingAddress = input.shippingAddress ? await snapshotAddress(tx, storeId, input.shippingAddress) : null;
  const billingAddress = input.billingAddress ? await snapshotAddress(tx, storeId, input.billingAddress) : shippingAddress;

  const gatewayNames = [
    ...(giftCardPayments.length ? ["gift_card"] : []),
    ...(input.payment.kind === "manual" || input.payment.kind === "paid" ? [input.payment.gatewayName] : input.payment.kind === "stripe" ? ["stripe"] : []),
  ];

  const order = await tx.order.create({
    data: {
      storeId,
      number,
      name,
      confirmationNumber: confirmationNumber(),
      customerId: customer?.id ?? null,
      email: input.email?.trim().toLowerCase() || null,
      phone: input.phone,
      customerLocale: input.customerLocale ?? null,
      customerAcceptsMarketing: input.acceptsMarketing,
      billingAddressId: billingAddress?.id ?? null,
      shippingAddressId: shippingAddress?.id ?? null,
      currencyCode: input.currencyCode,
      financialStatus: "PENDING",
      test: input.test ?? (input.payment.kind === "stripe" ? input.payment.test : false),
      taxesIncluded: input.taxesIncluded,
      taxExempt: input.taxExempt,
      requiresShipping: totals.requiresShipping,
      totalLineItemsPrice: totals.totalLineItemsPrice,
      subtotalPrice: totals.subtotalPrice,
      totalDiscounts: totals.totalDiscounts,
      cartDiscountAmount: totals.orderDiscount,
      totalShippingPrice: totals.totalShippingPrice,
      totalTax: totals.totalTax,
      totalPrice: totals.totalPrice,
      totalWeightGrams: totals.totalWeightGrams,
      currentSubtotalPrice: totals.subtotalPrice,
      currentTotalDiscounts: totals.totalDiscounts,
      currentShippingPrice: totals.totalShippingPrice,
      currentTotalTax: totals.totalTax,
      currentTotalPrice: totals.totalPrice,
      totalOutstanding: totals.totalPrice,
      note: input.note ?? null,
      customAttributes: input.customAttributes ?? [],
      tags: input.tags ?? [],
      sourceName: input.sourceName,
      landingSite: input.landingSite ?? null,
      referringSite: input.referringSite ?? null,
      clientIp: input.clientIp ?? null,
      paymentGatewayNames: gatewayNames,
      cartId: input.cartId ?? null,
      draftOrderId: input.draftOrderId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      marketId: liveMarketId,
      marketPriceAdjustmentBps: input.marketPriceAdjustmentBps ?? 0,
      presentmentCurrencyCode: input.presentmentCurrencyCode ?? null,
      presentmentExchangeRate: input.presentmentExchangeRate ?? null,
    },
  });
  const orderId = order.id;
  // allocations and tax lines point at the first line with a key; repeats get their own internal key
  const lines = input.lines.map((l, i) => (input.lines.findIndex((x) => x.key === l.key) === i ? l : { ...l, key: `${l.key}#${i}` }));

  // line items
  const classOf = new Map(input.applications.map((a) => [a.index, a.discountClass]));
  const lineIds = new Map<string, string>();
  for (const l of lines) {
    const productDiscount = sum(input.allocations.filter((a) => a.lineKey === l.key && classOf.get(a.applicationIndex) === "PRODUCT").map((a) => a.amount));
    const row = await tx.lineItem.create({
      data: {
        storeId,
        orderId,
        variantId: l.variantId && liveVariantIds.has(l.variantId) ? l.variantId : null,
        productId: l.productId && liveProductIds.has(l.productId) ? l.productId : null,
        title: l.title,
        variantTitle: l.variantTitle,
        name: l.variantTitle ? `${l.title} - ${l.variantTitle}` : l.title,
        sku: l.sku,
        vendor: l.vendor,
        imageUrl: l.imageUrl,
        quantity: l.quantity,
        currentQuantity: l.quantity,
        originalUnitPrice: l.unitPrice,
        originalTotal: l.unitPrice * l.quantity,
        totalDiscount: productDiscount,
        discountedTotal: l.discountedTotal,
        taxable: l.taxable,
        requiresShipping: l.requiresShipping,
        weightGrams: l.weightGrams,
        isGiftCard: l.isGiftCard ?? false,
        customAttributes: l.customAttributes ?? [],
      },
    });
    lineIds.set(l.key, row.id);
  }

  // shipping line
  const shippingLine = input.shipping
    ? await tx.shippingLine.create({
        data: {
          storeId,
          orderId,
          title: input.shipping.title,
          code: input.shipping.code,
          custom: input.shipping.custom ?? false,
          shippingRateHandle: input.shipping.handle,
          deliveryMethodType: input.shipping.deliveryMethodType,
          pickupLocationId: livePickupId,
          originalPrice: input.shipping.originalPrice,
          discountedPrice: input.shipping.discountedPrice,
          currentDiscountedPrice: input.shipping.discountedPrice,
        },
      })
    : null;

  // discounts
  for (const app of [...input.applications].sort((a, b) => a.index - b.index)) {
    const allocs = input.allocations.filter((a) => a.applicationIndex === app.index && a.amount > 0);
    const created = await tx.discountApplication.create({
      data: {
        storeId,
        orderId,
        index: app.index,
        type: app.type,
        discountId: app.discountId && liveDiscountIds.has(app.discountId) ? app.discountId : null,
        title: app.title,
        code: app.code,
        description: app.description ?? null,
        discountClass: app.discountClass,
        allocationMethod: app.allocationMethod,
        targetSelection: app.targetSelection,
        targetType: app.targetType,
        valueType: app.valueType,
        percentageBps: app.percentageBps,
        amount: app.amount,
        totalAllocated: sum(allocs.map((a) => a.amount)),
      },
    });
    for (const a of allocs) {
      await tx.discountAllocation.create({
        data: {
          storeId,
          orderId,
          discountApplicationId: created.id,
          lineItemId: a.lineKey !== null ? (lineIds.get(a.lineKey) ?? null) : null,
          shippingLineId: a.lineKey === null ? (shippingLine?.id ?? null) : null,
          allocatedAmount: a.amount,
        },
      });
    }
  }

  // taxes
  for (const t of input.taxLines) {
    if (t.price === 0 && t.ratePpm === 0) continue;
    await tx.taxLine.create({
      data: {
        storeId,
        orderId,
        lineItemId: t.lineKey !== null ? (lineIds.get(t.lineKey) ?? null) : null,
        shippingLineId: t.lineKey === null ? (shippingLine?.id ?? null) : null,
        title: t.title,
        ratePpm: t.ratePpm,
        price: t.price,
        taxRateId: t.taxRateId,
      },
    });
  }

  // Gift cards pay first. A card checkout already took its gift card money when it froze the price
  // (GiftCardHold, src/server/modules/gift-cards): that hold becomes this order's payment and nothing
  // is charged a second time — the card settled at Stripe long before this transaction ran, so a
  // gift card debited here could already have been emptied by a second checkout in between.
  // Every other path takes no hold — manual, free, draft order, admin, and a card checkout whose
  // hold the expiry sweep gave back — and still spends the card here, each under a row lock: before
  // money is taken a card that can no longer cover its share stops the order, afterwards the
  // shortfall stays owed and is flagged.
  const giftCardMessages: string[] = [];
  const giftCardCritical: string[] = [];
  const held = input.cartId ? await consumeCartGiftCardHolds(tx, storeId, input.cartId) : new Map<string, ConsumedGiftCardHold>();
  for (const g of giftCardPayments) {
    const hold = held.get(g.giftCardId);
    held.delete(g.giftCardId);
    // the hold's own DEBIT is this order's gift card payment, so it is the row that carries the
    // order — stamped here rather than where the hold was claimed, because only here is it settled
    // that this card pays for this order at all
    if (hold) await stampHoldDebit(tx, storeId, g.giftCardId, hold.amount, { orderId, note: `Used on order ${name}` });
    // A hold is taken from the same frozen snapshot this order is written from, so it covers exactly
    // what is asked here. The two arms below exist so that a hold which somehow does not — a re-freeze
    // at another price against a reused intent — can only cost the buyer nothing: a hold larger than
    // the payment gives the difference straight back, a smaller one takes the rest off the card now.
    const surplus = hold ? Math.max(0, hold.amount - g.amount) : 0;
    if (surplus > 0) await creditGiftCard(tx, storeId, g.giftCardId, surplus, { orderId, note: GIFT_CARD_HOLD_RETURN_NOTE });
    const fromHold = hold ? hold.amount - surplus : 0;
    const rest = g.amount - fromHold;
    const spent =
      rest > 0
        ? await spendGiftCard(tx, storeId, g.giftCardId, rest, { orderId, orderName: name, currencyCode: input.currencyCode, now: new Date() })
        : { used: 0, lastCharacters: hold?.lastCharacters ?? null, problem: null as GiftCardRejection | null };
    const used = fromHold + spent.used;
    const lastCharacters = spent.lastCharacters || (hold?.lastCharacters ?? null);
    const label = lastCharacters ? `gift card ending in ${lastCharacters}` : "a gift card";
    if (used < g.amount) {
      const why = spent.problem ? giftCardRejectionMessage(spent.problem).replace(/^This gift card /, "it ") : "its balance is too low";
      if (!input.paymentTaken) throw new UserError(spent.problem === "EMPTY" ? `The balance of your ${label} changed. Review your order and try again.` : `Your ${label} can't be used: ${why}.`);
      giftCardCritical.push(`The ${label} covered ${formatMoney(used, input.currencyCode)} of the ${formatMoney(g.amount, input.currencyCode)} it was meant to pay (${why}); the rest is still owed`);
    }
    if (used <= 0) continue;
    await tx.orderTransaction.create({
      data: { storeId, orderId, kind: "SALE", status: "SUCCESS", amount: used, currencyCode: input.currencyCode, gateway: "gift_card", formattedGateway: "Gift card", accountNumber: lastCharacters ? `•••• ${lastCharacters}` : null, giftCardId: g.giftCardId },
    });
    giftCardMessages.push(`A ${formatMoney(used, input.currencyCode)} payment was made using the ${label}`);
  }
  // held for a card this order does not pay with after all: that money goes back on the card now,
  // because nothing else will ever release a hold whose cart has just become an order. Its DEBIT is
  // marked returned, never "used on order": the order has no gift card transaction for this card.
  for (const leftover of held.values()) {
    await stampHoldDebit(tx, storeId, leftover.giftCardId, leftover.amount, { orderId: null, note: GIFT_CARD_HOLD_RETURNED_NOTE });
    await creditGiftCard(tx, storeId, leftover.giftCardId, leftover.amount, { orderId, note: GIFT_CARD_HOLD_RETURN_NOTE });
  }
  // what the card or manual payment covers
  const due = Math.max(0, totals.totalPrice - giftCardTotal);

  // payment
  const p = input.payment;
  if (p.kind === "manual" && due > 0) {
    await tx.orderTransaction.create({
      data: { storeId, orderId, kind: "SALE", status: "PENDING", amount: due, currencyCode: input.currencyCode, gateway: "manual", formattedGateway: p.gatewayName, manualPaymentGateway: true, paymentProviderId: p.providerId },
    });
  } else if (p.kind === "paid" && due > 0) {
    await tx.orderTransaction.create({
      data: { storeId, orderId, kind: "SALE", status: "SUCCESS", amount: due, currencyCode: input.currencyCode, gateway: "manual", formattedGateway: p.gatewayName, manualPaymentGateway: true, createdByUserId: input.createdByUserId ?? null },
    });
  } else if (p.kind === "stripe") {
    await tx.orderTransaction.create({
      data: {
        storeId,
        orderId,
        kind: p.transactionKind,
        status: "SUCCESS",
        amount: p.amount,
        currencyCode: input.currencyCode,
        gateway: "stripe",
        formattedGateway: p.formattedGateway ?? "Credit card",
        paymentProviderId: p.providerId,
        stripePaymentIntentId: p.paymentIntentId,
        stripeChargeId: p.chargeId,
        stripeBalanceTransactionId: p.balanceTransactionId ?? null,
        paymentDetails: p.paymentDetails ?? undefined,
        accountNumber: p.accountNumber ?? null,
        authorizationExpiresAt: p.authorizationExpiresAt,
        test: p.test,
      },
    });
  }

  // fulfillment orders + inventory commitment (Appendix D)
  // lock this order's stock rows in a stable order: concurrent orders for the last unit serialize here,
  // and nothing below can deadlock by moving the same rows in a different order
  // (the same helper every other multi-row stock mover takes, see src/server/modules/inventory).
  // The lock takes every location's row for each item, which is what lets routing split one line over
  // two locations below: both rows a split line touches are already held before the first movement.
  const lockItemIds = await lockStockRows(
    tx,
    storeId,
    input.lines.filter((l) => l.tracked && l.inventoryItemId && liveItemIds.has(l.inventoryItemId)).map((l) => l.inventoryItemId),
  );
  // Both claim paths hand back the same map and are read the same way below, so a purchase that
  // somehow carried both (a cart made from a draft) commits each hold once rather than stranding one.
  const consumed = input.cartId ? await consumeCartReservations(tx, storeId, input.cartId, orderId) : new Map<string, number>();
  if (input.draftOrderId) {
    for (const [key, quantity] of await consumeDraftOrderReservations(tx, storeId, input.draftOrderId, orderId)) {
      consumed.set(key, (consumed.get(key) ?? 0) + quantity);
    }
  }
  const locations = await tx.location.findMany({ where: { storeId }, select: { id: true, isActive: true, fulfillsOnlineOrders: true, fulfillmentPriority: true, isDefault: true } });
  if (!locations.length) throw new Error("Store has no locations");
  const itemIds = lockItemIds;
  const levels = itemIds.length ? await tx.inventoryLevel.findMany({ where: { storeId, inventoryItemId: { in: itemIds } }, select: { inventoryItemId: true, locationId: true, available: true } }) : [];
  // the hold this order's own cart or draft just consumed counts as stock for routing it
  const reservedRows = [...consumed].map(([k, qty]) => {
    const [inventoryItemId, locationId] = k.split(":");
    return { inventoryItemId, locationId, available: qty };
  });
  const stock = indexStock([...levels, ...reservedRows]);
  const pickupLocationId = input.shipping?.deliveryMethodType === "PICK_UP" ? livePickupId : null;
  const groups = routeLines({
    lines: lines.map((l) => ({ ...l, inventoryItemId: l.tracked && l.inventoryItemId && liveItemIds.has(l.inventoryItemId) ? l.inventoryItemId : null })),
    locations,
    stock,
    pickupLocationId,
  });

  const groupId = randomUUID();
  const critical: string[] = [...problems, ...limitProblems.map((m) => `Discount ${m} (order kept because the payment was already taken)`), ...giftCardCritical];
  for (const g of groups) {
    const shortLines = g.lines.filter((l) => l.insufficientStock && l.inventoryPolicy === "DENY");
    if (shortLines.length && !input.paymentTaken) throw new UserError(`${shortLines[0].title}${shortLines[0].variantTitle ? ` (${shortLines[0].variantTitle})` : ""} is no longer available in the quantity you selected`);
    const holds: { reason: "AWAITING_PAYMENT" | "INVENTORY_OUT_OF_STOCK"; reasonNotes: string | null }[] = [];
    if (shortLines.length) {
      holds.push({ reason: "INVENTORY_OUT_OF_STOCK", reasonNotes: shortLines.map((l) => l.title).join(", ") });
      critical.push(`Not enough stock for ${shortLines.map((l) => l.title).join(", ")}; the fulfillment was put on hold`);
    }
    if (input.holdUnpaid && input.payment.kind === "manual" && due > 0) holds.push({ reason: "AWAITING_PAYMENT", reasonNotes: null });
    const fo = await tx.fulfillmentOrder.create({
      data: {
        storeId,
        orderId,
        status: initialFulfillmentOrderStatus({ onHold: holds.length > 0 }),
        assignedLocationId: g.locationId,
        destinationId: g.deliveryType === "SHIPPING" ? (shippingAddress?.id ?? null) : null,
        deliveryMethodType: g.deliveryType,
        deliveryMethodName: g.deliveryType === "NONE" ? null : (input.shipping?.title ?? null),
      },
    });
    for (const h of holds) await tx.fulfillmentHold.create({ data: { storeId, fulfillmentOrderId: fo.id, reason: h.reason, reasonNotes: h.reasonNotes } });
    // A line routing split over locations arrives once per group, carrying the units taken there, so it
    // gets one FulfillmentOrderLineItem per shipment for its own share and commits its stock where those
    // units are. FulfillmentOrderLineItem is unique per (fulfillment order, line item), never per order,
    // so two shipments of one line item are legal rows; everything that reads them already sums.
    for (const l of g.lines) {
      const lineItemId = lineIds.get(l.key)!;
      await tx.fulfillmentOrderLineItem.create({ data: { storeId, fulfillmentOrderId: fo.id, lineItemId, inventoryItemId: l.inventoryItemId, totalQuantity: l.quantity, remainingQuantity: l.quantity } });
      if (!l.tracked || !l.inventoryItemId) continue;
      const key = `${l.inventoryItemId}:${g.locationId}`;
      const fromReservation = Math.min(l.quantity, consumed.get(key) ?? 0);
      if (fromReservation) consumed.set(key, (consumed.get(key) ?? 0) - fromReservation);
      const rest = l.quantity - fromReservation;
      if (rest > 0) {
        await moveInventory(tx, { storeId, inventoryItemId: l.inventoryItemId, locationId: g.locationId, changes: { available: -rest, committed: rest }, reason: "ORDER_PLACED", referenceDocumentUri: `order:${orderId}`, groupId });
      }
    }
  }
  // reservations held at a location the order does not ship from go back to available there
  for (const [key, left] of consumed) {
    if (left <= 0) continue;
    const [inventoryItemId, locationId] = key.split(":");
    await moveInventory(tx, { storeId, inventoryItemId, locationId, changes: { committed: -left, available: left }, reason: "RESERVATION_DELETED", referenceDocumentUri: `order:${orderId}`, groupId });
  }

  // discount usage
  for (const discountId of discountIds.filter((id) => liveDiscountIds.has(id))) {
    const app = input.applications.find((a) => a.discountId === discountId)!;
    const redeemCodeId = app.redeemCodeId && liveRedeemIds.has(app.redeemCodeId) ? app.redeemCodeId : null;
    await tx.discountUsage.create({ data: { storeId, discountId, redeemCodeId, orderId, customerId: customer?.id ?? null, email: order.email } });
    await tx.discount.update({ where: { id: discountId }, data: { usageCount: { increment: 1 }, totalSales: { increment: totals.totalPrice } } });
    if (redeemCodeId) await tx.discountRedeemCode.update({ where: { id: redeemCodeId }, data: { usageCount: { increment: 1 } } });
  }

  // customer stats
  if (customer) {
    await tx.customer.update({ where: { id: customer.id }, data: { numberOfOrders: { increment: 1 }, amountSpent: { increment: totals.totalPrice }, lastOrderId: orderId, lastOrderAt: new Date() } });
    // the opt-in comes after the counters on purpose: the customers/update it queues is built here,
    // inside this transaction, so any earlier it would announce the customer as they were before
    // this order (see recordCheckoutOptIn)
    await recordCheckoutOptIn(tx, storeId, customer, input.acceptsMarketing);
  }

  // source documents
  if (input.cartId) {
    await tx.cart.update({ where: { id: input.cartId }, data: { status: "COMPLETED", completedAt: new Date(), recoveryEmailState: "SUPPRESSED" } });
  }
  if (input.draftOrderId) {
    await tx.draftOrder.update({ where: { id: input.draftOrderId }, data: { status: "COMPLETED", completedAt: new Date() } });
  }

  // timeline
  const placedMessage =
    input.sourceName === "draft_order" ? `Order was created from a draft order` : input.sourceName === "admin" ? `Order was created by staff` : `${input.email ?? "A customer"} placed this order`;
  await logOrderEvent(tx, storeId, orderId, "placed", placedMessage, { userId: input.createdByUserId ?? null });
  for (const message of giftCardMessages) await logOrderEvent(tx, storeId, orderId, "paid", message);
  if (p.kind === "manual" && due > 0) await logOrderEvent(tx, storeId, orderId, "sale_pending", `A ${formatMoney(due, input.currencyCode)} payment is pending on ${p.gatewayName}`);
  if (p.kind === "paid" && due > 0) await logOrderEvent(tx, storeId, orderId, "paid", `A ${formatMoney(due, input.currencyCode)} payment was recorded (${p.gatewayName})`, { userId: input.createdByUserId ?? null });
  if (p.kind === "stripe") await logOrderEvent(tx, storeId, orderId, p.transactionKind === "AUTHORIZATION" ? "authorization" : "paid", `${p.transactionKind === "AUTHORIZATION" ? "Authorized" : "Received"} ${formatMoney(p.amount, input.currencyCode)} by card`);
  for (const message of critical) await logOrderEvent(tx, storeId, orderId, "attention", message, { critical: true });

  // a brand-new order is created, not updated, so the recompute stays quiet and the two topics that
  // describe it are emitted here
  const recomputed = await recomputeOrder(tx, orderId, { suppressWebhooks: true });

  // webhooks (afterOrderPlaced() already kicks the queue once the transaction commits)
  const payload = () => orderPayload(tx, storeId, orderId);
  await emitWebhook(tx, storeId, "ORDERS_CREATE", payload);
  if (recomputed.financialStatus === "PAID") await emitWebhook(tx, storeId, "ORDERS_PAID", payload);

  // notifications
  if (order.email && input.notifyCustomer !== false) await enqueue(tx, "SEND_EMAIL", { kind: "ORDER_CONFIRMATION", orderId }, { storeId, uniqueKey: `order-confirmation:${orderId}` });
  await enqueue(tx, "SEND_EMAIL", { kind: "STAFF_NEW_ORDER", orderId }, { storeId, uniqueKey: `staff-new-order:${orderId}` });

  return { orderId, name, statusPageToken: order.statusPageToken, totalPrice: totals.totalPrice };
}

/** Call after the placing transaction commits: storefront stock changed and emails are queued. */
export function afterOrderPlaced(storeId: string) {
  invalidate(tags.products(storeId));
  kickJobs();
}
