import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resolveStorefront } from "@/server/storefront/context";
import { getCheckoutView, startCheckout, syncCheckoutCustomer } from "@/server/modules/checkout";
import { getCustomerAccountsSetting, getStorefrontCustomer } from "@/server/modules/customer-accounts";
import { suspended } from "@/components/suspended";
import { CheckoutPage } from "@/storefront/checkout/checkout-page";

export const metadata = { title: "Checkout", robots: { index: false } };

export default suspended(async function CheckoutRoute({ params }: PageProps<"/sf/[mode]/[key]/checkout">) {
  const sf = await resolveStorefront(params);
  const cartId = (await cookies()).get(`cart_${sf.store.id}`)?.value ?? null;
  if (cartId) {
    // the customer comes from the session on the store's own host, never from the client
    const customer = await getStorefrontCustomer(sf.store.id);
    // "Accounts are required": log in with a code first, then come back here
    if (!customer && (await getCustomerAccountsSetting(sf.store.id)) === "REQUIRED") redirect(`${sf.base}/account/login?next=${encodeURIComponent(`${sf.base}/checkout`)}`);
    await startCheckout(sf.store.id, cartId);
    await syncCheckoutCustomer(sf.store.id, cartId, customer);
  }
  const view = cartId ? await getCheckoutView(sf.store.id, cartId) : null;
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
