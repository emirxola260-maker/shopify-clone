import "server-only";
import { AuthError, requireStore } from "@/server/session";

/**
 * What the current staff member may do on the orders screens. Only decides which controls are
 * shown; every server action re-checks its own permission.
 */
export async function orderPermissions(handle: string): Promise<{ canWrite: boolean; canRefund: boolean }> {
  const allowed = async (actions: ("write" | "refund")[]) => {
    try {
      await requireStore(handle, { orders: actions });
      return true;
    } catch (e) {
      if (e instanceof AuthError) return false;
      throw e;
    }
  };
  const [canWrite, canRefund] = await Promise.all([allowed(["write"]), allowed(["refund"])]);
  return { canWrite, canRefund };
}
