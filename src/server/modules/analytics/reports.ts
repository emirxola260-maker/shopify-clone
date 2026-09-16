import "server-only";
import { db } from "@/server/db";
import { rangeBuckets, SQL_BUCKET_FORMAT, type DateRange } from "@/lib/analytics/dates";
import { channelLabel, findReport, type ReportDefinition } from "@/lib/analytics/reports";
import { EMPTY_ORDER_SUMS, EMPTY_REFUND_SUMS, averageOrderValue, conversionRate, ratePercent, returningCustomerRate, salesMetrics } from "@/lib/analytics/metrics";
import { deviceLabel } from "@/lib/analytics/user-agent";
import { referrerSource } from "@/lib/analytics/events";
import {
  customersByBucket,
  orderSumsByBucket,
  productSales,
  refundSumsByBucket,
  salesByChannel,
  sessionsByBucket,
  sessionsByDimension,
  type SessionDimension,
} from "./queries";

/**
 * Rows for one report, keyed by the column keys of its definition in src/lib/analytics/reports.ts.
 * Every figure is the metric of the same name; nothing new is defined here.
 */

export type ReportRow = Record<string, string | number>;
export type ReportResult = { definition: ReportDefinition; rows: ReportRow[] };

const int = (v: unknown) => (typeof v === "bigint" ? Number(v) : Number(v ?? 0)) || 0;

async function salesRowsByBucket(storeId: string, range: DateRange): Promise<ReportRow[]> {
  const [orders, refunds] = await Promise.all([orderSumsByBucket(storeId, range), refundSumsByBucket(storeId, range)]);
  const orderAt = new Map(orders.map((r) => [r.bucket, r]));
  const refundAt = new Map(refunds.map((r) => [r.bucket, r]));
  return rangeBuckets(range).map((b) => {
    const m = salesMetrics(orderAt.get(b.key) ?? EMPTY_ORDER_SUMS, refundAt.get(b.key) ?? EMPTY_REFUND_SUMS);
    return { label: b.label, orders: m.orders, grossSales: m.grossSales, discounts: m.discounts, returns: m.returns, netSales: m.netSales, shipping: m.shipping, taxes: m.taxes, totalSales: m.totalSales };
  });
}

/** Items ordered per bucket (for the orders report). */
async function unitsByBucket(storeId: string, range: DateRange) {
  const rows = await db.$queryRaw<Record<string, unknown>[]>`
    SELECT to_char(timezone(${range.timeZone}, o."processedAt"), ${SQL_BUCKET_FORMAT[range.granularity]}) AS bucket, sum(li.quantity)::int AS units
    FROM "LineItem" li JOIN "Order" o ON o.id = li."orderId"
    WHERE o."storeId" = ${storeId} AND o.test = false AND o."processedAt" >= ${range.start} AND o."processedAt" < ${range.end}
    GROUP BY 1`;
  return new Map(rows.map((r) => [String(r.bucket ?? ""), int(r.units)]));
}

/** Visitors and the funnel per bucket (for the session reports). */
async function sessionFunnelByBucket(storeId: string, range: DateRange) {
  const rows = await db.$queryRaw<Record<string, unknown>[]>`
    WITH events AS (
      SELECT * FROM "StorefrontEvent"
      WHERE "storeId" = ${storeId} AND "sessionId" IS NOT NULL AND "occurredAt" >= ${range.start} AND "occurredAt" < ${range.end}
    ), sessions AS (
      SELECT "sessionId", min("occurredAt") AS first_at, min("visitorId") AS visitor,
             bool_or(type = 'ADD_TO_CART') AS added,
             bool_or(type IN ('CHECKOUT_STARTED', 'CHECKOUT_CONTACT_INFO_SUBMITTED', 'CHECKOUT_SHIPPING_INFO_SUBMITTED', 'PAYMENT_INFO_SUBMITTED')) AS reached,
             bool_or(type = 'CHECKOUT_COMPLETED') AS completed,
             array_remove(array_agg(DISTINCT "cartId"), NULL) AS carts
      FROM events GROUP BY "sessionId"
    )
    SELECT to_char(timezone(${range.timeZone}, first_at), ${SQL_BUCKET_FORMAT[range.granularity]}) AS bucket,
           count(*)::int AS sessions, count(DISTINCT visitor)::int AS visitors,
           count(*) FILTER (WHERE added)::int AS added, count(*) FILTER (WHERE reached)::int AS reached,
           count(*) FILTER (WHERE completed OR EXISTS (
             SELECT 1 FROM "Order" o WHERE o."storeId" = ${storeId} AND o.test = false AND o."cartId" = ANY(sessions.carts)
           ))::int AS converted
    FROM sessions GROUP BY 1`;
  return new Map(
    rows.map((r) => [
      String(r.bucket ?? ""),
      { sessions: int(r.sessions), visitors: int(r.visitors), added: int(r.added), reached: int(r.reached), converted: int(r.converted) },
    ]),
  );
}

async function breakdownRows(storeId: string, range: DateRange, dimension: SessionDimension, key: string, label: (value: string | null) => string): Promise<ReportRow[]> {
  const rows = await sessionsByDimension(storeId, range, dimension);
  const total = rows.reduce((s, r) => s + r.sessions, 0);
  return rows.map((r) => ({
    [key]: label(r.value),
    sessions: r.sessions,
    share: ratePercent(r.sessions, total),
    converted: r.converted,
    conversionRate: conversionRate(r.converted, r.sessions),
  }));
}

export async function loadReport(storeId: string, slug: string, range: DateRange): Promise<ReportResult | null> {
  const definition = findReport(slug);
  if (!definition) return null;
  const rows = await rowsFor(storeId, definition, range);
  const { key, direction } = definition.sort;
  const sorted = [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return direction === "asc" ? cmp : -cmp;
  });
  return { definition, rows: sorted };
}

async function rowsFor(storeId: string, definition: ReportDefinition, range: DateRange): Promise<ReportRow[]> {
  switch (definition.slug) {
    case "sales-over-time":
      return salesRowsByBucket(storeId, range);

    case "sales-by-product": {
      const rows = await productSales(storeId, range, 250);
      return rows.map((p) => ({
        product: p.title,
        netQuantity: p.quantity - p.refundedQuantity,
        grossSales: p.grossSales,
        discounts: p.discounts,
        returns: p.returns,
        netSales: p.grossSales - p.discounts - p.returns,
      }));
    }

    case "sales-by-channel": {
      const rows = await salesByChannel(storeId, range);
      return rows.map((c) => {
        const m = salesMetrics(c, { returns: c.returns, shippingRefunded: c.shippingRefunded, taxesRefunded: c.taxesRefunded, taxesOnTopRefunded: c.taxesOnTopRefunded });
        return { channel: channelLabel(c.channel), orders: m.orders, grossSales: m.grossSales, discounts: m.discounts, returns: m.returns, netSales: m.netSales, shipping: m.shipping, taxes: m.taxes, totalSales: m.totalSales };
      });
    }

    case "average-order-value-over-time": {
      const rows = await salesRowsByBucket(storeId, range);
      return rows.map((r) => ({ label: r.label, orders: r.orders, netSales: r.netSales, averageOrderValue: averageOrderValue(Number(r.grossSales), Number(r.discounts), Number(r.orders)) }));
    }

    case "orders-over-time": {
      const [sales, units] = await Promise.all([salesRowsByBucket(storeId, range), unitsByBucket(storeId, range)]);
      return rangeBuckets(range).map((b, i) => ({
        label: sales[i].label,
        orders: sales[i].orders,
        units: units.get(b.key) ?? 0,
        averageOrderValue: averageOrderValue(Number(sales[i].grossSales), Number(sales[i].discounts), Number(sales[i].orders)),
      }));
    }

    case "sessions-over-time": {
      const funnel = await sessionFunnelByBucket(storeId, range);
      return rangeBuckets(range).map((b) => ({ label: b.label, sessions: funnel.get(b.key)?.sessions ?? 0, visitors: funnel.get(b.key)?.visitors ?? 0 }));
    }

    case "conversion-over-time": {
      const funnel = await sessionFunnelByBucket(storeId, range);
      return rangeBuckets(range).map((b) => {
        const f = funnel.get(b.key);
        return {
          label: b.label,
          sessions: f?.sessions ?? 0,
          addedToCart: f?.added ?? 0,
          reachedCheckout: f?.reached ?? 0,
          converted: f?.converted ?? 0,
          conversionRate: conversionRate(f?.converted ?? 0, f?.sessions ?? 0),
        };
      });
    }

    case "sessions-by-device":
      return breakdownRows(storeId, range, "deviceType", "device", (v) => deviceLabel(v));
    case "sessions-by-referrer":
      return breakdownRows(storeId, range, "referrer", "referrer", (v) => referrerSource(v) ?? "Direct");
    case "sessions-by-landing-page":
      return breakdownRows(storeId, range, "path", "landingPage", (v) => v ?? "Unknown");
    case "sessions-by-utm-source":
      return breakdownRows(storeId, range, "utmSource", "utmSource", (v) => v ?? "None");

    case "new-vs-returning-customers": {
      const rows = await customersByBucket(storeId, range);
      const at = new Map(rows.map((r) => [r.bucket, r]));
      return rangeBuckets(range).map((b) => {
        const r = at.get(b.key);
        const newCustomers = r?.newCustomers ?? 0;
        const returning = r?.returning ?? 0;
        return { label: b.label, customers: newCustomers + returning, newCustomers, returningCustomers: returning, returningRate: returningCustomerRate(returning, newCustomers + returning) };
      });
    }

    default:
      return [];
  }
}

/** Sessions per bucket for the dashboard's small chart (kept here so reports and cards agree). */
export async function sessionSeries(storeId: string, range: DateRange) {
  const rows = await sessionsByBucket(storeId, range);
  return new Map(rows.map((r) => [r.bucket, r]));
}

