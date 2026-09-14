"use server";

import { acceptInvitation, declineInvitation } from "@/server/modules/staff";
import { idSchema } from "@/server/modules/staff/schemas";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

/**
 * The invitee's answer. No store permission applies (they aren't staff yet): Better Auth only
 * lets the signed-in account whose email received the invitation accept or decline it.
 */
export async function acceptInvitationAction(invitationId: string): Promise<ActionResult<{ handle: string }>> {
  const id = parseInput(idSchema, invitationId);
  if (!id.ok) return fail("This invitation is no longer valid.");
  return guarded(() => acceptInvitation(id.data));
}

export async function declineInvitationAction(invitationId: string): Promise<ActionResult<void>> {
  const id = parseInput(idSchema, invitationId);
  if (!id.ok) return fail("This invitation is no longer valid.");
  return guarded(() => declineInvitation(id.data));
}
