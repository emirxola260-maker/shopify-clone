import { StatusBadge } from "@/components/admin/fields";
import { transferStatusLabel, type TransferStatus } from "@/lib/commerce/transfers";

/**
 * The one status badge of a transfer, on the list and the transfer page. Deliberately built on
 * StatusBadge from @/components/admin/fields rather than on orders/_lib/status-badges.tsx: a
 * Products screen should not reach into the orders area to draw a badge.
 */
const TONES = {
  DRAFT: "neutral",
  PENDING: "info",
  IN_TRANSIT: "warning",
  PARTIALLY_RECEIVED: "warning",
  COMPLETED: "success",
  CANCELLED: "critical",
} as const satisfies Record<TransferStatus, "neutral" | "info" | "success" | "warning" | "critical">;

export function TransferStatusBadge({ status }: { status: TransferStatus }) {
  return <StatusBadge tone={TONES[status]}>{transferStatusLabel(status)}</StatusBadge>;
}
