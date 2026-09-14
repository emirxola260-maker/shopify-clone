import { cookies } from "next/headers";
import { resolveStorefront } from "@/server/storefront/context";
import { suspended } from "@/components/suspended";
import { PaymentStatus } from "./payment-status";

export const metadata = { title: "Processing payment", robots: { index: false } };

/**
 * Stripe redirects here after 3-D Secure or bank redirects (return_url). The render only reads the
 * store, the intent id and whether this browser has a checkout for the store; the payment is
 * confirmed by the client through a server action.
 */
export default suspended(
  async function ProcessingPage({ params, searchParams }: PageProps<"/sf/[mode]/[key]/checkout/processing">) {
    const sf = await resolveStorefront(params);
    const sp = await searchParams;
    const id = typeof sp.payment_intent === "string" ? sp.payment_intent.trim() : "";
    const paymentIntentId = /^pi_[A-Za-z0-9_]{1,60}$/.test(id) ? id : null;
    // a bank app can return the buyer in another browser, one without the cart cookie
    const hasCheckout = Boolean((await cookies()).get(`cart_${sf.store.id}`)?.value);
    return <PaymentStatus storeId={sf.store.id} base={sf.base} paymentIntentId={paymentIntentId} hasCheckout={hasCheckout} />;
  },
  <div className="mx-auto max-w-xl px-5 py-24 text-center">
    <h1 className="sf-heading text-3xl">We&apos;re confirming your payment</h1>
  </div>,
);
