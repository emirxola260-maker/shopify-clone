import Link from "next/link";
import { resolveStorefront } from "@/server/storefront/context";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Account" };

/** Replaced by customer accounts (email code login) in Phase 3. */
export default suspended(async function AccountPlaceholder({ params }: PageProps<"/sf/[mode]/[key]/account">) {
  const sf = await resolveStorefront(params);
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <h1 className="sf-heading text-3xl">Customer accounts are coming soon</h1>
      <Link href={`${sf.base}/`} className="sf-button mt-8">Continue shopping</Link>
    </div>
  );
}, null);
