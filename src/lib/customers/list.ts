/** Sort options of the customers index (keys are the ?sort= values; the first is the default). */
export const CUSTOMER_SORT_OPTIONS = [
  { key: "created_desc", label: "Date created (newest first)" },
  { key: "created_asc", label: "Date created (oldest first)" },
  { key: "updated_desc", label: "Last update (newest first)" },
  { key: "last_order_desc", label: "Last order date (newest first)" },
  { key: "amount_spent_desc", label: "Amount spent (high to low)" },
  { key: "orders_desc", label: "Number of orders (high to low)" },
  { key: "name_asc", label: "Customer name (A–Z)" },
] as const;

export type CustomerSort = (typeof CUSTOMER_SORT_OPTIONS)[number]["key"];
export const DEFAULT_CUSTOMER_SORT: CustomerSort = "created_desc";

export function parseCustomerSort(raw: string | null | undefined): CustomerSort {
  return CUSTOMER_SORT_OPTIONS.find((o) => o.key === raw)?.key ?? DEFAULT_CUSTOMER_SORT;
}

export const CUSTOMERS_PAGE_SIZE = 50;
/** Bulk actions (tags) take at most this many customers at a time. */
export const CUSTOMERS_BULK_MAX = 250;
