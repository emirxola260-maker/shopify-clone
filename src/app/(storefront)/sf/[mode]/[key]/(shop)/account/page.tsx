import type { Metadata } from "next";
import Link from "next/link";
import { suspended } from "@/components/suspended";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { listCustomerOrders, type CustomerOrderRow } from "@/server/modules/customer-accounts";
import { AccountShell, AccountSkeleton, AccountsUnavailable } from "@/storefront/account/account-shell";
import { requireCustomer } from "@/storefront/account/gate";
import { cardClass, pillClass } from "@/storefront/account/styles";

export const metadata: Metadata = { title: "Account", robots: { index: false } };

/** Payment and fulfillment status (a cancelled order says so instead of its fulfillment). */
function OrderStatuses({ order, cell = false }: { order: CustomerOrderRow; cell?: boolean }) {
  const payment = <span className={pillClass}>{order.financialStatusLabel}</span>;
  const fulfillment = order.cancelled ? <span className={cn(pillClass, "text-[var(--sf-sale)]")}>Cancelled</span> : <span className={pillClass}>{order.fulfillmentStatusLabel}</span>;
  if (!cell) {
    return (
      <>
        {payment}
        {fulfillment}
      </>
    );
  }
  return (
    <>
      <td className="px-4 py-4">{payment}</td>
      <td className="px-4 py-4">{fulfillment}</td>
    </>
  );
}

function dateFormat(timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  }
}

/** Order history: every order of the signed-in customer in this store, newest first. */
export default suspended(async function AccountOrdersPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/account">) {
  const sp = await searchParams;
  const requested = Math.floor(Number(typeof sp.page === "string" ? sp.page : 1)) || 1;
  const ctx = await requireCustomer(params, "/account", requested > 1 ? `?page=${requested}` : "");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const { sf, customer } = ctx;
  const { orders, page, pageCount, total } = await listCustomerOrders(sf.store.id, customer.id, { page: requested });
  const date = dateFormat(sf.store.ianaTimezone);
  const pageHref = (n: number) => `${sf.base}/account${n > 1 ? `?page=${n}` : ""}`;

  return (
    <AccountShell base={sf.base} active="orders" title="Orders" customer={customer}>
      {total === 0 ? (
        <div className={cn(cardClass, "px-6 py-14 text-center")}>
          <p className="font-medium">No orders yet</p>
          <p className="mt-1 text-sm opacity-70">When you place an order, it will show up here.</p>
          <Link href={`${sf.base}/collections/all`} className="sf-button mt-6">
            Start shopping
          </Link>
        </div>
      ) : (
        <>
          {/* phones: one card per order */}
          <ul className="space-y-3 sm:hidden" aria-label="Your orders">
            {orders.map((o) => (
              <li key={o.id} className={cn(cardClass, "p-4 text-sm")}>
                <div className="flex items-baseline justify-between gap-3">
                  <Link href={`${sf.base}/orders/${o.statusPageToken}`} className="font-medium underline underline-offset-4">
                    {o.name}
                  </Link>
                  <span className="tabular-nums">{formatMoney(o.totalPrice, o.currencyCode)}</span>
                </div>
                <p className="mt-1 text-xs opacity-60">
                  <time dateTime={o.processedAt.toISOString()}>{date.format(o.processedAt)}</time> · {o.itemCount} {o.itemCount === 1 ? "item" : "items"}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <OrderStatuses order={o} />
                </div>
              </li>
            ))}
          </ul>
          {/* wider screens: a table */}
          <div className={cn(cardClass, "hidden overflow-x-auto sm:block")}>
            <table className="w-full min-w-[36rem] text-left text-sm">
              <caption className="sr-only">Your orders, newest first</caption>
              <thead className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] text-xs uppercase tracking-wide">
                <tr className="opacity-70">
                  <th scope="col" className="px-4 py-3 font-medium">Order</th>
                  <th scope="col" className="px-4 py-3 font-medium">Date</th>
                  <th scope="col" className="px-4 py-3 font-medium">Payment</th>
                  <th scope="col" className="px-4 py-3 font-medium">Fulfillment</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color-mix(in_srgb,var(--sf-text)_10%,transparent)]">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <th scope="row" className="px-4 py-4 font-medium">
                      <Link href={`${sf.base}/orders/${o.statusPageToken}`} className="underline underline-offset-4">
                        {o.name}
                      </Link>
                      <span className="block text-xs font-normal opacity-60">
                        {o.itemCount} {o.itemCount === 1 ? "item" : "items"}
                      </span>
                    </th>
                    <td className="px-4 py-4">
                      <time dateTime={o.processedAt.toISOString()}>{date.format(o.processedAt)}</time>
                    </td>
                    <OrderStatuses order={o} cell />

                    <td className="px-4 py-4 text-right tabular-nums">{formatMoney(o.totalPrice, o.currencyCode)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && (
            <nav aria-label="Order pages" className="mt-6 flex items-center justify-between text-sm">
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className="underline underline-offset-4">
                  Newer orders
                </Link>
              ) : (
                <span />
              )}
              <span className="opacity-70">
                Page {page} of {pageCount}
              </span>
              {page < pageCount ? (
                <Link href={pageHref(page + 1)} className="underline underline-offset-4">
                  Older orders
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </AccountShell>
  );
}, <AccountSkeleton />);
