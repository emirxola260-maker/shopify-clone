import Link from "next/link";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import type { UnfinishedEditView } from "./types";

/**
 * Banner for an edit of this order that no save ever finished.
 *
 * It exists because the edit's id — the only thing that can finish that edit instead of starting a
 * second one — lived in the edit screen's memory and went with the tab. The items the first
 * transaction committed are on the order already, so a merchant who starts again adds them twice.
 * "Resume the edit" hands the screen its id back through `?edit=`, and the screen then prices and
 * writes only the half that is missing.
 */
export function UnfinishedEditBanner({ edit, currency }: { edit: UnfinishedEditView; currency: string }) {
  const added = edit.additions.map((a) => `${a.quantity} × ${a.name}`).join(", ");
  const they = edit.additions.length === 1 ? "it" : "them";
  return (
    <div role="status" aria-label="Unfinished edit" className="flex flex-wrap items-start gap-3 rounded-xl bg-[var(--p-warning-bg)] px-4 py-3 text-[13px] text-[#4f4700]">
      <History className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-semibold">An edit started on {edit.startedLabel} was never finished</p>
        <p>
          {/*
            What it put on the order, as the order stands now — not as its first transaction left
            it. A later edit is free to remove and refund the very line this one added (the edit
            screen's notice about that is advice, not a lock), and a banner that kept reciting the
            original quantities would be telling the merchant an item is on the order that is not.
          */}
          {added
            ? `${added} ${edit.additions.length === 1 ? "is" : "are"} already on this order${edit.addedTotal > 0 ? `, and ${formatMoney(edit.addedTotal, currency)} of what the customer owes is for ${they}` : ""}.`
            : edit.additionsRemovedSince
              ? "What it added has since been taken back off the order."
              : "It never got as far as putting anything on the order."}{" "}
          {edit.refunded
            ? "The money for what it took off has gone back already, so finishing it only records what happened."
            : "Nothing has come off the order yet. Resume the edit to choose what comes off and finish it — or finish it as it stands."}
        </p>
      </div>
      <Button asChild variant="outline" size="sm" className="shrink-0">
        <Link href={edit.resumeHref}>Resume the edit</Link>
      </Button>
    </div>
  );
}
