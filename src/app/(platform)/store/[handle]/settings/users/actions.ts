"use server";

import { requireStore } from "@/server/session";
import { actorFrom, cancelInvitation, changeMemberRole, inviteStaff, removeMember, resendInvitation } from "@/server/modules/staff";
import { idSchema, inviteSchema, roleChoiceSchema } from "@/server/modules/staff/schemas";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

/** Every staff action needs Staff › Manage; Better Auth re-checks its own member/invitation permissions. */
async function staffWriter(handle: string) {
  return actorFrom(await requireStore(handle, { staff: ["write"] }));
}

export async function inviteStaffAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = parseInput(inviteSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => inviteStaff(await staffWriter(handle), parsed.data));
}

export async function resendInvitationAction(handle: string, invitationId: string): Promise<ActionResult<{ id: string }>> {
  const id = parseInput(idSchema, invitationId);
  if (!id.ok) return fail("Invitation not found");
  return guarded(async () => resendInvitation(await staffWriter(handle), id.data));
}

export async function cancelInvitationAction(handle: string, invitationId: string): Promise<ActionResult<void>> {
  const id = parseInput(idSchema, invitationId);
  if (!id.ok) return fail("Invitation not found");
  return guarded(async () => cancelInvitation(await staffWriter(handle), id.data));
}

export async function changeMemberRoleAction(handle: string, memberId: string, role: string): Promise<ActionResult<{ changed: boolean }>> {
  const id = parseInput(idSchema, memberId);
  if (!id.ok) return fail("Staff member not found");
  const parsedRole = parseInput(roleChoiceSchema, role);
  if (!parsedRole.ok) return fail("Choose a role", parsedRole.fieldErrors);
  return guarded(async () => changeMemberRole(await staffWriter(handle), id.data, parsedRole.data));
}

export async function removeMemberAction(handle: string, memberId: string): Promise<ActionResult<{ removedSelf: boolean }>> {
  const id = parseInput(idSchema, memberId);
  if (!id.ok) return fail("Staff member not found");
  return guarded(async () => removeMember(await staffWriter(handle), id.data));
}
