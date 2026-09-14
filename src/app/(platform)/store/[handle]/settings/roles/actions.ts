"use server";

import { requireStore } from "@/server/session";
import { actorFrom, createCustomRole, deleteCustomRole, updateCustomRole } from "@/server/modules/staff";
import { idSchema, roleFormSchema } from "@/server/modules/staff/schemas";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

/** Role changes need Staff › Manage; Better Auth also refuses permissions the editor doesn't hold. */
async function staffWriter(handle: string) {
  return actorFrom(await requireStore(handle, { staff: ["write"] }));
}

export async function createRoleAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = parseInput(roleFormSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => createCustomRole(await staffWriter(handle), parsed.data));
}

export async function updateRoleAction(handle: string, roleId: string, raw: unknown): Promise<ActionResult<{ name: string }>> {
  const id = parseInput(idSchema, roleId);
  if (!id.ok) return fail("Role not found");
  const parsed = parseInput(roleFormSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => updateCustomRole(await staffWriter(handle), id.data, parsed.data));
}

export async function deleteRoleAction(handle: string, roleId: string): Promise<ActionResult<void>> {
  const id = parseInput(idSchema, roleId);
  if (!id.ok) return fail("Role not found");
  return guarded(async () => deleteCustomRole(await staffWriter(handle), id.data));
}
