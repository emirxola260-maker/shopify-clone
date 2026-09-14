/**
 * Abandoned-checkout display helpers (dates, countries and badges come from ../_lib). Pure.
 */

/** Short, human-friendly checkout reference from a cart id (the random tail of the UUID). */
export function checkoutRef(cartId: string): string {
  return `#${cartId.replace(/-/g, "").slice(-8).toUpperCase()}`;
}

export type RecoveryStatus = { label: "Not sent" | "Scheduled" | "Sent" | "Recovered"; tone: "success" | "info" | "neutral" | "warning" };

/** Recovery email status shown for an abandoned checkout. */
export function recoveryStatus(checkout: { recoveryEmailState: string; recoveredAt: Date | null }): RecoveryStatus {
  if (checkout.recoveredAt) return { label: "Recovered", tone: "success" };
  if (checkout.recoveryEmailState === "SENT") return { label: "Sent", tone: "neutral" };
  if (checkout.recoveryEmailState === "SCHEDULED") return { label: "Scheduled", tone: "info" };
  return { label: "Not sent", tone: "warning" };
}
