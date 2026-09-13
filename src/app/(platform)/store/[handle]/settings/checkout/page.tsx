import { requireStoreOrRedirect } from "@/server/session";
import { suspended } from "@/components/suspended";
import { CheckoutForm } from "./checkout-form";
import { normalizeAbandonedCheckoutDelay, readCheckoutSettings } from "./settings-schema";

export const metadata = { title: "Checkout settings" };

export default suspended(async function CheckoutSettingsPage({ params }: PageProps<"/store/[handle]/settings/checkout">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  return (
    <CheckoutForm
      key={store.updatedAt.toISOString()}
      handle={handle}
      fallbackRecipient={store.email}
      initial={{
        ...readCheckoutSettings(store.checkoutSettings),
        abandonedCheckoutEmailEnabled: store.abandonedCheckoutEmailEnabled,
        abandonedCheckoutDelayMinutes: normalizeAbandonedCheckoutDelay(store.abandonedCheckoutDelayMinutes),
        customerAccounts: store.customerAccounts,
      }}
    />
  );
});
