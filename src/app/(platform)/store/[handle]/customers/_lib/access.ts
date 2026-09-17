import "server-only";
import { storeAllows } from "@/server/session";

/**
 * Whether the current staff member may change customers. Only decides which controls are shown;
 * every server action re-checks customers:write itself.
 */
export async function customerPermissions(handle: string): Promise<{ canWrite: boolean }> {
  return { canWrite: await storeAllows(handle, { customers: ["write"] }) };
}
