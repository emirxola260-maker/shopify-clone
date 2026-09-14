import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { resolveStorefront } from "@/server/storefront/context";
import { getDraftInvoice } from "@/server/modules/draft-orders";
import { suspended } from "@/components/suspended";
import { formatMoney } from "@/lib/money";
import { CompleteInvoiceButton } from "./complete-invoice";
import { countryName } from "@/lib/countries";

export const metadata: Metadata = { title: "Invoice", robots: { index: false } };

const muted = "border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)]";

/** Buyer-facing invoice for a draft order, reached from the "Send invoice" email. */
export default suspended(async function InvoicePage({ params }: PageProps<"/sf/[mode]/[key]/invoices/[token]">) {
  const { token } = await params;
  const sf = await resolveStorefront(params);
  const invoice = await getDraftInvoice(sf.store.id, token);
  if (!invoice) notFound();

  if (invoice.completed) {
    return (
      <div className="mx-auto max-w-xl px-5 py-24 text-center">
        <CheckCircle2 className="mx-auto size-10 opacity-70" />
        <h1 className="sf-heading mt-4 text-3xl">Your order has been placed</h1>
        <p className="mt-3 opacity-70">
          Invoice {invoice.name} from {sf.store.name} is now an order.
          {invoice.orderStatusToken ? " Its status page shows payment details and delivery updates." : ""}
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {invoice.orderStatusToken && (
            <Link href={`${sf.base}/orders/${invoice.orderStatusToken}`} className="sf-button">
              View order status
            </Link>
          )}
          <Link href={`${sf.base}/`} className="sf-button-secondary">
            Continue shopping
          </Link>
        </div>
      </div>
    );
  }

  const m = (n: number) => formatMoney(n, invoice.currencyCode);
  const { pricing } = invoice;
  const address = invoice.shippingAddress;

  return (
    <div className="mx-auto grid max-w-[var(--sf-page-width)] gap-10 px-5 py-12 lg:grid-cols-[3fr_2fr]">
      <div className="space-y-8">
        <div>
          <p className="text-sm opacity-60">Invoice {invoice.name}</p>
          <h1 className="sf-heading mt-1 text-3xl">Your order from {sf.store.name}</h1>
          <p className="mt-2 text-sm opacity-70">Review the items below and complete your order.</p>
        </div>

        <section className={`grid gap-6 rounded-[var(--sf-radius)] border ${muted} p-5 text-sm sm:grid-cols-2`}>
          <div>
            <h2 className="mb-2 font-medium">Contact</h2>
            <p className="opacity-80">{invoice.email ?? "—"}</p>
          </div>
          {address && (
            <div>
              <h2 className="mb-2 font-medium">Shipping address</h2>
              {[[address.firstName, address.lastName].filter(Boolean).join(" "), address.company, address.address1, address.address2, [address.city, address.provinceCode, address.zip].filter(Boolean).join(" "), address.countryCode ? countryName(address.countryCode) : null]
                .filter((l) => l && l.trim())
                .map((l) => (
                  <p key={l} className="opacity-80">
                    {l}
                  </p>
                ))}
            </div>
          )}
          {invoice.shipping && (
            <div>
              <h2 className="mb-2 font-medium">Shipping method</h2>
              <p className="opacity-80">{invoice.shipping.title}</p>
            </div>
          )}
          <div>
            <h2 className="mb-2 font-medium">Payment</h2>
            <p className="opacity-80">{invoice.payment?.name ?? "Payment on receipt of the order"}</p>
            {invoice.payment?.instructions && <p className="mt-1 whitespace-pre-line text-xs opacity-60">{invoice.payment.instructions}</p>}
          </div>
        </section>

        <CompleteInvoiceButton token={token} total={m(pricing.totalPrice)} />
        <p className="text-xs opacity-60">Completing the order doesn&apos;t charge you online: {sf.store.name} will confirm your order and how to pay.</p>
      </div>

      <aside className="h-fit space-y-4 rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-6 text-sm" aria-label="Invoice summary">
        <ul className="space-y-3">
          {invoice.lines.map((l) => (
            <li key={l.id} className="flex items-center gap-3">
              <span className="relative size-14 shrink-0 overflow-hidden rounded-[calc(var(--sf-radius)*0.6)] bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {l.imageUrl && <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />}
                <span className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-[var(--sf-text)] text-[10px] text-[var(--sf-bg)]">{l.quantity}</span>
              </span>
              <span className="flex-1">
                {l.title}
                {l.variantTitle && <span className="block text-xs opacity-60">{l.variantTitle}</span>}
              </span>
              <span className="tabular-nums">{m(l.total)}</span>
            </li>
          ))}
        </ul>
        <dl className={`space-y-1.5 border-t ${muted} pt-4`}>
          <div className="flex justify-between">
            <dt>Subtotal</dt>
            <dd className="tabular-nums">{m(pricing.lineItemsTotal)}</dd>
          </div>
          {pricing.discountAmount > 0 && (
            <div className="flex justify-between">
              <dt>Discount{invoice.discount?.title ? ` (${invoice.discount.title})` : ""}</dt>
              <dd className="tabular-nums">-{m(pricing.discountAmount)}</dd>
            </div>
          )}
          {invoice.shipping && (
            <div className="flex justify-between">
              <dt>Shipping</dt>
              <dd className="tabular-nums">{pricing.shippingPrice === 0 ? "Free" : m(pricing.shippingPrice)}</dd>
            </div>
          )}
          {!pricing.taxesIncluded && pricing.totalTax > 0 && (
            <div className="flex justify-between">
              <dt>Taxes</dt>
              <dd className="tabular-nums">{m(pricing.totalTax)}</dd>
            </div>
          )}
          <div className="flex justify-between pt-2 text-base font-medium">
            <dt>Total</dt>
            <dd className="tabular-nums">
              {m(pricing.totalPrice)} <span className="text-xs opacity-60">{invoice.currencyCode}</span>
            </dd>
          </div>
          {pricing.taxesIncluded && pricing.totalTax > 0 && <p className="text-right text-xs opacity-60">Including {m(pricing.totalTax)} in taxes</p>}
        </dl>
      </aside>
    </div>
  );
}, null);
