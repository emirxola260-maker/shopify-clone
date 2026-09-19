import Link from "next/link";
import { CalendarClock, MapPin, PauseCircle, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fulfillmentStatusLabel } from "@/lib/commerce/order-status";
import { FulfillmentStatusBadge, fulfillmentOrderBadgeStatus } from "../../_lib/status-badges";
import { HoldFulfillmentButton, ReleaseHoldButton } from "./fulfillment-holds";
import { LineItemList } from "./line-items";
import { MoveFulfillmentButton } from "./move-fulfillment";
import type { FulfillmentOrderCardView } from "./order-view";

/** One open / on-hold / scheduled fulfillment order with its remaining items and the Fulfill action. */
export function FulfillmentOrderCard({ handle, orderId, fo, currency, canWrite, cancelled }: { handle: string; orderId: string; fo: FulfillmentOrderCardView; currency: string; canWrite: boolean; cancelled: boolean }) {
  const onHold = fo.status === "ON_HOLD";
  const scheduled = fo.status === "SCHEDULED";
  const badgeStatus = fulfillmentOrderBadgeStatus(fo.status);
  const label = fulfillmentStatusLabel(badgeStatus);
  const pickup = fo.deliveryMethod === "PICK_UP";
  const actionLabel = pickup ? "Mark as ready for pickup" : "Fulfill items";
  const blocked = onHold || scheduled || cancelled || !canWrite;

  return (
    <section className="p-card" aria-label={`${label} (${fo.itemCount})`}>
      <header className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <FulfillmentStatusBadge status={badgeStatus} />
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
              {fo.deliveryMethodLabel}
            </span>
          </p>
          {onHold &&
            fo.holds.map((h) => (
              <p key={h.id} className="flex flex-wrap items-center gap-2 text-[#4f4700]">
                <PauseCircle className="size-4 shrink-0" aria-hidden />
                <span>
                  On hold: {h.reason}
                  {h.notes ? ` (${h.notes})` : ""}
                  {/* the payment hold is the payment's to release, so the card points at the control that does it */}
                  {h.releasedByPayment ? " — released when the order is marked as paid" : ""}
                </span>
                {canWrite && !cancelled && !h.releasedByPayment && <ReleaseHoldButton handle={handle} hold={h} />}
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
            {/* re-routing is per shipment too, and only offered while there is somewhere to move to */}
            <MoveFulfillmentButton handle={handle} fulfillmentOrderId={fo.id} currentLocationName={fo.locationName} targets={fo.moveTargets} />
            {/* holding is per shipment: this one waits while the order's other shipments carry on */}
            <HoldFulfillmentButton handle={handle} fulfillmentOrderId={fo.id} held={onHold} />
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
