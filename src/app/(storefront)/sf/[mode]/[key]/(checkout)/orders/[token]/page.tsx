import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Circle, Package, Truck } from "lucide-react";
import { resolveStorefront } from "@/server/storefront/context";
import { getOrderByStatusToken } from "@/server/modules/orders/queries";
import { db } from "@/server/db";
import { formatAddressLines } from "@/server/modules/orders/core";
import { suspended } from "@/components/suspended";
import { formatMoney } from "@/lib/money";
import { countryName } from "@/lib/countries";
import { cn } from "@/lib/utils";
import { OrderReturns } from "@/storefront/checkout/order-returns";

export const metadata: Metadata = { title: "Order status", robots: { index: false } };

export default suspended(async function OrderStatusPage({ params }: PageProps<"/sf/[mode]/[key]/orders/[token]">) {
  const { token } = await params;
  const sf = await resolveStorefront(params);
  const order = await getOrderByStatusToken(sf.store.id, token);
  if (!order) notFound();
  const m = (n: number) => formatMoney(n, order.currencyCode);
  const manual = order.transactions.find((t) => t.manualPaymentGateway && t.status === "PENDING");
  // every way the buyer paid (a gift card next to a card or manual payment), in order
  const payments = order.transactions.filter((t) => (t.kind === "SALE" || t.kind === "AUTHORIZATION") && (t.status === "SUCCESS" || t.status === "PENDING"));
  const shipping = order.shippingLines[0];
  const pickup = shipping?.deliveryMethodType === "PICK_UP";
  const [provider, pickupLocation] = await Promise.all([
    manual?.paymentProviderId ? db.paymentProvider.findUnique({ where: { id: manual.paymentProviderId } }) : null,
    pickup && shipping.pickupLocationId
      ? db.location.findFirst({
          where: { id: shipping.pickupLocationId, storeId: sf.store.id },
          select: { name: true, address1: true, address2: true, city: true, provinceCode: true, zip: true, countryCode: true, localPickupInstructions: true },
        })
      : null,
  ]);
  // the checkout's convention: Discounts are the item and order discounts, Shipping is what was
  // charged for delivery after its own discount (order.totalDiscounts also counts that one)
  const shippingOriginal = order.shippingLines.reduce((s, l) => s + l.originalPrice, 0);
  const shippingCharged = order.shippingLines.reduce((s, l) => s + l.discountedPrice, 0);
  const itemDiscounts = Math.max(0, order.totalDiscounts - Math.max(0, shippingOriginal - shippingCharged));
  const firstName = (order.shippingAddress ?? order.billingAddress)?.firstName;
  const delivered = order.fulfillments.some((f) => f.displayStatus === "DELIVERED" || f.displayStatus === "PICKED_UP");
  const shipped = order.fulfillments.length > 0;
  const steps = [
    { label: "Confirmed", done: true, icon: CheckCircle2 },
    { label: pickup ? "Ready for pickup" : "On its way", done: shipped, icon: pickup ? Package : Truck },
    { label: pickup ? "Picked up" : "Delivered", done: delivered, icon: Package },
  ];
  const cancelled = Boolean(order.cancelledAt);

  return (
    <div className="mx-auto grid max-w-[var(--sf-page-width)] gap-10 px-5 py-12 lg:grid-cols-[3fr_2fr]">
      <div className="space-y-8">
        <div>
          <p className="text-sm opacity-60">Order {order.name}</p>
          <h1 className="sf-heading mt-1 text-3xl">{cancelled ? "Your order was cancelled" : `Thank you${firstName ? `, ${firstName}` : ""}!`}</h1>
          {order.confirmationNumber && <p className="mt-2 text-sm opacity-70">Confirmation #{order.confirmationNumber}</p>}
        </div>

        {!cancelled && (
          <ol className="grid grid-cols-3 gap-2 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] p-5">
            {steps.map((s) => {
              const Icon = s.done ? s.icon : Circle;
              return (
                <li key={s.label} className={cn("flex flex-col items-center gap-2 text-center text-sm", !s.done && "opacity-40")}>
                  <Icon className="size-6" />
                  {s.label}
                </li>
              );
            })}
          </ol>
        )}

        {manual && (
          <section className="rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-5">
            <h2 className="font-medium">Payment pending: {manual.formattedGateway}</h2>
            <p className="mt-2 whitespace-pre-line text-sm opacity-80">{provider?.instructions || provider?.additionalDetails || "We'll process your order once payment is received."}</p>
            <p className="mt-2 text-sm">Amount due: {m(order.totalOutstanding)}</p>
          </section>
        )}

        {order.fulfillments.map((f) => (
          <section key={f.id} className="rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] p-5 text-sm">
            <h2 className="font-medium">{pickup ? "Ready for pickup" : "Shipment"}</h2>
            {f.trackingInfo.map((t) => (
              <p key={t.id} className="mt-1 opacity-80">
                {t.company ? `${t.company}: ` : ""}
                {t.url ? (
                  <a href={t.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                    {t.number ?? "Track shipment"}
                  </a>
                ) : (
                  t.number
                )}
              </p>
            ))}
          </section>
        ))}

        <OrderReturns returns={order.returns} lines={order.lineItems} money={m} />

        <section className="grid gap-6 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] p-5 text-sm sm:grid-cols-2">
          <div>
            <h2 className="mb-2 font-medium">Contact</h2>
            <p className="opacity-80">{order.email}</p>
          </div>
          {pickup ? (
            <div>
              <h2 className="mb-2 font-medium">Pickup location</h2>
              <p className="opacity-80">{pickupLocation?.name ?? shipping.title}</p>
              {pickupLocation &&
                [pickupLocation.address1, pickupLocation.address2, [pickupLocation.city, pickupLocation.provinceCode, pickupLocation.zip].filter(Boolean).join(" "), countryName(pickupLocation.countryCode)]
                  .filter((l): l is string => Boolean(l && l.trim()))
                  .map((l) => (
                    <p key={l} className="opacity-80">{l}</p>
                  ))}
              {pickupLocation?.localPickupInstructions && <p className="mt-2 whitespace-pre-line text-xs opacity-60">{pickupLocation.localPickupInstructions}</p>}
            </div>
          ) : (
            <>
              {order.shippingAddress && (
                <div>
                  <h2 className="mb-2 font-medium">Shipping address</h2>
                  {formatAddressLines(order.shippingAddress).map((l) => (
                    <p key={l} className="opacity-80">{l}</p>
                  ))}
                </div>
              )}
              {shipping && (
                <div>
                  <h2 className="mb-2 font-medium">Shipping method</h2>
                  <p className="opacity-80">{shipping.title}</p>
                </div>
              )}
            </>
          )}
          <div>
            <h2 className="mb-2 font-medium">Payment</h2>
            {payments.length === 0 ? (
              <p className="opacity-80">—</p>
            ) : (
              payments.map((t) => (
                <p key={t.id} className="opacity-80">
                  {t.gateway === "gift_card" ? `Gift card ${t.accountNumber ?? ""}`.trim() : t.formattedGateway}
                  {payments.length > 1 && ` · ${m(t.amount)}`}
                  {t.status === "PENDING" && " (pending)"}
                </p>
              ))
            )}
          </div>
        </section>

        <Link href={`${sf.base}/collections/all`} className="sf-button">
          Continue shopping
        </Link>
      </div>

      <aside aria-label="Order summary" className="h-fit space-y-4 rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-6 text-sm">
        <ul className="space-y-3">
          {order.lineItems.map((l) => (
            <li key={l.id} className="flex items-center gap-3">
              <span className="relative size-14 shrink-0 overflow-hidden rounded-[calc(var(--sf-radius)*0.6)] bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {l.imageUrl && <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />}
                <span className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-[var(--sf-text)] text-[10px] text-[var(--sf-bg)]">{l.quantity}</span>
              </span>
              <span className="flex-1">
                {l.title}
                {l.variantTitle && <span className="block text-xs opacity-60">{l.variantTitle}</span>}
              </span>
              <span className="text-right">
                {l.discountedTotal !== l.originalTotal && <s className="block text-xs opacity-50">{m(l.originalTotal)}</s>}
                {m(l.discountedTotal)}
              </span>
            </li>
          ))}
        </ul>
        <dl className="space-y-1.5 border-t border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] pt-4">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{m(order.totalLineItemsPrice)}</dd></div>
          {itemDiscounts > 0 && (
            <div className="flex justify-between"><dt>Discounts</dt><dd>-{m(itemDiscounts)}</dd></div>
          )}
          {(order.requiresShipping || order.shippingLines.length > 0) && (
            <div className="flex justify-between">
              <dt>{pickup ? "Pickup" : "Shipping"}</dt>
              <dd>
                {shippingOriginal > shippingCharged && <s className="mr-1.5 text-xs opacity-50">{m(shippingOriginal)}</s>}
                {shippingCharged === 0 ? "Free" : m(shippingCharged)}
              </dd>
            </div>
          )}
          {!order.taxesIncluded && order.totalTax > 0 && (
            <div className="flex justify-between"><dt>Taxes</dt><dd>{m(order.totalTax)}</dd></div>
          )}
          <div className="flex justify-between pt-2 text-base font-medium"><dt>Total</dt><dd>{m(order.totalPrice)} <span className="text-xs opacity-60">{order.currencyCode}</span></dd></div>
          {order.taxesIncluded && order.totalTax > 0 && <p className="text-right text-xs opacity-60">Including {m(order.totalTax)} in taxes</p>}
          {order.totalRefunded > 0 && (
            <>
              <div className="flex justify-between text-[var(--sf-sale)]"><dt>Refunded</dt><dd>-{m(order.totalRefunded)}</dd></div>
              <div className="flex justify-between font-medium"><dt>Net</dt><dd>{m(order.totalPrice - order.totalRefunded)}</dd></div>
            </>
          )}
        </dl>
      </aside>
    </div>
  );
}, null);
