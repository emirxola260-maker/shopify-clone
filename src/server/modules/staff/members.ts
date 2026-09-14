import "server-only";
import { headers } from "next/headers";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { getCustomRoleRecords } from "./access";
import { callAuth } from "./auth-errors";
import { assertAssignableRole, ownerCount, recordStaffEvent, type StaffActor } from "./context";
import { canManageRole, isOwnerRole, rolesLabel, splitRoles } from "./roles";

export type StaffMemberRow = {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  roles: string[];
  isOwner: boolean;
  joinedAt: Date;
  /** Latest Better Auth session of the user (a session is created at every login). */
  lastLoginAt: Date | null;
  profile: { firstName: string | null; lastName: string | null; phone: string | null; active: boolean; isShopOwner: boolean } | null;
};

/** Staff of a store with their account, role, last login and staff profile. */
export async function listStaffMembers(organizationId: string): Promise<StaffMemberRow[]> {
  const members = await db.member.findMany({
    where: { organizationId },
    include: {
      user: { select: { id: true, name: true, email: true } },
      staffProfile: { select: { firstName: true, lastName: true, phone: true, active: true, isShopOwner: true, lastSeenAt: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const logins = members.length
    ? await db.session.groupBy({ by: ["userId"], where: { userId: { in: members.map((m) => m.userId) } }, _max: { createdAt: true } })
    : [];
  const lastLogin = new Map(logins.map((l) => [l.userId, l._max.createdAt]));
  return members.map((m) => {
    const profile = m.staffProfile;
    const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || m.user.name;
    const sessionLogin = lastLogin.get(m.userId) ?? null;
    const seen = profile?.lastSeenAt ?? null;
    return {
      id: m.id,
      userId: m.userId,
      name,
      email: m.user.email,
      role: m.role,
      roles: splitRoles(m.role),
      isOwner: isOwnerRole(m.role),
      joinedAt: m.createdAt,
      lastLoginAt: sessionLogin && seen ? (sessionLogin > seen ? sessionLogin : seen) : (sessionLogin ?? seen),
      profile: profile ? { firstName: profile.firstName, lastName: profile.lastName, phone: profile.phone, active: profile.active, isShopOwner: profile.isShopOwner } : null,
    };
  });
}

async function findMember(organizationId: string, memberId: string) {
  const member = await db.member.findFirst({ where: { id: memberId, organizationId }, include: { user: { select: { name: true, email: true } } } });
  if (!member) throw new UserError("Staff member not found. They may have been removed already.");
  return member;
}

/**
 * Give a staff member another role. Owners stay protected: only owners change an owner's role
 * or make someone an owner, and the last owner can't demote themselves. Non-owners only manage
 * colleagues whose permissions they hold, and only hand out roles within their own permissions.
 */
export async function changeMemberRole(actor: StaffActor, memberId: string, role: string): Promise<{ changed: boolean }> {
  const target = await findMember(actor.organizationId, memberId);
  const targetIsOwner = isOwnerRole(target.role);
  if (targetIsOwner && !isOwnerRole(actor.role)) throw new UserError("Only a store owner can change an owner's role.");
  if (!canManageRole(actor.role, target.role, await getCustomRoleRecords(actor.organizationId))) {
    throw new UserError(`You can't change ${target.user.name}'s role: they have permissions you don't have.`);
  }
  if (targetIsOwner && !isOwnerRole(role) && (await ownerCount(actor.organizationId)) <= 1) {
    throw new UserError(
      target.id === actor.memberId
        ? "You're the only owner of this store. Make someone else an owner before changing your own role."
        : "A store needs at least one owner. Make someone else an owner first.",
    );
  }
  await assertAssignableRole(actor, role);
  if (target.role === role) return { changed: false };

  await callAuth(async () =>
    auth.api.updateMemberRole({
      headers: await headers(),
      body: { memberId: target.id, role, organizationId: actor.organizationId },
    }),
  );
  await recordStaffEvent(actor, "staff_role_changed", `${actor.name} changed the role of ${target.user.name} (${target.user.email}) from ${rolesLabel(target.role)} to ${rolesLabel(role)}`);
  return { changed: true };
}

/** Remove someone from the store. The last owner can never be removed. */
export async function removeMember(actor: StaffActor, memberId: string): Promise<{ removedSelf: boolean }> {
  const target = await findMember(actor.organizationId, memberId);
  const removingSelf = target.id === actor.memberId;
  if (isOwnerRole(target.role)) {
    if (!isOwnerRole(actor.role)) throw new UserError("Only a store owner can remove another owner.");
    if ((await ownerCount(actor.organizationId)) <= 1) throw new UserError("A store needs at least one owner. Make someone else an owner first.");
  } else if (!removingSelf && !canManageRole(actor.role, target.role, await getCustomRoleRecords(actor.organizationId))) {
    throw new UserError(`You can't remove ${target.user.name}: they have permissions you don't have.`);
  }

  await callAuth(async () =>
    auth.api.removeMember({
      headers: await headers(),
      body: { memberIdOrEmail: target.id, organizationId: actor.organizationId },
    }),
  );
  await recordStaffEvent(
    actor,
    removingSelf ? "staff_left" : "staff_removed",
    removingSelf ? `${actor.name} left the store` : `${actor.name} removed ${target.user.name} (${target.user.email}) from the store`,
  );
  return { removedSelf: removingSelf };
}
