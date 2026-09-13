import Link from "next/link";
import { CalendarClock, MapPin, PauseCircle, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LineItemList } from "./line-items";
import { ProgressBadge } from "./status-badges";
import type { FulfillmentOrderView } from "./types";

const DELIVERY: Record<FulfillmentOrderView["deliveryMethod"], string> = { SHIPPING: "Shipping", PICK_UP: "Local pickup", LOCAL: "Local delivery", NONE: "No delivery required" };

/** One open / on-hold / scheduled fulfillment order with its remaining items and the Fulfill action. */
export function FulfillmentOrderCard({ handle, orderId, fo, currency, canWrite, cancelled }: { handle: string; orderId: string; fo: FulfillmentOrderView; currency: string; canWrite: boolean; cancelled: boolean }) {
  const onHold = fo.status === "ON_HOLD";
  const scheduled = fo.status === "SCHEDULED";
  const label = onHold ? "On hold" : scheduled ? "Scheduled" : "Unfulfilled";
  const pickup = fo.deliveryMethod === "PICK_UP";
  const actionLabel = pickup ? "Mark as ready for pickup" : "Fulfill items";
  const blocked = onHold || scheduled || cancelled || !canWrite;

  return (
    <section className="p-card" aria-label={`${label} (${fo.itemCount})`}>
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ProgressBadge tone={onHold ? "warning" : scheduled ? "info" : "warning"} progress="incomplete">
            {label}
          </ProgressBadge>
          <span>({fo.itemCount})</span>
        </h2>
      </header>
      <div className="px-4 pb-4">
        <div className="mb-3 space-y-1.5 rounded-lg border border-[var(--p-border)] px-3 py-2 text-[13px]">
          <p className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
            <span>
              <span className="text-[var(--p-text-subdued)]">Location: </span>
              {fo.locationName}
            </span>
          </p>
          <p className="flex items-center gap-2">
            <Truck className="size-4 shrink-0 text-[var(--p-text-subdued)]" aria-hidden />
            <span>
              <span className="text-[var(--p-text-subdued)]">Delivery method: </span>
              {fo.deliveryMethodName ? `${DELIVERY[fo.deliveryMethod]} · ${fo.deliveryMethodName}` : DELIVERY[fo.deliveryMethod]}
            </span>
          </p>
          {onHold &&
            fo.holds.map((h, i) => (
              <p key={i} className="flex items-start gap-2 text-[#4f4700]">
                <PauseCircle className="mt-px size-4 shrink-0" aria-hidden />
                <span>
                  On hold: {h.reason}
                  {h.notes ? ` (${h.notes})` : ""}
                </span>
              </p>
            ))}
          {scheduled && fo.fulfillAtLabel && (
            <p className="flex items-center gap-2 text-[#00527c]">
              <CalendarClock className="size-4 shrink-0" aria-hidden />
              <span>Scheduled to fulfill on {fo.fulfillAtLabel}</span>
            </p>
          )}
        </div>

        <LineItemList lines={fo.lines} currency={currency} label={`${label} items`} />

        {!cancelled && canWrite && (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-3 border-t border-[var(--p-border)] pt-3">
            {onHold && <span className="text-xs text-[var(--p-text-subdued)]">Items can be fulfilled once the hold is released</span>}
            {scheduled && <span className="text-xs text-[var(--p-text-subdued)]">Items can be fulfilled on the scheduled date</span>}
            {blocked ? (
              <Button type="button" disabled>
                {actionLabel}
              </Button>
            ) : (
              <Button asChild>
                <Link href={`/store/${handle}/orders/${orderId}/fulfill?fo=${encodeURIComponent(fo.id)}`}>{actionLabel}</Link>
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
