import "server-only";
import { headers } from "next/headers";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { callAuth } from "./auth-errors";
import { recordStaffEvent, type StaffActor } from "./context";
import { fromAuthPermission, isEmptyMatrix, normalizeMatrix, normalizeRoleName, roleLabel, splitRoles, summarizeMatrix, toAuthPermission, type PermissionMatrix } from "./roles";

export type CustomRoleRow = {
  id: string;
  name: string;
  label: string;
  permissions: PermissionMatrix;
  memberCount: number;
  pendingInvitationCount: number;
  createdAt: Date;
};

export type RoleInput = { name: string; permissions: PermissionMatrix };

/** Custom roles of the store through Better Auth's dynamic access control, with who uses them. */
export async function listCustomRoles(organizationId: string): Promise<CustomRoleRow[]> {
  const roles = await callAuth(async () => auth.api.listOrgRoles({ headers: await headers(), query: { organizationId } }));
  const [members, invitations] = await Promise.all([
    db.member.findMany({ where: { organizationId }, select: { role: true } }),
    db.invitation.findMany({ where: { organizationId, status: "pending" }, select: { role: true } }),
  ]);
  const uses = (list: { role: string | null }[], name: string) => list.filter((r) => splitRoles(r.role).includes(name)).length;
  return roles
    .map((r) => ({
      id: r.id,
      name: r.role,
      label: roleLabel(r.role),
      permissions: fromAuthPermission(r.permission),
      memberCount: uses(members, r.role),
      pendingInvitationCount: uses(invitations, r.role),
      createdAt: new Date(r.createdAt),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function prepare(input: RoleInput): { name: string; permissions: PermissionMatrix } {
  const name = normalizeRoleName(input.name);
  if (!name.ok) throw new UserError(name.error);
  const permissions = normalizeMatrix(input.permissions);
  if (isEmptyMatrix(permissions)) throw new UserError("Choose at least one permission for this role.");
  return { name: name.name, permissions };
}

/** Better Auth refuses permissions the creator doesn't hold and names already taken. */
export async function createCustomRole(actor: StaffActor, input: RoleInput): Promise<{ id: string; name: string }> {
  const { name, permissions } = prepare(input);
  const result = await callAuth(async () =>
    auth.api.createOrgRole({
      headers: await headers(),
      body: { organizationId: actor.organizationId, role: name, permission: toAuthPermission(permissions) },
    }),
  );
  await recordStaffEvent(actor, "role_created", `${actor.name} created the ${roleLabel(name)} role (${summarizeMatrix(permissions)})`);
  return { id: result.roleData.id, name };
}

async function findRole(organizationId: string, roleId: string) {
  const role = await db.organizationRole.findFirst({ where: { id: roleId, organizationId } });
  if (!role) throw new UserError("That role no longer exists. Reload the page to see the latest roles.");
  return role;
}

/** Replace `from` with `to` in a comma-separated role field. */
function renameInRoleField(field: string, from: string, to: string): string {
  return field
    .split(",")
    .map((r) => (r.trim() === from ? to : r))
    .join(",");
}

/**
 * Update a custom role. Members and pending invitations reference roles by name, so a rename is
 * carried over to them; permission changes apply to everyone with the role on their next request.
 */
export async function updateCustomRole(actor: StaffActor, roleId: string, input: RoleInput): Promise<{ name: string }> {
  const existing = await findRole(actor.organizationId, roleId);
  const { name, permissions } = prepare(input);
  const renamed = name !== existing.role;
  await callAuth(async () =>
    auth.api.updateOrgRole({
      headers: await headers(),
      body: {
        organizationId: actor.organizationId,
        roleId: existing.id,
        data: { permission: toAuthPermission(permissions), ...(renamed ? { roleName: name } : {}) },
      },
    }),
  );
  if (renamed) {
    const [members, invitations] = await Promise.all([
      db.member.findMany({ where: { organizationId: actor.organizationId, role: { contains: existing.role } }, select: { id: true, role: true } }),
      db.invitation.findMany({ where: { organizationId: actor.organizationId, status: "pending", role: { contains: existing.role } }, select: { id: true, role: true } }),
    ]);
    await db.$transaction([
      ...members
        .filter((m) => splitRoles(m.role).includes(existing.role))
        .map((m) => db.member.update({ where: { id: m.id }, data: { role: renameInRoleField(m.role, existing.role, name) } })),
      ...invitations
        .filter((i) => splitRoles(i.role).includes(existing.role))
        .map((i) => db.invitation.update({ where: { id: i.id }, data: { role: renameInRoleField(i.role ?? "", existing.role, name) } })),
    ]);
  }
  await recordStaffEvent(
    actor,
    "role_updated",
    renamed
      ? `${actor.name} renamed the ${roleLabel(existing.role)} role to ${roleLabel(name)} (${summarizeMatrix(permissions)})`
      : `${actor.name} updated the ${roleLabel(name)} role (${summarizeMatrix(permissions)})`,
  );
  return { name };
}

/** Delete a custom role nobody uses: Better Auth refuses roles held by members, and pending invitations must go first. */
export async function deleteCustomRole(actor: StaffActor, roleId: string): Promise<void> {
  const existing = await findRole(actor.organizationId, roleId);
  const invitations = await db.invitation.findMany({ where: { organizationId: actor.organizationId, status: "pending", role: { contains: existing.role } }, select: { role: true } });
  if (invitations.some((i) => splitRoles(i.role).includes(existing.role))) {
    throw new UserError("Pending invitations use this role. Cancel them, or wait until they're answered, before deleting it.");
  }
  await callAuth(async () => auth.api.deleteOrgRole({ headers: await headers(), body: { organizationId: actor.organizationId, roleId: existing.id } }));
  await recordStaffEvent(actor, "role_deleted", `${actor.name} deleted the ${roleLabel(existing.role)} role`);
}
