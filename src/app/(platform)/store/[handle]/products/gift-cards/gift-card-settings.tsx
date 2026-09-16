"use client";

import { useState } from "react";
import { Card } from "@/components/admin/page";
import { Switch } from "@/components/ui/switch";
import { useGiftCardAction } from "./_lib/use-gift-card-action";
import { setGiftCardsAcceptedAction } from "./actions";

/** Store-level switch: whether checkout takes gift cards (Store.giftCardsEnabled). */
export function GiftCardSettingsCard({ handle, accepted, canManage }: { handle: string; accepted: boolean; canManage: boolean }) {
  const { pending, run } = useGiftCardAction();
  // follows the server value; flips at once while the change is saved, back on failure
  const [value, setValue] = useState(accepted);
  const [synced, setSynced] = useState(accepted);
  if (synced !== accepted) {
    setSynced(accepted);
    setValue(accepted);
  }

  const change = (next: boolean) => {
    setValue(next);
    run(() => setGiftCardsAcceptedAction(handle, next), {
      success: next ? "Gift cards are accepted at checkout" : "Gift cards are no longer accepted at checkout",
      onError: () => {
        setValue(!next);
        return false;
      },
    });
  };

  return (
    <Card title="Settings">
      <label className="flex items-start justify-between gap-4 text-[13px]" htmlFor="gift-cards-accepted">
        <span>
          <span className="block font-medium">Accept gift cards at checkout</span>
          <span className="block text-[var(--p-text-subdued)]">
            {value ? "Customers can pay with a gift card in the discount code field at checkout." : "Checkout only takes discount codes. Gift cards keep their balance and work again when you turn this back on."}
          </span>
          {!canManage && <span className="mt-1 block text-xs text-[var(--p-text-subdued)]">Only staff who can manage settings can change this.</span>}
        </span>
        <Switch id="gift-cards-accepted" aria-label="Accept gift cards at checkout" checked={value} disabled={!canManage || pending} onCheckedChange={change} />
      </label>
    </Card>
  );
}
