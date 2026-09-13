import Link from "next/link";
import { cookies } from "next/headers";
import { resolveStorefront } from "@/server/storefront/context";
import { getCheckoutView, startCheckout } from "@/server/modules/checkout";
import { suspended } from "@/components/suspended";
import { CheckoutPage } from "@/storefront/checkout/checkout-page";

export const metadata = { title: "Checkout", robots: { index: false } };

export default suspended(async function CheckoutRoute({ params }: PageProps<"/sf/[mode]/[key]/checkout">) {
  const sf = await resolveStorefront(params);
  const cartId = (await cookies()).get(`cart_${sf.store.id}`)?.value ?? null;
  const view = cartId ? await startCheckout(sf.store.id, cartId).then(() => getCheckoutView(sf.store.id, cartId)) : null;
  if (!view || view.lines.length === 0) {
    return (
      <div className="mx-auto max-w-xl px-5 py-24 text-center">
        <h1 className="sf-heading text-3xl">Your cart is empty</h1>
        <Link href={`${sf.base}/collections/all`} className="sf-button mt-8">
          Continue shopping
        </Link>
      </div>
    );
  }
  return <CheckoutPage storeId={sf.store.id} base={sf.base} initial={view} defaultCountry={sf.store.countryCode ?? "US"} />;
}, null);
