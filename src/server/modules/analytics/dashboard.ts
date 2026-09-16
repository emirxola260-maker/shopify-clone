import "server-only";
import { rangeBuckets, type DateRange } from "@/lib/analytics/dates";
import {
  conversionRate,
  funnelSteps,
  percentChange,
  ratePercent,
  returningCustomerRate,
  salesMetrics,
  EMPTY_ORDER_SUMS,
  EMPTY_REFUND_SUMS,
  type FunnelCounts,
  type FunnelStep,
  type SalesMetrics,
} from "@/lib/analytics/metrics";
import { DEVICE_LABELS, type DeviceType } from "@/lib/analytics/user-agent";
import { referrerSource } from "@/lib/analytics/events";
import {
  customerCounts,
  orderSumsByBucket,
  productSales,
  refundSumsByBucket,
  sessionCounts,
  sessionsByBucket,
  sessionsByDimension,
  totalOrderSums,
  totalRefundSums,
  type ProductSalesRow,
} from "./queries";

/**
 * The analytics dashboard: the same figures the reports use, assembled for one range and its
 * comparison. Every number comes from src/lib/analytics/metrics.ts applied to the SQL sums, so a
 * card, a chart point and a report row can never disagree.
 */

export type MetricKey = "totalSales" | "orders" | "averageOrderValue" | "sessions" | "conversionRate" | "returningCustomerRate";

export type Metric = {
  key: MetricKey;
  label: string;
  format: "money" | "count" | "percent";
  value: number;
  previous: number | null;
  change: number | null;
};

export type SeriesPoint = { key: string; label: string; totalSales: number; orders: number; sessions: number; conversionRate: number };

export type DashboardData = {
  sales: SalesMetrics;
  funnel: FunnelStep[];
  metrics: Metric[];
  series: SeriesPoint[];
  topProducts: (ProductSalesRow & { netSales: number })[];
  devices: { label: string; sessions: number; share: number }[];
  referrers: { label: string; sessions: number; converted: number; conversionRate: number }[];
  customers: { customers: number; returning: number; rate: number };
};

async function periodTotals(storeId: string, range: DateRange) {
  const [orderRows, refundRows, sessions, customers] = await Promise.all([
    orderSumsByBucket(storeId, range),
    refundSumsByBucket(storeId, range),
    sessionCounts(storeId, range),
    customerCounts(storeId, range),
  ]);
  return { orderRows, refundRows, sales: salesMetrics(totalOrderSums(orderRows), totalRefundSums(refundRows)), sessions, customers };
}

export async function loadDashboard(storeId: string, range: DateRange, comparison: DateRange | null): Promise<DashboardData> {
  const [current, previous, sessionRows, products, devices, referrers] = await Promise.all([
    periodTotals(storeId, range),
    comparison ? periodTotals(storeId, comparison) : null,
    sessionsByBucket(storeId, range),
    productSales(storeId, range, 10),
    sessionsByDimension(storeId, range, "deviceType"),
    sessionsByDimension(storeId, range, "referrer"),
  ]);

  const orderByBucket = new Map(current.orderRows.map((r) => [r.bucket, r]));
  const refundByBucket = new Map(current.refundRows.map((r) => [r.bucket, r]));
  const sessionsAt = new Map(sessionRows.map((r) => [r.bucket, r]));
  const series: SeriesPoint[] = rangeBuckets(range).map((b) => {
    const sales = salesMetrics(orderByBucket.get(b.key) ?? EMPTY_ORDER_SUMS, refundByBucket.get(b.key) ?? EMPTY_REFUND_SUMS);
    const s = sessionsAt.get(b.key);
    return {
      key: b.key,
      label: b.label,
      totalSales: sales.totalSales,
      orders: sales.orders,
      sessions: s?.sessions ?? 0,
      conversionRate: conversionRate(s?.converted ?? 0, s?.sessions ?? 0),
    };
  });

  const rate = (c: FunnelCounts) => conversionRate(c.converted, c.sessions);
  const metric = (key: MetricKey, label: string, format: Metric["format"], value: number, prev: number | null): Metric => ({
    key,
    label,
    format,
    value,
    previous: prev,
    change: prev === null ? null : percentChange(value, prev),
  });
  const p = previous;
  const metrics: Metric[] = [
    metric("totalSales", "Total sales", "money", current.sales.totalSales, p ? p.sales.totalSales : null),
    metric("orders", "Orders", "count", current.sales.orders, p ? p.sales.orders : null),
    metric("averageOrderValue", "Average order value", "money", current.sales.averageOrderValue, p ? p.sales.averageOrderValue : null),
    metric("sessions", "Sessions", "count", current.sessions.sessions, p ? p.sessions.sessions : null),
    metric("conversionRate", "Conversion rate", "percent", rate(current.sessions), p ? rate(p.sessions) : null),
    metric(
      "returningCustomerRate",
      "Returning customer rate",
      "percent",
      returningCustomerRate(current.customers.returning, current.customers.customers),
      p ? returningCustomerRate(p.customers.returning, p.customers.customers) : null,
    ),
  ];

  const totalSessions = current.sessions.sessions;
  return {
    sales: current.sales,
    funnel: funnelSteps(current.sessions),
    metrics,
    series,
    topProducts: products.map((row) => ({ ...row, netSales: row.grossSales - row.discounts - row.returns })),
    devices: devices.map((d) => ({
      label: DEVICE_LABELS[(d.value ?? "other") as DeviceType] ?? DEVICE_LABELS.other,
      sessions: d.sessions,
      share: ratePercent(d.sessions, totalSessions),
    })),
    referrers: referrers.map((r) => ({
      label: referrerSource(r.value) ?? "Direct",
      sessions: r.sessions,
      converted: r.converted,
      conversionRate: conversionRate(r.converted, r.sessions),
    })),
    customers: {
      customers: current.customers.customers,
      returning: current.customers.returning,
      rate: returningCustomerRate(current.customers.returning, current.customers.customers),
    },
  };
}

/** The store home page's "Today" card: today's figures next to yesterday's. */
export async function loadTodayCard(storeId: string, today: DateRange, yesterday: DateRange) {
  const [now, before] = await Promise.all([periodTotals(storeId, today), periodTotals(storeId, yesterday)]);
  return {
    totalSales: { value: now.sales.totalSales, change: percentChange(now.sales.totalSales, before.sales.totalSales) },
    orders: { value: now.sales.orders, change: percentChange(now.sales.orders, before.sales.orders) },
    sessions: { value: now.sessions.sessions, change: percentChange(now.sessions.sessions, before.sessions.sessions) },
    conversionRate: {
      value: conversionRate(now.sessions.converted, now.sessions.sessions),
      change: percentChange(conversionRate(now.sessions.converted, now.sessions.sessions), conversionRate(before.sessions.converted, before.sessions.sessions)),
    },
  };
}
