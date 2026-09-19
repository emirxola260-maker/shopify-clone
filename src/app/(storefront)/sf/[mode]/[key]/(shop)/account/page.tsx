import type { Metadata } from "next";
import { suspended } from "@/components/suspended";
import { listCustomerOrders } from "@/server/modules/customer-accounts";
import { AccountShell, AccountSkeleton, AccountsUnavailable } from "@/storefront/account/account-shell";
import { requireCustomer } from "@/storefront/account/gate";
import { RenderTemplate } from "@/storefront/render";

export const metadata: Metadata = { title: "Account", robots: { index: false } };

/**
 * Order history: every order of the signed-in customer in this store, newest first.
 *
 * The page decides who is signed in and what they may see — `requireCustomer`, then the orders for
 * the page they asked for — and the theme decides how it looks: the body is the `CUSTOMERS_ACCOUNT`
 * template, so a merchant can put a banner or rich text around their order list in the theme editor.
 * Sections take a `RenderContext` rather than props, which is why the orders travel on `page.account`
 * instead of being passed to a component. The shell around it (greeting, section nav, log out) is not
 * themed and stays here.
 */
export default suspended(async function AccountOrdersPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/account">) {
  const sp = await searchParams;
  const requested = Math.floor(Number(typeof sp.page === "string" ? sp.page : 1)) || 1;
  const ctx = await requireCustomer(params, "/account", requested > 1 ? `?page=${requested}` : "");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const { sf, customer } = ctx;
  const { orders, page, pageCount, total } = await listCustomerOrders(sf.store.id, customer.id, { page: requested });

  return (
    <AccountShell base={sf.base} active="orders" title="Orders" customer={customer}>
      <RenderTemplate kind="CUSTOMERS_ACCOUNT" sf={sf} page={{ account: { orders, page, pageCount, total } }} />
    </AccountShell>
  );
}, <AccountSkeleton />);
