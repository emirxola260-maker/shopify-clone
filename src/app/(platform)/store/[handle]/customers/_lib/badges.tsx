import { MARKETING_STATE_LABELS, type MarketingState } from "@/lib/customers/format";
import { cn } from "@/lib/utils";

/** Badges of the customer screens (server- and client-safe; Polaris badge colours). */

type Tone = "neutral" | "success" | "info" | "warning" | "critical";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-[#ebebeb] text-[var(--p-text)]",
  success: "bg-[var(--p-success-bg)] text-[#0c5132]",
  info: "bg-[var(--p-info-bg)] text-[#00527c]",
  warning: "bg-[var(--p-warning-bg)] text-[#4f4700]",
  critical: "bg-[var(--p-critical-bg)] text-[#8e1f0b]",
};

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-lg px-2 py-0.5 text-xs font-medium", TONE_CLASS[tone], className)}>{children}</span>;
}

/**
 * REDACTED is not another shade of "not subscribed": it is the one state a merchant can never undo,
 * written only by redactCustomer when a deletion request is honoured, and the row it sits on has no
 * email at all. It reads as a warning so nobody mistakes it for a customer who could opt back in.
 */
const MARKETING_TONE: Record<MarketingState, Tone> = {
  SUBSCRIBED: "success",
  PENDING: "info",
  NOT_SUBSCRIBED: "neutral",
  UNSUBSCRIBED: "neutral",
  REDACTED: "warning",
  INVALID: "critical",
};

/** Email marketing subscription ("Subscribed", "Not subscribed" …). */
export function MarketingBadge({ state }: { state: MarketingState }) {
  return <Badge tone={MARKETING_TONE[state] ?? "neutral"}>{MARKETING_STATE_LABELS[state] ?? state}</Badge>;
}
