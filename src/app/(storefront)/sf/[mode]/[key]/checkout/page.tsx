import Link from "next/link";
import { resolveStorefront } from "@/server/storefront/context";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Checkout" };

/** Replaced by the one-page checkout in Phase 2. */
export default suspended(async function CheckoutPlaceholder({ params }: PageProps<"/sf/[mode]/[key]/checkout">) {
  const sf = await resolveStorefront(params);
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <h1 className="sf-heading text-3xl">Checkout is not open yet</h1>
      <p className="mt-3 opacity-70">This store is still being set up. Your cart is saved.</p>
      <Link href={`${sf.base}/cart`} className="sf-button mt-8">Back to cart</Link>
    </div>
  );
}, null);
