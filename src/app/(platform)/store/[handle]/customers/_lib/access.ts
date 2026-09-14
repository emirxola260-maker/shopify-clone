import "server-only";
import { AuthError, requireStore } from "@/server/session";

/**
 * Whether the current staff member may change customers. Only decides which controls are shown;
 * every server action re-checks customers:write itself.
 */
export async function customerPermissions(handle: string): Promise<{ canWrite: boolean }> {
  try {
    await requireStore(handle, { customers: ["write"] });
    return { canWrite: true };
  } catch (e) {
    if (e instanceof AuthError) return { canWrite: false };
    throw e;
  }
}
