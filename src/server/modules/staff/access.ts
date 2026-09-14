import "server-only";
import { cache } from "react";
import { db } from "@/server/db";
import { requireStore } from "@/server/session";
import { can, resolvePermissions, STAFF_RESOURCES, type CustomRoleRecord, type PermissionMatrix, type StaffResource } from "./roles";

/** Custom roles of a store (organizationRole rows), read once per request. */
export const getCustomRoleRecords = cache(async (organizationId: string): Promise<CustomRoleRecord[]> => {
  return db.organizationRole.findMany({ where: { organizationId }, select: { role: true, permission: true } });
});

/**
 * Everything the signed-in member may do in this store, resolved once per request from their
 * role and the store's custom roles (same rules as Better Auth's hasPermission). Screens use it to
 * decide what to show; every server action still checks its own permission through requireStore.
 */
export const getMemberPermissions = cache(async (handle: string): Promise<PermissionMatrix> => {
  const { member, organization } = await requireStore(handle);
  return resolvePermissions(member.role, await getCustomRoleRecords(organization.id));
});

/** Which admin sections the member can read: drives the sidebar and the settings navigation. */
export type NavAccess = Record<StaffResource, boolean>;

export async function getNavAccess(handle: string): Promise<NavAccess> {
  const permissions = await getMemberPermissions(handle);
  return Object.fromEntries(STAFF_RESOURCES.map((r) => [r, can(permissions, r, "read")])) as NavAccess;
}
