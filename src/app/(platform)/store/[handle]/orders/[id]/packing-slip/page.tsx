import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireStoreOrRedirect } from "@/server/session";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { formatAddressLines } from "@/server/modules/orders/core";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { countryName, dateLabel } from "../../_lib/format";
import { PrintButton, PrintMode } from "./print-controls";

export const metadata = { title: "Packing slip" };

/* Printing: keep only the slip (the flag is set by <PrintMode> while this page is visible). */
const PRINT_CSS = `
@media print {
  @page { margin: 14mm; }
  html[data-packing-slip], html[data-packing-slip] body { background: #fff !important; }
  html[data-packing-slip] body header, html[data-packing-slip] body aside, html[data-packing-slip] [data-sonner-toaster] { display: none !important; }
  html[data-packing-slip] body .h-screen { height: auto !important; display: block !important; }
  html[data-packing-slip] body main { overflow: visible !important; }
}`;

export default suspended(async function PackingSlipPage({ params }: PageProps<"/store/[handle]/orders/[id]/packing-slip">) {
  const { handle, id } = await params;
  const { store } = await requireStoreOrRedirect(handle, { orders: ["read"] });
  const detail = await getOrderDetail(store.id, id);
  if (!detail) notFound();
  const { order } = detail;

  const storeAddress = [
    store.address1,
    store.address2,
    [store.city, store.provinceCode, store.zip].filter(Boolean).join(" "),
    countryName(store.countryCode),
    store.phone,
  ].filter((x): x is string => Boolean(x && x.trim()));
  const shipTo = formatAddressLines(order.shippingAddress);
  const billTo = formatAddressLines(order.billingAddress);
  // what goes in the box: every unit still on the order (refunded/cancelled units are gone)
  const items = order.lineItems.filter((l) => l.currentQuantity > 0);
  const units = items.reduce((s, l) => s + l.currentQuantity, 0);
  const shippingMethod = order.shippingLines[0]?.title ?? null;
  const orderHref = `/store/${handle}/orders/${order.id}`;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 print:max-w-none print:p-0">
      <style>{PRINT_CSS}</style>
      <PrintMode />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2">
          <Link href={orderHref} className="grid size-7 place-items-center rounded-md hover:bg-[var(--p-surface-hover)]" aria-label="Back to order">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
          <h1 className="text-xl font-semibold tracking-tight">Packing slip</h1>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link href={orderHref}>Back to order</Link>
          </Button>
          <PrintButton />
        </div>
      </div>

      <article aria-label={`Packing slip for order ${order.name}`} className="rounded-xl bg-white p-8 text-[13px] text-black shadow-[var(--p-shadow-card)] print:rounded-none print:p-0 print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-6 border-b border-black/15 pb-5">
          <div>
            <p className="text-lg font-semibold">{store.name}</p>
            <address className="mt-1 text-black/70 not-italic">
              {storeAddress.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </address>
          </div>
          <dl className="text-right">
            <div>
              <dt className="sr-only">Order</dt>
              <dd className="text-lg font-semibold">Order {order.name}</dd>
            </div>
            <div className="text-black/70">
              <dt className="inline">Date: </dt>
              <dd className="inline">{dateLabel(order.processedAt, store.ianaTimezone)}</dd>
            </div>
            {shippingMethod && (
              <div className="text-black/70">
                <dt className="inline">Shipping: </dt>
                <dd className="inline">{shippingMethod}</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="grid gap-6 border-b border-black/15 py-5 sm:grid-cols-2 print:grid-cols-2">
          <div>
            <h2 className="mb-1 text-xs font-semibold tracking-wide text-black/60 uppercase">Ship to</h2>
            {shipTo.length ? (
              <address className="not-italic" aria-label="Ship to">
                {shipTo.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </address>
            ) : (
              <p className="text-black/60">{order.requiresShipping ? "No shipping address" : "No shipping required"}</p>
            )}
          </div>
          <div>
            <h2 className="mb-1 text-xs font-semibold tracking-wide text-black/60 uppercase">Bill to</h2>
            {billTo.length ? (
              <address className="not-italic">
                {billTo.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </address>
            ) : (
              <p className="text-black/60">No billing address</p>
            )}
          </div>
        </div>

        <div className="py-5">
          <table className="w-full" aria-label="Items">
            <thead>
              <tr className="border-b border-black/15 text-left text-xs tracking-wide text-black/60 uppercase">
                <th scope="col" className="pb-2 font-semibold">
                  Item
                </th>
                <th scope="col" className="pb-2 text-right font-semibold">
                  Quantity
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.id} className="border-b border-black/10 align-top break-inside-avoid">
                  <td className="py-2 pr-4">
                    <div className="font-medium">{l.title}</div>
                    {l.variantTitle && <div className="text-black/70">{l.variantTitle}</div>}
                    {l.sku && <div className="text-xs text-black/60">SKU: {l.sku}</div>}
                  </td>
                  <td className="py-2 text-right tabular-nums">{l.currentQuantity}</td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={2} className="py-4 text-center text-black/60">
                    {order.cancelledAt ? "This order was cancelled; there's nothing to pack." : "There are no items to pack."}
                  </td>
                </tr>
              )}
            </tbody>
            {items.length > 0 && (
              <tfoot>
                <tr>
                  <td className="pt-2 text-right text-black/60">Total items</td>
                  <td className="pt-2 text-right font-semibold tabular-nums">{units}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {order.note && (
          <div className="border-t border-black/15 pt-4">
            <h2 className="mb-1 text-xs font-semibold tracking-wide text-black/60 uppercase">Notes</h2>
            <p className="break-words whitespace-pre-wrap">{order.note}</p>
          </div>
        )}

        <p className="mt-8 text-center text-black/70">Thank you for shopping with {store.name}!</p>
      </article>
    </div>
  );
});
