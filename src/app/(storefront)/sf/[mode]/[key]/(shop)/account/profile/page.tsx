import type { Metadata } from "next";
import { suspended } from "@/components/suspended";
import { acceptsEmailMarketing } from "@/server/modules/customer-accounts";
import { AccountShell, AccountSkeleton, AccountsUnavailable } from "@/storefront/account/account-shell";
import { requireCustomer } from "@/storefront/account/gate";
import { ProfileForm } from "@/storefront/account/profile-form";

export const metadata: Metadata = { title: "Profile", robots: { index: false } };

export default suspended(async function AccountProfilePage({ params }: PageProps<"/sf/[mode]/[key]/account/profile">) {
  const ctx = await requireCustomer(params, "/account/profile");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const { sf, customer } = ctx;
  return (
    <AccountShell base={sf.base} active="profile" title="Profile" customer={customer}>
      <ProfileForm
        profile={{
          firstName: customer.firstName,
          lastName: customer.lastName,
          email: customer.email,
          acceptsMarketing: acceptsEmailMarketing(customer.emailMarketingState),
        }}
      />
    </AccountShell>
  );
}, <AccountSkeleton />);
