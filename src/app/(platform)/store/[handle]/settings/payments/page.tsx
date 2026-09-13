import { TriangleAlert } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { listPaymentProviders, MANUAL_PRESETS } from "@/server/modules/payments/providers";
import { AdminPage } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { StripeCard } from "./stripe-card";
import { ManualMethodsCard, type ManualMethod, type ManualPreset } from "./manual-methods";

export const metadata = { title: "Payments" };

export default suspended(async function PaymentsSettingsPage({ params }: PageProps<"/store/[handle]/settings/payments">) {
  const { handle } = await params;
  const { store } = await requireStoreOrRedirect(handle, { settings: ["read"] });
  const { providers, stripe } = await listPaymentProviders(store.id);

  const stripeRow = providers.find((p) => p.kind === "STRIPE");
  const methods: ManualMethod[] = providers
    .filter((p) => p.kind === "MANUAL")
    .map((p) => ({ id: p.id, handle: p.handle, name: p.name, enabled: p.enabled, instructions: p.instructions, additionalDetails: p.additionalDetails }));
  const presets: ManualPreset[] = MANUAL_PRESETS.map((p) => ({ handle: p.handle, name: p.name, instructions: p.instructions }));
  const cardsAtCheckout = stripe.configured && Boolean(stripeRow?.enabled);
  const canCheckout = cardsAtCheckout || methods.some((m) => m.enabled);

  return (
    <AdminPage title="Payments" subtitle="Choose how customers pay for their orders at checkout.">
      <div className="space-y-4">
        {!canCheckout && (
          <div role="status" className="flex items-start gap-2 rounded-xl bg-[var(--p-warning-bg)] px-4 py-3 text-[13px] text-[#4f4700]">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>
              <span className="font-medium">No payment method is active.</span> Customers can&apos;t complete checkout until you turn on card payments or activate a manual payment method.
            </p>
          </div>
        )}
        <StripeCard
          key={stripeRow ? stripeRow.updatedAt.toISOString() : "stripe-not-created"}
          handle={handle}
          configured={stripe.configured}
          testMode={stripe.testMode}
          webhookConfigured={Boolean(process.env.STRIPE_WEBHOOK_SECRET)}
          initial={{ enabled: stripeRow?.enabled ?? false, captureMethod: stripeRow?.captureMethod ?? "AUTOMATIC" }}
        />
        <ManualMethodsCard handle={handle} methods={methods} presets={presets} />
      </div>
    </AdminPage>
  );
});
