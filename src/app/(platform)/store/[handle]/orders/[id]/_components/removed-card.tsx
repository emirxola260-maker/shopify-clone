import { XCircle } from "lucide-react";
import { LineItemList } from "./line-items";
import { ProgressBadge } from "../../_lib/status-badges";
import type { LineView } from "./types";

/** Units taken off the order before they shipped (refunded or cancelled), shown struck through. */
export function RemovedCard({ lines, currency }: { lines: LineView[]; currency: string }) {
  const count = lines.reduce((s, l) => s + (l.struckQuantity ?? 0), 0);
  return (
    <section className="p-card" aria-label={`Removed (${count})`}>
      <header className="flex items-center gap-2 px-4 pt-4 pb-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ProgressBadge tone="neutral" progress="complete">
            Removed
          </ProgressBadge>
          <span>({count})</span>
        </h2>
      </header>
      <div className="px-4 pb-4">
        <LineItemList lines={lines} currency={currency} removed label="Removed items" />
      </div>
    </section>
  );
}

/** Banner above the cards for a cancelled order (reason, date, staff note). */
export function CancelledBanner({ cancelledLabel, reason, note }: { cancelledLabel: string | null; reason: string | null; note: string | null }) {
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-[var(--p-critical)]/30 bg-[var(--p-critical-bg)] px-4 py-3 text-[13px] text-[#8e1f0b]">
      <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>
        <p className="font-semibold">Order cancelled{cancelledLabel ? ` on ${cancelledLabel}` : ""}</p>
        {reason && <p>Reason: {reason}</p>}
        {note && <p className="mt-0.5 break-words whitespace-pre-wrap">Staff note: {note}</p>}
      </div>
    </div>
  );
}
