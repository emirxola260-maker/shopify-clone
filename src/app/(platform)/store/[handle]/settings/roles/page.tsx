import { requireStoreOrRedirect } from "@/server/session";
import { actorFrom, getMemberPermissions, listCustomRoles } from "@/server/modules/staff";
import { BUILT_IN_ROLES, builtInPermissions, can, isOwnerRole, RESOURCE_ACTIONS, RESOURCE_LABELS, STAFF_RESOURCES } from "@/server/modules/staff/roles";
import { AdminPage } from "@/components/admin/page";
import { suspended } from "@/components/suspended";
import { RolesScreen, type BuiltInRoleView, type CustomRoleView, type ResourceView } from "./roles-screen";

export const metadata = { title: "Roles" };

export default suspended(async function RolesPage({ params }: PageProps<"/store/[handle]/settings/roles">) {
  const { handle } = await params;
  const ctx = await requireStoreOrRedirect(handle, { staff: ["read"] });
  const actor = actorFrom(ctx);
  const [permissions, custom] = await Promise.all([getMemberPermissions(handle), listCustomRoles(actor.organizationId)]);

  const resources: ResourceView[] = STAFF_RESOURCES.map((r) => ({ key: r, ...RESOURCE_LABELS[r], actions: [...RESOURCE_ACTIONS[r]] }));
  const builtIns: BuiltInRoleView[] = BUILT_IN_ROLES.map((r) => ({ name: r.name, label: r.label, description: r.description, permissions: builtInPermissions(r.name) }));
  const customViews: CustomRoleView[] = custom.map((r) => ({ id: r.id, label: r.label, permissions: r.permissions, memberCount: r.memberCount, pendingInvitationCount: r.pendingInvitationCount }));

  return (
    <AdminPage title="Roles" backHref={`/store/${handle}/settings/users`} subtitle="A role decides what staff can see and do. Give each person the role that fits their work.">
      <RolesScreen
        handle={handle}
        canManage={can(permissions, "staff", "write")}
        // owners may grant anything; others only what they hold themselves (Better Auth enforces the same)
        grantable={isOwnerRole(actor.role) ? null : permissions}
        resources={resources}
        builtIns={builtIns}
        roles={customViews}
      />
    </AdminPage>
  );
});
