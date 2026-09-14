import type { Metadata } from "next";
import { suspended } from "@/components/suspended";
import { listCustomerAddresses } from "@/server/modules/customer-accounts";
import { AccountShell, AccountSkeleton, AccountsUnavailable } from "@/storefront/account/account-shell";
import { AddressBook } from "@/storefront/account/address-book";
import { requireCustomer } from "@/storefront/account/gate";

export const metadata: Metadata = { title: "Addresses", robots: { index: false } };

export default suspended(async function AccountAddressesPage({ params }: PageProps<"/sf/[mode]/[key]/account/addresses">) {
  const ctx = await requireCustomer(params, "/account/addresses");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const { sf, customer } = ctx;
  const addresses = await listCustomerAddresses(sf.store.id, customer.id);
  return (
    <AccountShell base={sf.base} active="addresses" title="Addresses" customer={customer}>
      <AddressBook addresses={addresses} defaultCountry={sf.store.countryCode ?? "US"} />
    </AccountShell>
  );
}, <AccountSkeleton />);
