import { StatusBadge } from "@/components/admin/fields";
import type { DiscountStatus } from "@/lib/schemas/discount";

export function DiscountStatusBadge({ status }: { status: DiscountStatus }) {
  if (status === "ACTIVE") return <StatusBadge tone="success">Active</StatusBadge>;
  if (status === "SCHEDULED") return <StatusBadge tone="info">Scheduled</StatusBadge>;
  return <StatusBadge>Expired</StatusBadge>;
}
