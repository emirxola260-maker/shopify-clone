import "server-only";
import { AuthError, requireStore } from "@/server/session";

/**
 * What the current staff member may do on the campaign screens.
 *
 * Campaigns ride on the `customers` resource rather than a `marketing` statement of their own: a
 * campaign's audience, its recipient list and its unsubscribes are all customer data, and someone
 * who cannot open the Customers screen should not be able to mail everyone on it. The cost, written
 * down in Appendix T, is that anyone who can edit customers can mail all of them — a dedicated
 * statement would leave every existing custom OrganizationRole row without it, which is why it is
 * deferred rather than added here.
 *
 * The list and the report are read-gated; every action is a write and re-checks on the server, so
 * this only decides what is drawn. Same helper the transfers and gift card screens use.
 */
export async function campaignPermissions(handle: string): Promise<{ canWrite: boolean }> {
  try {
    await requireStore(handle, { customers: ["write"] });
    return { canWrite: true };
  } catch (e) {
    if (e instanceof AuthError) return { canWrite: false };
    throw e;
  }
}
