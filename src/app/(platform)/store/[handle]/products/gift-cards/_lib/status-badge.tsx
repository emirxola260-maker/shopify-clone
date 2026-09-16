import { StatusBadge } from "@/components/admin/fields";
import { GIFT_CARD_STATE_LABELS, type GiftCardState } from "./format";

const TONES = { active: "success", deactivated: "critical", expired: "warning", empty: "neutral" } as const;

/** The one status badge of a gift card, on the index and the card page. */
export function GiftCardStatusBadge({ state }: { state: GiftCardState }) {
  return <StatusBadge tone={TONES[state]}>{GIFT_CARD_STATE_LABELS[state]}</StatusBadge>;
}
