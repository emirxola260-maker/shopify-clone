/**
 * Customer CSV export (Shopify-style columns). Pure: the route handler streams the lines this
 * produces. Money columns are in major units of the store currency.
 */
import { toMajorString } from "@/lib/money";

export type CsvValue = string | number | boolean | null | undefined;

const NUMERIC = /^[+-]?\d+(\.\d+)?$/;

/**
 * One CSV cell (RFC 4180 quoting). Text that a spreadsheet would run as a formula (starting with
 * =, +, -, @, tab or carriage return) gets a leading apostrophe, unless it is a plain number such
 * as a normalized phone "+15550102030".
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text) && !NUMERIC.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One CSV record with a CRLF line ending. */
export function csvLine(values: CsvValue[]): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}

export const CUSTOMER_CSV_HEADERS = [
  "Customer ID",
  "First Name",
  "Last Name",
  "Email",
  "Accepts Email Marketing",
  "Email Marketing Status",
  "Default Address Company",
  "Default Address Address1",
  "Default Address Address2",
  "Default Address City",
  "Default Address Province Code",
  "Default Address Country Code",
  "Default Address Zip",
  "Default Address Phone",
  "Phone",
  "Total Spent",
  "Total Orders",
  "Note",
  "Tax Exempt",
  "Tags",
  "Created At",
] as const;

export type CustomerCsvSource = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  emailMarketingState: string;
  amountSpent: number;
  numberOfOrders: number;
  note: string | null;
  taxExempt: boolean;
  tags: string[];
  createdAt: Date;
  defaultAddress: {
    company: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    provinceCode: string | null;
    countryCode: string | null;
    zip: string | null;
    phone: string | null;
  } | null;
};

export function customerCsvValues(c: CustomerCsvSource, currency: string): CsvValue[] {
  const a = c.defaultAddress;
  return [
    c.id,
    c.firstName,
    c.lastName,
    c.email,
    c.emailMarketingState === "SUBSCRIBED" ? "yes" : "no",
    c.emailMarketingState,
    a?.company,
    a?.address1,
    a?.address2,
    a?.city,
    a?.provinceCode,
    a?.countryCode,
    a?.zip,
    a?.phone,
    c.phone,
    toMajorString(c.amountSpent, currency),
    c.numberOfOrders,
    c.note,
    c.taxExempt ? "yes" : "no",
    c.tags.join(", "),
    c.createdAt.toISOString(),
  ];
}
