import { roles as builtInRoles, statement, type StoreRole } from "@/server/permissions";

/**
 * Staff roles and permissions, as pure data and functions (no DB, no request): the permission
 * matrix staff see in Settings › Roles, the mapping to Better Auth's organization access control,
 * and permission resolution for a member's role string. Better Auth stays the enforcer; these
 * helpers decide what the admin shows and block privilege escalation before an API call.
 */

/** Store resources in the permission matrix, in display order (Better Auth's own statements are derived). */
export const STAFF_RESOURCES = ["products", "orders", "customers", "discounts", "content", "analytics", "settings", "staff", "marketing"] as const;
export type StaffResource = (typeof STAFF_RESOURCES)[number];
export type ResourceAction = "read" | "write" | "refund";
/** Granted actions per store resource. */
export type PermissionMatrix = Partial<Record<StaffResource, ResourceAction[]>>;

/** Actions each resource supports, straight from the access-control statement. */
export const RESOURCE_ACTIONS: Record<StaffResource, readonly ResourceAction[]> = {
  products: statement.products,
  orders: statement.orders,
  customers: statement.customers,
  discounts: statement.discounts,
  content: statement.content,
  analytics: statement.analytics,
  settings: statement.settings,
  staff: statement.staff,
  marketing: statement.marketing,
};

export const RESOURCE_LABELS: Record<StaffResource, { label: string; description: string }> = {
  products: { label: "Products", description: "Products, collections, inventory and gift cards" },
  orders: { label: "Orders", description: "Orders, draft orders and abandoned checkouts" },
  customers: { label: "Customers", description: "Customer profiles and segments" },
  discounts: { label: "Discounts", description: "Discount codes and automatic discounts" },
  content: { label: "Content", description: "Online store, pages, menus, files and metaobjects" },
  analytics: { label: "Analytics", description: "Reports and dashboards" },
  settings: { label: "Settings", description: "Store settings, payments, shipping, taxes and the activity log" },
  staff: { label: "Staff", description: "Staff accounts, invitations and roles" },
  marketing: { label: "Marketing", description: "Email campaigns to your subscribers" },
};

export const ACTION_LABELS: Record<ResourceAction, string> = { read: "View", write: "Manage", refund: "Refund" };

export const BUILT_IN_ROLES: readonly { name: StoreRole; label: string; description: string }[] = [
  { name: "owner", label: "Owner", description: "Full access to the store, its staff and its settings." },
  { name: "admin", label: "Admin", description: "Full access, except making someone an owner." },
  { name: "staff", label: "Staff", description: "Day-to-day work on products, orders, customers, discounts, content, analytics and email campaigns. No settings or staff access." },
  { name: "limited", label: "Limited", description: "Can view products, orders and customers." },
];

const BUILT_IN_NAMES = new Set<string>(BUILT_IN_ROLES.map((r) => r.name));
/** "member" is Better Auth's default role name: reserved so it never means something else here. */
const RESERVED_NAMES = new Set<string>([...BUILT_IN_NAMES, "member"]);
export const OWNER_ROLE: StoreRole = "owner";
export const ROLE_NAME_MAX = 40;

export function isBuiltInRole(name: string): name is StoreRole {
  return BUILT_IN_NAMES.has(name);
}

/** A member's role field is a comma-separated list (Better Auth convention). */
export function splitRoles(role: string | null | undefined): string[] {
  return (role ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
}

export function isOwnerRole(role: string | null | undefined): boolean {
  return splitRoles(role).includes(OWNER_ROLE);
}

/** "catalog editor" → "Catalog editor"; built-in roles use their label. */
export function roleLabel(name: string): string {
  const builtIn = BUILT_IN_ROLES.find((r) => r.name === name);
  if (builtIn) return builtIn.label;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Label for a whole role field ("admin,catalog editor" → "Admin, Catalog editor"). */
export function rolesLabel(role: string | null | undefined): string {
  const names = splitRoles(role);
  return names.length ? names.map(roleLabel).join(", ") : "No role";
}

/**
 * Normalize a custom role name the way Better Auth stores it (lower case), or explain why it
 * can't be used. Commas are the role-list separator, so they are never allowed.
 */
export function normalizeRoleName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim().replace(/\s+/g, " ").toLowerCase();
  if (!name) return { ok: false, error: "Enter a role name" };
  if (name.length > ROLE_NAME_MAX) return { ok: false, error: `Use ${ROLE_NAME_MAX} characters or fewer` };
  if (name.includes(",")) return { ok: false, error: "Role names can't contain commas" };
  if (!/^[\p{L}\p{N}][\p{L}\p{N} &'()._-]*$/u.test(name)) return { ok: false, error: "Use letters, numbers, spaces and simple punctuation" };
  if (RESERVED_NAMES.has(name)) return { ok: false, error: "That name is used by a built-in role" };
  return { ok: true, name };
}

/**
 * Keep only supported actions, add "read" wherever a resource grants anything else (you can't
 * manage what you can't see), order actions as in the statement and drop empty resources.
 */
export function normalizeMatrix(input: Partial<Record<string, readonly string[]>>): PermissionMatrix {
  const out: PermissionMatrix = {};
  for (const resource of STAFF_RESOURCES) {
    const requested = new Set(input[resource] ?? []);
    const supported = RESOURCE_ACTIONS[resource];
    if (supported.some((a) => a !== "read" && requested.has(a))) requested.add("read");
    const actions = supported.filter((a) => requested.has(a));
    if (actions.length) out[resource] = actions;
  }
  return out;
}

export function isEmptyMatrix(matrix: PermissionMatrix): boolean {
  return STAFF_RESOURCES.every((r) => !matrix[r]?.length);
}

export function can(matrix: PermissionMatrix, resource: StaffResource, action: ResourceAction = "read"): boolean {
  return matrix[resource]?.includes(action) ?? false;
}

/** Actions in `wanted` that `held` does not grant, as "resource:action" strings. */
export function missingPermissions(wanted: PermissionMatrix, held: PermissionMatrix): string[] {
  const missing: string[] = [];
  for (const resource of STAFF_RESOURCES) for (const action of wanted[resource] ?? []) if (!can(held, resource, action)) missing.push(`${resource}:${action}`);
  return missing;
}

/**
 * The permission object Better Auth stores for a custom role: the store matrix plus the
 * organization statements its own endpoints check. Staff access maps onto them, so a custom role
 * with "Staff: Manage" can invite, update and remove members and edit roles through Better Auth.
 */
export function toAuthPermission(matrix: PermissionMatrix): Record<string, string[]> {
  const normalized = normalizeMatrix(matrix);
  const permission: Record<string, string[]> = {};
  for (const resource of STAFF_RESOURCES) if (normalized[resource]) permission[resource] = [...normalized[resource]];
  if (can(normalized, "staff", "write")) {
    permission.member = ["create", "update", "delete"];
    permission.invitation = ["create", "cancel"];
    permission.ac = ["create", "read", "update", "delete"];
  } else if (can(normalized, "staff", "read")) {
    permission.ac = ["read"];
  }
  return permission;
}

/** Store resources of a stored permission object (organization statements are implied, not shown). */
export function fromAuthPermission(permission: unknown): PermissionMatrix {
  if (!permission || typeof permission !== "object") return {};
  const record: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(permission as Record<string, unknown>)) if (Array.isArray(value)) record[key] = value.filter((v): v is string => typeof v === "string");
  return normalizeMatrix(record);
}

/** Parse organizationRole.permission (a JSON string written by Better Auth). */
export function parseStoredPermission(permission: string | null | undefined): PermissionMatrix {
  if (!permission) return {};
  try {
    return fromAuthPermission(JSON.parse(permission));
  } catch {
    return {};
  }
}

export function builtInPermissions(role: StoreRole): PermissionMatrix {
  return fromAuthPermission(builtInRoles[role].statements);
}

export type CustomRoleRecord = { role: string; permission: string };

/**
 * Effective store permissions of a member's role field, resolved the way Better Auth's
 * hasPermission does: each listed role contributes its built-in statements merged with the
 * custom role stored under that name, and the member holds the union. Like Better Auth, role
 * names are matched exactly as stored.
 */
export function resolvePermissions(role: string | null | undefined, customRoles: readonly CustomRoleRecord[]): PermissionMatrix {
  const granted: Record<string, string[]> = {};
  const add = (matrix: PermissionMatrix) => {
    for (const resource of STAFF_RESOURCES) for (const action of matrix[resource] ?? []) (granted[resource] ??= []).push(action);
  };
  for (const name of (role ?? "").split(",")) {
    if (isBuiltInRole(name)) add(builtInPermissions(name));
    for (const custom of customRoles) if (custom.role === name) add(parseStoredPermission(custom.permission));
  }
  return normalizeMatrix(granted);
}

/**
 * Whether someone with `actorRole` may change or remove a colleague holding `targetRole`: owners
 * manage everyone, nobody but an owner touches an owner, and others only manage people whose
 * permissions they hold themselves (a staff manager can't demote or remove an admin).
 */
export function canManageRole(actorRole: string, targetRole: string, customRoles: readonly CustomRoleRecord[]): boolean {
  if (isOwnerRole(actorRole)) return true;
  if (isOwnerRole(targetRole)) return false;
  return missingPermissions(resolvePermissions(targetRole, customRoles), resolvePermissions(actorRole, customRoles)).length === 0;
}

/** "Products: View, Manage · Orders: View" — for compact role summaries. */
export function summarizeMatrix(matrix: PermissionMatrix): string {
  const parts = STAFF_RESOURCES.filter((r) => matrix[r]?.length).map((r) => `${RESOURCE_LABELS[r].label}: ${matrix[r]!.map((a) => ACTION_LABELS[a]).join(", ")}`);
  return parts.length ? parts.join(" · ") : "No permissions";
}
