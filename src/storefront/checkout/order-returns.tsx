import { returnStatusLabel, type ReturnStatus } from "@/lib/commerce/returns";

/**
 * The return, as the buyer sees it on the order status page: read-only, and never a declined one
 * (the admin decides what to tell them about that). Starting a return is not self-serve in v1.
 */

export type OrderStatusReturn = {
  id: string;
  name: string;
  status: ReturnStatus;
  lineItems: { lineItemId: string; quantity: number; receivedQuantity: number }[];
  refunds: { totalRefunded: number }[];
};

const HEADING: Partial<Record<ReturnStatus, string>> = {
  REQUESTED: "Return requested",
  OPEN: "Return in progress",
  CLOSED: "Return complete",
};

export function OrderReturns({
  returns,
  lines,
  money,
}: {
  returns: OrderStatusReturn[];
  lines: { id: string; title: string; variantTitle: string | null }[];
  money: (amount: number) => string;
}) {
  if (!returns.length) return null;
  return (
    <>
      {returns.map((r) => {
        const refunded = r.refunds.reduce((s, f) => s + f.totalRefunded, 0);
        const received = r.lineItems.reduce((s, l) => s + l.receivedQuantity, 0);
        return (
          <section key={r.id} aria-label={`Return ${r.name}`} className="rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] p-5 text-sm">
            <h2 className="font-medium">{HEADING[r.status] ?? returnStatusLabel(r.status)}</h2>
            <ul className="mt-2 space-y-1 opacity-80">
              {r.lineItems.map((l) => {
                const line = lines.find((x) => x.id === l.lineItemId);
                return (
                  <li key={l.lineItemId}>
                    {line?.title ?? "Item"}
                    {line?.variantTitle ? ` (${line.variantTitle})` : ""} × {l.quantity}
                    {l.receivedQuantity > 0 && l.receivedQuantity < l.quantity ? ` — ${l.receivedQuantity} received` : ""}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 opacity-70">
              {r.status === "REQUESTED"
                ? "We're reviewing your request and will be in touch."
                : r.status === "CLOSED"
                  ? received > 0
                    ? "We've received these items."
                    : "This return has been closed."
                  : "Send the items back and we'll let you know when they arrive."}
              {refunded > 0 ? ` We've refunded ${money(refunded)}.` : ""}
            </p>
          </section>
        );
      })}
    </>
  );
}
