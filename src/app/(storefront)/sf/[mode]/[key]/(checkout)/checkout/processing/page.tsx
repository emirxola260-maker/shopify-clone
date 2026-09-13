import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resolveStorefront } from "@/server/storefront/context";
import { finalizeCardPayment } from "@/server/modules/checkout";
import { suspended } from "@/components/suspended";

export const metadata = { title: "Processing payment", robots: { index: false } };

/** Stripe redirects here after 3-D Secure or bank redirects (return_url). */
export default suspended(async function ProcessingPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/checkout/processing">) {
  const sf = await resolveStorefront(params);
  const sp = await searchParams;
  const paymentIntentId = typeof sp.payment_intent === "string" ? sp.payment_intent : null;
  const cartId = (await cookies()).get(`cart_${sf.store.id}`)?.value ?? null;
  if (paymentIntentId && cartId) {
    const result = await finalizeCardPayment(sf.store.id, cartId, paymentIntentId);
    if (result.orderToken) redirect(`${sf.base}/orders/${result.orderToken}`);
  }
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <h1 className="sf-heading text-3xl">We&apos;re confirming your payment</h1>
      <p className="mt-3 opacity-70">This can take a moment. You&apos;ll receive a confirmation email as soon as your order is placed.</p>
      <Link href={`${sf.base}/checkout`} className="sf-button mt-8">Back to checkout</Link>
    </div>
  );
}, null);
