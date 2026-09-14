import Link from "next/link";
import { requireStoreOrRedirect } from "@/server/session";
import { actorFrom, getCustomRoleRecords, getMemberPermissions, listPendingInvitations, listStaffMembers } from "@/server/modules/staff";
import { BUILT_IN_ROLES, can, canManageRole, isOwnerRole, missingPermissions, resolvePermissions, roleLabel, rolesLabel, summarizeMatrix } from "@/server/modules/staff/roles";
import { AdminPage } from "@/components/admin/page";
import { Button } from "@/components/ui/button";
import { suspended } from "@/components/suspended";
import { listDateLabel, longDateLabel } from "../../orders/_lib/format";
import { StaffScreen, type InvitationView, type MemberView, type RoleOption } from "./staff-screen";

export const metadata = { title: "Users and permissions" };

export default suspended(async function UsersPage({ params }: PageProps<"/store/[handle]/settings/users">) {
  const { handle } = await params;
  const ctx = await requireStoreOrRedirect(handle, { staff: ["read"] });
  const actor = actorFrom(ctx);
  const tz = ctx.store.ianaTimezone;
  // request-time: the session check above already made this render dynamic
  const now = new Date();
  const [permissions, members, invitations, custom] = await Promise.all([
    getMemberPermissions(handle),
    listStaffMembers(actor.organizationId),
    listPendingInvitations(actor.organizationId, now),
    getCustomRoleRecords(actor.organizationId),
  ]);
  const canManage = can(permissions, "staff", "write");
  const actorIsOwner = isOwnerRole(actor.role);
  const owners = members.filter((m) => m.isOwner).length;
  const actorPermissions = resolvePermissions(actor.role, custom);

  // roles this member may hand out (owners: all; others: never owner, never more than they hold)
  const assignable = (role: string) => actorIsOwner || (!isOwnerRole(role) && missingPermissions(resolvePermissions(role, custom), actorPermissions).length === 0);
  const roleOptions: RoleOption[] = [
    ...BUILT_IN_ROLES.map((r) => ({ value: r.name, label: r.label, description: r.description, custom: false, assignable: assignable(r.name) })),
    ...custom
      .map((c) => ({ value: c.role, label: roleLabel(c.role), description: summarizeMatrix(resolvePermissions(c.role, custom)), custom: true, assignable: assignable(c.role) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];

  const memberViews: MemberView[] = members.map((m) => {
    const isYou = m.id === actor.memberId;
    // the last owner stays; non-owners never touch owners or anyone with permissions they lack
    const protectedOwner = m.isOwner && (!actorIsOwner || owners <= 1);
    const manageable = canManage && !protectedOwner && (isYou || canManageRole(actor.role, m.role, custom));
    return {
      id: m.id,
      name: m.name,
      email: m.email,
      role: m.role,
      roleLabel: rolesLabel(m.role),
      isOwner: m.isOwner,
      isYou,
      lastLogin: m.lastLoginAt ? listDateLabel(m.lastLoginAt, now, tz) : null,
      lastLoginTitle: m.lastLoginAt ? longDateLabel(m.lastLoginAt, tz) : null,
      canChangeRole: manageable,
      canRemove: manageable,
    };
  });

  const invitationViews: InvitationView[] = invitations.map((i) => ({
    id: i.id,
    email: i.email,
    roleLabel: rolesLabel(i.role),
    invitedBy: i.invitedBy,
    sent: listDateLabel(i.createdAt, now, tz),
    expires: longDateLabel(i.expiresAt, tz),
    expired: i.expired,
  }));

  return (
    <AdminPage
      title="Users and permissions"
      subtitle="Invite staff and choose what each person can see and do."
      actions={
        <Button asChild variant="outline" size="sm">
          <Link href={`/store/${handle}/settings/roles`}>Roles</Link>
        </Button>
      }
    >
      <StaffScreen handle={handle} storeName={ctx.store.name} canManage={canManage} members={memberViews} invitations={invitationViews} roles={roleOptions} />
    </AdminPage>
  );
});
