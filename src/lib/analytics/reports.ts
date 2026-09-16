/**
 * The analytics report catalog: what each report shows (columns, chart) and how it is described.
 * Pure data; the rows come from src/server/modules/analytics/reports.ts. Metric meanings are the
 * ones in ./metrics.ts.
 */
import type { ValueFormat } from "./format";

export type ReportColumn = { key: string; label: string; format: ValueFormat };

export type ReportChart =
  /** one point per time bucket (x = the row's "label" column) */
  | { kind: "line"; series: { key: string; label: string }[]; format: ValueFormat }
  /** one bar per row, largest first (x = the first column) */
  | { kind: "bar"; series: { key: string; label: string }; format: ValueFormat; limit: number };

export type ReportCategory = "Sales" | "Orders" | "Online store" | "Customers";

export type ReportDefinition = {
  slug: string;
  title: string;
  description: string;
  category: ReportCategory;
  /** rows are time buckets (sorted by date) rather than dimension values */
  timeSeries: boolean;
  columns: ReportColumn[];
  chart: ReportChart;
  /** default table sort */
  sort: { key: string; direction: "asc" | "desc" };
};

const DATE: ReportColumn = { key: "label", label: "Date", format: "text" };
const money = (key: string, label: string): ReportColumn => ({ key, label, format: "money" });
const count = (key: string, label: string): ReportColumn => ({ key, label, format: "count" });
const percent = (key: string, label: string): ReportColumn => ({ key, label, format: "percent" });

const SALES_COLUMNS: ReportColumn[] = [
  count("orders", "Orders"),
  money("grossSales", "Gross sales"),
  money("discounts", "Discounts"),
  money("returns", "Returns"),
  money("netSales", "Net sales"),
  money("shipping", "Shipping"),
  money("taxes", "Taxes"),
  money("totalSales", "Total sales"),
];

const SESSION_BREAKDOWN = (dimension: ReportColumn): ReportColumn[] => [dimension, count("sessions", "Sessions"), percent("share", "Share of sessions"), count("converted", "Converted sessions"), percent("conversionRate", "Conversion rate")];

export const REPORTS: ReportDefinition[] = [
  {
    slug: "sales-over-time",
    title: "Sales over time",
    description: "Gross sales, discounts, returns, net sales, shipping, taxes and total sales per day or month.",
    category: "Sales",
    timeSeries: true,
    columns: [DATE, ...SALES_COLUMNS],
    chart: { kind: "line", series: [{ key: "totalSales", label: "Total sales" }], format: "money" },
    sort: { key: "label", direction: "asc" },
  },
  {
    slug: "sales-by-product",
    title: "Sales by product",
    description: "Units sold and net sales of each product, after discounts and returns.",
    category: "Sales",
    timeSeries: false,
    columns: [{ key: "product", label: "Product", format: "text" }, count("netQuantity", "Net quantity"), money("grossSales", "Gross sales"), money("discounts", "Discounts"), money("returns", "Returns"), money("netSales", "Net sales")],
    chart: { kind: "bar", series: { key: "netSales", label: "Net sales" }, format: "money", limit: 10 },
    sort: { key: "netSales", direction: "desc" },
  },
  {
    slug: "sales-by-channel",
    title: "Sales by channel",
    description: "Sales split by where the order came from: the online store, draft orders or the admin.",
    category: "Sales",
    timeSeries: false,
    columns: [{ key: "channel", label: "Sales channel", format: "text" }, ...SALES_COLUMNS],
    chart: { kind: "bar", series: { key: "totalSales", label: "Total sales" }, format: "money", limit: 10 },
    sort: { key: "totalSales", direction: "desc" },
  },
  {
    slug: "average-order-value-over-time",
    title: "Average order value over time",
    description: "Gross sales minus discounts, divided by the number of orders.",
    category: "Sales",
    timeSeries: true,
    columns: [DATE, count("orders", "Orders"), money("grossSales", "Gross sales"), money("discounts", "Discounts"), money("averageOrderValue", "Average order value")],
    chart: { kind: "line", series: [{ key: "averageOrderValue", label: "Average order value" }], format: "money" },
    sort: { key: "label", direction: "asc" },
  },
  {
    slug: "orders-over-time",
    title: "Orders over time",
    description: "Number of orders and items ordered per day or month.",
    category: "Orders",
    timeSeries: true,
    columns: [DATE, count("orders", "Orders"), count("units", "Items ordered"), money("averageOrderValue", "Average order value")],
    chart: { kind: "line", series: [{ key: "orders", label: "Orders" }], format: "count" },
    sort: { key: "label", direction: "asc" },
  },
  {
    slug: "sessions-over-time",
    title: "Sessions over time",
    description: "Online store sessions and unique visitors per day or month.",
    category: "Online store",
    timeSeries: true,
    columns: [DATE, count("sessions", "Sessions"), count("visitors", "Visitors")],
    chart: { kind: "line", series: [{ key: "sessions", label: "Sessions" }], format: "count" },
    sort: { key: "label", direction: "asc" },
  },
  {
    slug: "sessions-by-device",
    title: "Sessions by device type",
    description: "Sessions from desktop, mobile and tablet browsers, and how often each converted.",
    category: "Online store",
    timeSeries: false,
    columns: SESSION_BREAKDOWN({ key: "device", label: "Device type", format: "text" }),
    chart: { kind: "bar", series: { key: "sessions", label: "Sessions" }, format: "count", limit: 10 },
    sort: { key: "sessions", direction: "desc" },
  },
  {
    slug: "sessions-by-referrer",
    title: "Sessions by referrer",
    description: "Sites that sent visitors to your store. Visits without a referring site are direct.",
    category: "Online store",
    timeSeries: false,
    columns: SESSION_BREAKDOWN({ key: "referrer", label: "Referrer", format: "text" }),
    chart: { kind: "bar", series: { key: "sessions", label: "Sessions" }, format: "count", limit: 10 },
    sort: { key: "sessions", direction: "desc" },
  },
  {
    slug: "sessions-by-landing-page",
    title: "Sessions by landing page",
    description: "The first page of each session.",
    category: "Online store",
    timeSeries: false,
    columns: SESSION_BREAKDOWN({ key: "landingPage", label: "Landing page", format: "text" }),
    chart: { kind: "bar", series: { key: "sessions", label: "Sessions" }, format: "count", limit: 10 },
    sort: { key: "sessions", direction: "desc" },
  },
  {
    slug: "sessions-by-utm-source",
    title: "Sessions by UTM source",
    description: "Sessions grouped by the utm_source of the link that started them.",
    category: "Online store",
    timeSeries: false,
    columns: SESSION_BREAKDOWN({ key: "utmSource", label: "UTM source", format: "text" }),
    chart: { kind: "bar", series: { key: "sessions", label: "Sessions" }, format: "count", limit: 10 },
    sort: { key: "sessions", direction: "desc" },
  },
  {
    slug: "conversion-over-time",
    title: "Conversion rate over time",
    description: "Sessions that added to cart, reached checkout and converted, per day or month.",
    category: "Online store",
    timeSeries: true,
    columns: [DATE, count("sessions", "Sessions"), count("addedToCart", "Added to cart"), count("reachedCheckout", "Reached checkout"), count("converted", "Sessions converted"), percent("conversionRate", "Conversion rate")],
    chart: { kind: "line", series: [{ key: "conversionRate", label: "Conversion rate" }], format: "percent" },
    sort: { key: "label", direction: "asc" },
  },
  {
    slug: "new-vs-returning-customers",
    title: "New vs returning customers",
    description: "Customers who ordered, split by whether they had ordered before.",
    category: "Customers",
    timeSeries: true,
    columns: [DATE, count("customers", "Customers"), count("newCustomers", "New customers"), count("returningCustomers", "Returning customers"), percent("returningRate", "Returning customer rate")],
    chart: {
      kind: "line",
      series: [
        { key: "newCustomers", label: "New customers" },
        { key: "returningCustomers", label: "Returning customers" },
      ],
      format: "count",
    },
    sort: { key: "label", direction: "asc" },
  },
];

export const REPORT_CATEGORIES: ReportCategory[] = ["Sales", "Orders", "Online store", "Customers"];

export function findReport(slug: string): ReportDefinition | null {
  return REPORTS.find((r) => r.slug === slug) ?? null;
}

/** Channel name shown for Order.sourceName. */
export function channelLabel(sourceName: string): string {
  if (sourceName === "web") return "Online Store";
  if (sourceName === "draft_order") return "Draft Orders";
  if (sourceName === "admin") return "Admin";
  return sourceName;
}
