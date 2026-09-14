import "server-only";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { getCustomRoleRecords } from "./access";
import { isBuiltInRole, isOwnerRole, missingPermissions, resolvePermissions, roleLabel, type CustomRoleRecord } from "./roles";

/** The signed-in staff member acting on a store (from requireStore). */
export type StaffActor = {
  storeId: string;
  organizationId: string;
  userId: string;
  memberId: string;
  name: string;
  role: string;
};

export function actorFrom(ctx: { store: { id: string }; organization: { id: string }; session: { user: { id: string; name: string } }; member: { id: string; role: string } }): StaffActor {
  return {
    storeId: ctx.store.id,
    organizationId: ctx.organization.id,
    userId: ctx.session.user.id,
    memberId: ctx.member.id,
    name: ctx.session.user.name,
    role: ctx.member.role,
  };
}

/** Staff changes go to the store activity log (subject: the store itself). */
export async function recordStaffEvent(actor: Pick<StaffActor, "storeId" | "userId">, action: string, message: string) {
  await db.event.create({
    data: { storeId: actor.storeId, subjectType: "STORE", subjectId: actor.storeId, action, message, userId: actor.userId, attributeToUser: true },
  });
}

/**
 * A role that can be given to staff in this store: a built-in role or one of its custom roles.
 * Non-owners can only hand out roles whose permissions they hold themselves, so nobody raises
 * their own (or a colleague's) access past what they have. Only owners grant the owner role.
 */
export async function assertAssignableRole(actor: StaffActor, role: string): Promise<void> {
  const custom: CustomRoleRecord[] = await getCustomRoleRecords(actor.organizationId);
  if (!isBuiltInRole(role) && !custom.some((c) => c.role === role)) throw new UserError("That role no longer exists. Reload the page and choose another one.");
  if (isOwnerRole(actor.role)) return;
  if (isOwnerRole(role)) throw new UserError("Only a store owner can make someone an owner.");
  const missing = missingPermissions(resolvePermissions(role, custom), resolvePermissions(actor.role, custom));
  if (missing.length) throw new UserError(`You can't give the ${roleLabel(role)} role: it has permissions you don't have.`);
}

export async function ownerCount(organizationId: string): Promise<number> {
  const members = await db.member.findMany({ where: { organizationId }, select: { role: true } });
  return members.filter((m) => isOwnerRole(m.role)).length;
}
