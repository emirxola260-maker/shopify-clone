import "server-only";
import { storeAllows } from "@/server/session";

/**
 * What the current staff member may do on the orders screens. Only decides which controls are
 * shown; every server action re-checks its own permission.
 */
export async function orderPermissions(handle: string): Promise<{ canWrite: boolean; canRefund: boolean }> {
  const [canWrite, canRefund] = await Promise.all([storeAllows(handle, { orders: ["write"] }), storeAllows(handle, { orders: ["refund"] })]);
  return { canWrite, canRefund };
}
