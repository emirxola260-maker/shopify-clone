import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { suspended } from "@/components/suspended";
import { AccountsUnavailable } from "@/storefront/account/account-shell";
import { accountContext, loginRequiredForCheckout, safeNext } from "@/storefront/account/gate";
import { LoginForm } from "@/storefront/account/login-form";
import { cardClass } from "@/storefront/account/styles";

export const metadata: Metadata = { title: "Log in", robots: { index: false } };

function LoginSkeleton() {
  return (
    <div className="mx-auto w-full max-w-md animate-pulse px-5 py-14 sm:py-20" aria-hidden="true">
      <div className={`${cardClass} h-72 bg-[var(--sf-muted)]`} />
    </div>
  );
}

/** Email one-time-code login; a signed-in customer goes straight on to ?next (or the account). */
export default suspended(async function AccountLoginPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/account/login">) {
  const sp = await searchParams;
  const ctx = await accountContext(params, "/account/login");
  if (!ctx.available) return <AccountsUnavailable base={ctx.sf.base} />;
  const next = safeNext(sp.next, ctx.sf.base);
  if (ctx.customer) redirect(next);
  // the buyer was sent here by the checkout page's own redirect: say so, rather than showing a form
  // that appeared for no stated reason
  return <LoginForm storeName={ctx.sf.store.name} next={next} requiredForCheckout={loginRequiredForCheckout(ctx.accounts, next, ctx.sf.base)} />;
}, <LoginSkeleton />);
