import { ACTION_LABELS, RESOURCE_ACTIONS, RESOURCE_LABELS, can, normalizeMatrix, summarizeMatrix, type PermissionMatrix, type ResourceAction, type StaffResource } from "@/server/modules/staff/roles";

/**
 * Token scopes, as pure data and functions (no Prisma, no request). A scope is "<resource>:<action>"
 * built from the very statements staff permissions use, so one `can(matrix, "products", "write")`
 * answers both a staff member and an API token and the two vocabularies can never drift apart.
 *
 * Only the resources that actually have endpoints in v1 are grantable: the vocabulary can express
 * settings:* or staff:* but there is nothing behind them, and a scope nobody can use is a lie.
 */

export const SCOPE_RESOURCES = ["products", "orders", "customers"] as const satisfies readonly StaffResource[];
export type ScopeResource = (typeof SCOPE_RESOURCES)[number];

/**
 * Actions that can be granted per resource. `orders:refund` is deliberately absent: the API has no
 * refund endpoint, so granting it would promise something the surface does not do.
 */
export const SCOPE_ACTIONS: Record<ScopeResource, readonly ResourceAction[]> = {
  products: ["read", "write"],
  orders: ["read", "write"],
  customers: ["read", "write"],
};

export type ApiScope = `${ScopeResource}:${ResourceAction}`;

/** Every scope a v1 Admin API token may carry, in display order. */
export const ALL_SCOPES: ApiScope[] = SCOPE_RESOURCES.flatMap((resource) => SCOPE_ACTIONS[resource].map((action) => formatScope(resource, action)));

const SCOPE_SET = new Set<string>(ALL_SCOPES);

export function formatScope(resource: ScopeResource, action: ResourceAction): ApiScope {
  return `${resource}:${action}`;
}

/** "products:write" → { resource, action }, or null for anything outside the v1 vocabulary. */
export function parseScope(scope: string): { resource: ScopeResource; action: ResourceAction } | null {
  if (!SCOPE_SET.has(scope)) return null;
  const [resource, action] = scope.split(":") as [ScopeResource, ResourceAction];
  return { resource, action };
}

export function isScope(value: string): value is ApiScope {
  return SCOPE_SET.has(value);
}

/**
 * A scope set as a permission matrix. normalizeMatrix adds "read" wherever "write" is granted (you
 * can't manage what you can't see), exactly as it does for a staff role.
 */
export function matrixFromScopes(scopes: readonly string[]): PermissionMatrix {
  const granted: Record<string, string[]> = {};
  for (const scope of scopes) {
    const parsed = parseScope(scope);
    if (parsed) (granted[parsed.resource] ??= []).push(parsed.action);
  }
  return normalizeMatrix(granted);
}

/** The inverse: the grantable scopes a matrix holds, in ALL_SCOPES order. */
export function scopesFromMatrix(matrix: PermissionMatrix): ApiScope[] {
  return ALL_SCOPES.filter((scope) => {
    const parsed = parseScope(scope)!;
    return can(matrix, parsed.resource, parsed.action);
  });
}

/** "Products: View, Manage · Orders: View" — the same summary Settings › Roles shows. */
export function summarizeScopes(scopes: readonly string[]): string {
  return summarizeMatrix(matrixFromScopes(scopes));
}

/** Scope checkboxes for the create-token dialog: only the resources with endpoints in v1. */
export const SCOPE_CHOICES = SCOPE_RESOURCES.map((resource) => ({
  resource,
  label: RESOURCE_LABELS[resource].label,
  description: RESOURCE_LABELS[resource].description,
  actions: SCOPE_ACTIONS[resource].map((action) => ({ action, scope: formatScope(resource, action), label: ACTION_LABELS[action] })),
}));

/** Guard against a resource losing an action in src/server/permissions.ts without this file noticing. */
for (const resource of SCOPE_RESOURCES) {
  for (const action of SCOPE_ACTIONS[resource]) {
    if (!RESOURCE_ACTIONS[resource].includes(action)) throw new Error(`Scope ${resource}:${action} is not a staff permission any more`);
  }
}
