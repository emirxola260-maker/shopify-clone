import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleCheck, ImageIcon } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { storefrontUrl } from "@/lib/hosts";
import { formatMoney } from "@/lib/money";
import { AdminPage, Card } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { orderPermissions } from "../../_lib/access";
import { channelLabel, longDateLabel } from "../../_lib/format";
import { Badge } from "../../_lib/status-badges";
import { checkoutRef, recoveryStatus } from "../format";
import { getAbandonedCheckout } from "../queries";
import { RecoveryCard } from "./recovery-card";

export const metadata = { title: "Abandoned checkout" };

function SummaryRow({ label, detail, amount, strong }: { label: string; detail?: React.ReactNode; amount: string; strong?: boolean }) {
  return (
    <div className={strong ? "flex items-baseline gap-3 pt-2 font-semibold" : "flex items-baseline gap-3"}>
      <span className="w-28 shrink-0">{label}</span>
      <span className="min-w-0 flex-1 truncate text-[var(--p-text-subdued)]">{detail}</span>
      <span className="tabular-nums">{amount}</span>
    </div>
  );
}

function AddressBlock({ lines }: { lines: string[] }) {
  return (
    <address className="text-[13px] not-italic leading-5">
      {lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
    </address>
  );
}

export default suspended(async function AbandonedCheckoutPage({ params }: PageProps<"/store/[handle]/orders/abandoned/[id]">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const [checkout, { canWrite }] = await Promise.all([getAbandonedCheckout(store.id, id), orderPermissions(handle)]);
  if (!checkout) notFound();

  const ref = checkoutRef(checkout.id);
  const status = recoveryStatus(checkout);
  const money = (n: number) => formatMoney(n, checkout.currency);
  const recoveryUrl = checkout.recoveryToken ? storefrontUrl(handle, `/checkouts/recover/${checkout.recoveryToken}`) : null;
  const blockedReason = !checkout.active
    ? "This checkout was completed or has expired."
    : !checkout.email
      ? "Add an email address to the checkout to send a recovery email."
      : !recoveryUrl
        ? "This checkout has no recovery link."
        : !canWrite
          ? "You don't have permission to send recovery emails."
          : null;

  return (
    <AdminPage
      backHref={`/store/${handle}/orders/abandoned`}
      title={
        <span className="flex items-center gap-2">
          {ref}
          <Badge tone={status.tone}>{status.label}</Badge>
        </span>
      }
      subtitle={`${longDateLabel(checkout.startedAt, store.ianaTimezone)} from ${channelLabel("web")}`}
    >
      {checkout.order && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-[#9ce0bd] bg-[var(--p-success-bg)] px-4 py-3 text-[13px] text-[#0c5132]">
          <CircleCheck className="size-4 shrink-0" aria-hidden />
          <span>
            This checkout was completed as order{" "}
            <Link href={`/store/${handle}/orders/${checkout.order.id}`} className="font-semibold underline">
              {checkout.order.name}
            </Link>
            .
          </span>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <Card title="Checkout details" padded={false}>
            <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
              {checkout.lines.map((l) => (
                <li key={l.id} className="flex items-start gap-3 px-4 py-3 text-[13px]">
                  <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                    {l.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={l.imageUrl} alt={l.imageAlt ?? l.title} className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link href={`/store/${handle}/products/${l.productId}`} className="font-medium text-[var(--p-link)] hover:underline">
                      {l.title}
                    </Link>
                    {l.variantTitle && (
                      <div className="mt-0.5">
                        <span className="rounded-md bg-[var(--p-surface-selected)] px-1.5 py-0.5 text-xs">{l.variantTitle}</span>
                      </div>
                    )}
                    {l.sku && <div className="mt-0.5 text-xs text-[var(--p-text-subdued)]">SKU: {l.sku}</div>}
                  </div>
                  <div className="whitespace-nowrap text-[var(--p-text-subdued)] tabular-nums">
                    {money(l.unitPrice)} × {l.quantity}
                  </div>
                  <div className="w-24 whitespace-nowrap text-right tabular-nums">{money(l.total)}</div>
                </li>
              ))}
              {checkout.lines.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-[var(--p-text-subdued)]">The cart is empty.</li>}
            </ul>
            <div className="space-y-1.5 border-t border-[var(--p-border)] px-4 py-3 text-[13px]" aria-label="Checkout totals" role="group">
              <SummaryRow label="Subtotal" detail={`${checkout.itemCount} item${checkout.itemCount === 1 ? "" : "s"}`} amount={money(checkout.subtotal)} />
              {(checkout.discount > 0 || checkout.discountCodes.length > 0) && (
                <SummaryRow label="Discount" detail={checkout.discountCodes.join(", ")} amount={checkout.discount > 0 ? `−${money(checkout.discount)}` : money(0)} />
              )}
              {checkout.shipping != null && <SummaryRow label="Shipping" detail={checkout.shippingTitle ?? undefined} amount={money(checkout.shipping)} />}
              {checkout.tax > 0 && <SummaryRow label="Taxes" amount={money(checkout.tax)} />}
              <SummaryRow label="Total" amount={money(checkout.total)} strong />
            </div>
          </Card>

          <RecoveryCard
            handle={handle}
            cartId={checkout.id}
            recoveryUrl={recoveryUrl}
            email={checkout.email}
            status={status}
            sentLabel={checkout.recoveryEmailSentAt ? longDateLabel(checkout.recoveryEmailSentAt, store.ianaTimezone) : null}
            canSend={blockedReason === null}
            blockedReason={blockedReason}
          />
        </div>

        <div className="min-w-0 space-y-4">
          <Card title="Customer">
            <div className="space-y-4 text-[13px]">
              <div>
                {checkout.customer ? (
                  <Link href={`/store/${handle}/customers/${checkout.customer.id}`} className="text-[var(--p-link)] hover:underline">
                    {checkout.name ?? checkout.email ?? "Customer"}
                  </Link>
                ) : (
                  <div>{checkout.name ?? <span className="text-[var(--p-text-subdued)]">No customer</span>}</div>
                )}
                {checkout.customer && (
                  <div className="text-xs text-[var(--p-text-subdued)]">
                    {checkout.customer.orders} order{checkout.customer.orders === 1 ? "" : "s"}
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <h3 className="text-xs font-semibold">Contact information</h3>
                {checkout.email ? (
                  <a href={`mailto:${checkout.email}`} className="block truncate text-[var(--p-link)] hover:underline">
                    {checkout.email}
                  </a>
                ) : (
                  <p className="text-[var(--p-text-subdued)]">No contact information</p>
                )}
                {checkout.phone && <p>{checkout.phone}</p>}
                <p className="text-xs text-[var(--p-text-subdued)]">{checkout.acceptsMarketing ? "Subscribed to email marketing" : "Not subscribed to email marketing"}</p>
              </div>
              <div className="space-y-1">
                <h3 className="text-xs font-semibold">Shipping address</h3>
                {checkout.shippingAddress?.length ? <AddressBlock lines={checkout.shippingAddress} /> : <p className="text-[var(--p-text-subdued)]">No shipping address</p>}
              </div>
              <div className="space-y-1">
                <h3 className="text-xs font-semibold">Billing address</h3>
                {checkout.billingSameAsShipping && checkout.shippingAddress?.length ? (
                  <p className="text-[var(--p-text-subdued)]">Same as shipping address</p>
                ) : checkout.billingAddress?.length ? (
                  <AddressBlock lines={checkout.billingAddress} />
                ) : (
                  <p className="text-[var(--p-text-subdued)]">No billing address</p>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </AdminPage>
  );
});
