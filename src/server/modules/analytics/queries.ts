import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { SQL_BUCKET_FORMAT, type DateRange } from "@/lib/analytics/dates";
import { EMPTY_ORDER_SUMS, EMPTY_REFUND_SUMS, type FunnelCounts, type OrderSums, type RefundSums } from "@/lib/analytics/metrics";

/**
 * The SQL behind every analytics number. Each query sums exactly the raw inputs described in
 * src/lib/analytics/metrics.ts — nothing is derived here, so the dashboard, the reports and the
 * tests all agree. Every query is scoped by storeId and to the range's half-open [start, end),
 * and test orders are always excluded.
 *
 * Buckets are produced with to_char() over the instant converted to the store's time zone, using
 * the same pattern as bucketKeyOf(), so a SQL bucket key and a JS one are the same string.
 */

type Row = Record<string, unknown>;
const int = (v: unknown) => (typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Number(v ?? 0)) || 0;
const text = (v: unknown) => (typeof v === "string" ? v : null);

/** timezone(zone, instant) grouped by the range's granularity: "2026-09-14", "2026-09" or "2026-09-14T13". */
function bucketSql(range: DateRange, column: Prisma.Sql) {
  return Prisma.sql`to_char(timezone(${range.timeZone}, ${column}), ${SQL_BUCKET_FORMAT[range.granularity]})`;
}

const orderScope = (storeId: string, range: DateRange) =>
  Prisma.sql`o."storeId" = ${storeId} AND o.test = false AND o."processedAt" >= ${range.start} AND o."processedAt" < ${range.end}`;

/** Refunds are counted on their own processedAt (createdAt while unset), whatever the order's date. */
const refundAt = Prisma.sql`coalesce(r."processedAt", r."createdAt")`;
const refundScope = (storeId: string, range: DateRange) =>
  Prisma.sql`r."storeId" = ${storeId} AND o.test = false AND ${refundAt} >= ${range.start} AND ${refundAt} < ${range.end}`;

// ───────────────────────── sales ─────────────────────────

export type BucketOrderSums = { bucket: string } & OrderSums;
export type BucketRefundSums = { bucket: string } & RefundSums;

/**
 * Orders, gross sales, discounts, shipping and taxes per bucket. One query per source table (a
 * single join would multiply rows), merged by bucket.
 */
export async function orderSumsByBucket(storeId: string, range: DateRange): Promise<BucketOrderSums[]> {
  const bucketOf = (col: string) => bucketSql(range, Prisma.raw(`o."${col}"`));
  const [orders, lines, orderDiscounts, shipping, taxes] = await Promise.all([
    db.$queryRaw<Row[]>`SELECT ${bucketOf("processedAt")} AS bucket, count(*)::int AS orders FROM "Order" o WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`
      SELECT ${bucketOf("processedAt")} AS bucket, sum(li."originalTotal")::int AS gross, sum(li."totalDiscount")::int AS discounts
      FROM "LineItem" li JOIN "Order" o ON o.id = li."orderId"
      WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`
      SELECT ${bucketOf("processedAt")} AS bucket, sum(da."allocatedAmount")::int AS discounts
      FROM "DiscountAllocation" da
      JOIN "DiscountApplication" app ON app.id = da."discountApplicationId" AND app."discountClass" = 'ORDER'
      JOIN "Order" o ON o.id = da."orderId"
      WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`
      SELECT ${bucketOf("processedAt")} AS bucket, sum(sl."discountedPrice")::int AS shipping
      FROM "ShippingLine" sl JOIN "Order" o ON o.id = sl."orderId"
      WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`
      SELECT ${bucketOf("processedAt")} AS bucket, sum(tl.price)::int AS taxes, coalesce(sum(tl.price) FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "TaxLine" tl JOIN "Order" o ON o.id = tl."orderId"
      WHERE ${orderScope(storeId, range)} GROUP BY 1`,
  ]);

  const byBucket = new Map<string, BucketOrderSums>();
  const at = (row: Row) => {
    const bucket = text(row.bucket) ?? "";
    let entry = byBucket.get(bucket);
    if (!entry) byBucket.set(bucket, (entry = { bucket, ...EMPTY_ORDER_SUMS }));
    return entry;
  };
  for (const r of orders) at(r).orders = int(r.orders);
  for (const r of lines) {
    const e = at(r);
    e.grossSales = int(r.gross);
    e.discounts += int(r.discounts);
  }
  for (const r of orderDiscounts) at(r).discounts += int(r.discounts);
  for (const r of shipping) at(r).shipping = int(r.shipping);
  for (const r of taxes) {
    const e = at(r);
    e.taxes = int(r.taxes);
    e.taxesOnTop = int(r.taxes_on_top);
  }
  return [...byBucket.values()];
}

/** Returns, refunded shipping and refunded taxes per bucket (by refund date). */
export async function refundSumsByBucket(storeId: string, range: DateRange): Promise<BucketRefundSums[]> {
  const bucket = bucketSql(range, refundAt);
  const [items, shipping] = await Promise.all([
    db.$queryRaw<Row[]>`
      SELECT ${bucket} AS bucket, sum(rli.subtotal)::int AS returns, sum(rli."totalTax")::int AS taxes,
             coalesce(sum(rli."totalTax") FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "RefundLineItem" rli JOIN "Refund" r ON r.id = rli."refundId" JOIN "Order" o ON o.id = r."orderId"
      WHERE ${refundScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`
      SELECT ${bucket} AS bucket, sum(rsl."subtotalAmount")::int AS shipping, sum(rsl."taxAmount")::int AS taxes,
             coalesce(sum(rsl."taxAmount") FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "RefundShippingLine" rsl JOIN "Refund" r ON r.id = rsl."refundId" JOIN "Order" o ON o.id = r."orderId"
      WHERE ${refundScope(storeId, range)} GROUP BY 1`,
  ]);
  const byBucket = new Map<string, BucketRefundSums>();
  const at = (row: Row) => {
    const key = text(row.bucket) ?? "";
    let entry = byBucket.get(key);
    if (!entry) byBucket.set(key, (entry = { bucket: key, ...EMPTY_REFUND_SUMS }));
    return entry;
  };
  for (const r of items) {
    const e = at(r);
    e.returns = int(r.returns);
    e.taxesRefunded += int(r.taxes);
    e.taxesOnTopRefunded += int(r.taxes_on_top);
  }
  for (const r of shipping) {
    const e = at(r);
    e.shippingRefunded = int(r.shipping);
    e.taxesRefunded += int(r.taxes);
    e.taxesOnTopRefunded += int(r.taxes_on_top);
  }
  return [...byBucket.values()];
}

export function totalOrderSums(rows: BucketOrderSums[]): OrderSums {
  return rows.reduce<OrderSums>(
    (acc, r) => ({
      orders: acc.orders + r.orders,
      grossSales: acc.grossSales + r.grossSales,
      discounts: acc.discounts + r.discounts,
      shipping: acc.shipping + r.shipping,
      taxes: acc.taxes + r.taxes,
      taxesOnTop: acc.taxesOnTop + r.taxesOnTop,
    }),
    { ...EMPTY_ORDER_SUMS },
  );
}

export function totalRefundSums(rows: BucketRefundSums[]): RefundSums {
  return rows.reduce<RefundSums>(
    (acc, r) => ({
      returns: acc.returns + r.returns,
      shippingRefunded: acc.shippingRefunded + r.shippingRefunded,
      taxesRefunded: acc.taxesRefunded + r.taxesRefunded,
      taxesOnTopRefunded: acc.taxesOnTopRefunded + r.taxesOnTopRefunded,
    }),
    { ...EMPTY_REFUND_SUMS },
  );
}

// ───────────────────────── customers ─────────────────────────

/** Customers who ordered in the range, and how many of them had ordered before it. */
export async function customerCounts(storeId: string, range: DateRange): Promise<{ customers: number; returning: number }> {
  const rows = await db.$queryRaw<Row[]>`
    WITH buyers AS (
      SELECT DISTINCT o."customerId" AS id FROM "Order" o WHERE ${orderScope(storeId, range)} AND o."customerId" IS NOT NULL
    )
    SELECT count(*)::int AS customers,
           count(*) FILTER (
             WHERE EXISTS (
               SELECT 1 FROM "Order" p
               WHERE p."storeId" = ${storeId} AND p.test = false AND p."customerId" = buyers.id AND p."processedAt" < ${range.start}
             )
           )::int AS returning
    FROM buyers`;
  return { customers: int(rows[0]?.customers), returning: int(rows[0]?.returning) };
}

/** New and returning customers per bucket: "new" is a customer whose first order is in that bucket. */
export async function customersByBucket(storeId: string, range: DateRange): Promise<{ bucket: string; newCustomers: number; returning: number }[]> {
  const rows = await db.$queryRaw<Row[]>`
    WITH first_order AS (
      SELECT o."customerId" AS id, min(o."processedAt") AS first_at
      FROM "Order" o WHERE o."storeId" = ${storeId} AND o.test = false AND o."customerId" IS NOT NULL GROUP BY 1
    ), buyers AS (
      SELECT DISTINCT ${bucketSql(range, Prisma.raw('o."processedAt"'))} AS bucket, o."customerId" AS id
      FROM "Order" o WHERE ${orderScope(storeId, range)} AND o."customerId" IS NOT NULL
    )
    SELECT b.bucket,
           count(*) FILTER (WHERE f.first_at >= ${range.start})::int AS new_customers,
           count(*) FILTER (WHERE f.first_at < ${range.start})::int AS returning
    FROM buyers b JOIN first_order f ON f.id = b.id GROUP BY 1`;
  return rows.map((r) => ({ bucket: text(r.bucket) ?? "", newCustomers: int(r.new_customers), returning: int(r.returning) }));
}

// ───────────────────────── online store sessions ─────────────────────────

/**
 * One row per session that had an event in the range: the bucket of its first event, what it did,
 * and the attributes of that first event (where it came from, what it landed on, its device).
 */
const sessionCte = (storeId: string, range: DateRange) => Prisma.sql`
  WITH events AS (
    SELECT e.* FROM "StorefrontEvent" e
    WHERE e."storeId" = ${storeId} AND e."sessionId" IS NOT NULL AND e."occurredAt" >= ${range.start} AND e."occurredAt" < ${range.end}
  ), sessions AS (
    SELECT "sessionId",
           min("occurredAt") AS first_at,
           bool_or(type = 'ADD_TO_CART') AS added,
           bool_or(type IN ('CHECKOUT_STARTED', 'CHECKOUT_CONTACT_INFO_SUBMITTED', 'CHECKOUT_SHIPPING_INFO_SUBMITTED', 'PAYMENT_INFO_SUBMITTED')) AS reached,
           bool_or(type = 'CHECKOUT_COMPLETED') AS completed,
           array_remove(array_agg(DISTINCT "cartId"), NULL) AS carts
    FROM events GROUP BY "sessionId"
  ), first_event AS (
    SELECT DISTINCT ON ("sessionId") "sessionId", "deviceType", referrer, path, "utmSource"
    FROM events ORDER BY "sessionId", "occurredAt", id
  ), rows AS (
    SELECT s."sessionId", s.first_at, s.added, s.reached,
           (s.completed OR EXISTS (
              SELECT 1 FROM "Order" o WHERE o."storeId" = ${storeId} AND o.test = false AND o."cartId" = ANY(s.carts)
           )) AS converted,
           f."deviceType", f.referrer, f.path, f."utmSource"
    FROM sessions s JOIN first_event f ON f."sessionId" = s."sessionId"
  )`;

export async function sessionCounts(storeId: string, range: DateRange): Promise<FunnelCounts> {
  const rows = await db.$queryRaw<Row[]>`
    ${sessionCte(storeId, range)}
    SELECT count(*)::int AS sessions, count(*) FILTER (WHERE added)::int AS added,
           count(*) FILTER (WHERE reached)::int AS reached, count(*) FILTER (WHERE converted)::int AS converted
    FROM rows`;
  const r = rows[0] ?? {};
  return { sessions: int(r.sessions), addedToCart: int(r.added), reachedCheckout: int(r.reached), converted: int(r.converted) };
}

export async function sessionsByBucket(storeId: string, range: DateRange): Promise<{ bucket: string; sessions: number; converted: number }[]> {
  const rows = await db.$queryRaw<Row[]>`
    ${sessionCte(storeId, range)}
    SELECT ${bucketSql(range, Prisma.raw("first_at"))} AS bucket, count(*)::int AS sessions, count(*) FILTER (WHERE converted)::int AS converted
    FROM rows GROUP BY 1`;
  return rows.map((r) => ({ bucket: text(r.bucket) ?? "", sessions: int(r.sessions), converted: int(r.converted) }));
}

export type SessionDimension = "deviceType" | "referrer" | "path" | "utmSource";

/** Sessions and conversions grouped by one attribute of their first event. */
export async function sessionsByDimension(storeId: string, range: DateRange, dimension: SessionDimension): Promise<{ value: string | null; sessions: number; converted: number }[]> {
  const column = Prisma.raw(`"${dimension}"`);
  const rows = await db.$queryRaw<Row[]>`
    ${sessionCte(storeId, range)}
    SELECT ${column} AS value, count(*)::int AS sessions, count(*) FILTER (WHERE converted)::int AS converted
    FROM rows GROUP BY 1 ORDER BY 2 DESC NULLS LAST LIMIT 100`;
  return rows.map((r) => ({ value: text(r.value), sessions: int(r.sessions), converted: int(r.converted) }));
}

// ───────────────────────── products and channels ─────────────────────────

export type ProductSalesRow = { productId: string | null; title: string; quantity: number; refundedQuantity: number; grossSales: number; discounts: number; returns: number };

/** Sales per product in the range, with the units and value refunded (by refund date). */
export async function productSales(storeId: string, range: DateRange, limit = 50): Promise<ProductSalesRow[]> {
  const rows = await db.$queryRaw<Row[]>`
    WITH sold AS (
      SELECT li."productId" AS product_id, min(li.title) AS title, sum(li.quantity)::int AS quantity,
             sum(li."originalTotal")::int AS gross, sum(li."totalDiscount")::int AS product_discounts,
             coalesce(sum((SELECT sum(da."allocatedAmount") FROM "DiscountAllocation" da
                           JOIN "DiscountApplication" app ON app.id = da."discountApplicationId" AND app."discountClass" = 'ORDER'
                           WHERE da."lineItemId" = li.id)), 0)::int AS order_discounts
      FROM "LineItem" li JOIN "Order" o ON o.id = li."orderId"
      WHERE ${orderScope(storeId, range)}
      GROUP BY li."productId"
    ), refunded AS (
      SELECT li."productId" AS product_id, sum(rli.quantity)::int AS quantity, sum(rli.subtotal)::int AS returns
      FROM "RefundLineItem" rli
      JOIN "LineItem" li ON li.id = rli."lineItemId"
      JOIN "Refund" r ON r.id = rli."refundId"
      JOIN "Order" o ON o.id = r."orderId"
      WHERE ${refundScope(storeId, range)}
      GROUP BY li."productId"
    )
    SELECT coalesce(s.product_id, f.product_id) AS product_id,
           coalesce(s.title, (SELECT p.title FROM "Product" p WHERE p.id = f.product_id), 'Deleted product') AS title,
           coalesce(s.quantity, 0) AS quantity, coalesce(f.quantity, 0) AS refunded_quantity,
           coalesce(s.gross, 0) AS gross, coalesce(s.product_discounts, 0) + coalesce(s.order_discounts, 0) AS discounts,
           coalesce(f.returns, 0) AS returns
    FROM sold s FULL OUTER JOIN refunded f ON f.product_id = s.product_id
    ORDER BY (coalesce(s.gross, 0) - coalesce(s.product_discounts, 0) - coalesce(s.order_discounts, 0) - coalesce(f.returns, 0)) DESC
    LIMIT ${limit}`;
  return rows.map((r) => ({
    productId: text(r.product_id),
    title: text(r.title) ?? "Deleted product",
    quantity: int(r.quantity),
    refundedQuantity: int(r.refunded_quantity),
    grossSales: int(r.gross),
    discounts: int(r.discounts),
    returns: int(r.returns),
  }));
}

export type ChannelSalesRow = { channel: string } & OrderSums & { returns: number; shippingRefunded: number; taxesRefunded: number; taxesOnTopRefunded: number };

/** The same sales sums, split by where the order came from (Order.sourceName). */
export async function salesByChannel(storeId: string, range: DateRange): Promise<ChannelSalesRow[]> {
  const [orders, lines, orderDiscounts, shipping, taxes, refundItems, refundShipping] = await Promise.all([
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, count(*)::int AS orders FROM "Order" o WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(li."originalTotal")::int AS gross, sum(li."totalDiscount")::int AS discounts
      FROM "LineItem" li JOIN "Order" o ON o.id = li."orderId" WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(da."allocatedAmount")::int AS discounts
      FROM "DiscountAllocation" da JOIN "DiscountApplication" app ON app.id = da."discountApplicationId" AND app."discountClass" = 'ORDER'
      JOIN "Order" o ON o.id = da."orderId" WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(sl."discountedPrice")::int AS shipping
      FROM "ShippingLine" sl JOIN "Order" o ON o.id = sl."orderId" WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(tl.price)::int AS taxes, coalesce(sum(tl.price) FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "TaxLine" tl JOIN "Order" o ON o.id = tl."orderId" WHERE ${orderScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(rli.subtotal)::int AS returns, sum(rli."totalTax")::int AS taxes,
        coalesce(sum(rli."totalTax") FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "RefundLineItem" rli JOIN "Refund" r ON r.id = rli."refundId" JOIN "Order" o ON o.id = r."orderId"
      WHERE ${refundScope(storeId, range)} GROUP BY 1`,
    db.$queryRaw<Row[]>`SELECT o."sourceName" AS channel, sum(rsl."subtotalAmount")::int AS shipping, sum(rsl."taxAmount")::int AS taxes,
        coalesce(sum(rsl."taxAmount") FILTER (WHERE o."taxesIncluded" = false), 0)::int AS taxes_on_top
      FROM "RefundShippingLine" rsl JOIN "Refund" r ON r.id = rsl."refundId" JOIN "Order" o ON o.id = r."orderId"
      WHERE ${refundScope(storeId, range)} GROUP BY 1`,
  ]);
  const byChannel = new Map<string, ChannelSalesRow>();
  const at = (row: Row) => {
    const channel = text(row.channel) ?? "web";
    let entry = byChannel.get(channel);
    if (!entry) byChannel.set(channel, (entry = { channel, ...EMPTY_ORDER_SUMS, ...EMPTY_REFUND_SUMS }));
    return entry;
  };
  for (const r of orders) at(r).orders = int(r.orders);
  for (const r of lines) {
    const e = at(r);
    e.grossSales = int(r.gross);
    e.discounts += int(r.discounts);
  }
  for (const r of orderDiscounts) at(r).discounts += int(r.discounts);
  for (const r of shipping) at(r).shipping = int(r.shipping);
  for (const r of taxes) {
    const e = at(r);
    e.taxes = int(r.taxes);
    e.taxesOnTop = int(r.taxes_on_top);
  }
  for (const r of refundItems) {
    const e = at(r);
    e.returns = int(r.returns);
    e.taxesRefunded += int(r.taxes);
    e.taxesOnTopRefunded += int(r.taxes_on_top);
  }
  for (const r of refundShipping) {
    const e = at(r);
    e.shippingRefunded = int(r.shipping);
    e.taxesRefunded += int(r.taxes);
    e.taxesOnTopRefunded += int(r.taxes_on_top);
  }
  return [...byChannel.values()];
}
