import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, adminAc, ownerAc } from "better-auth/plugins/organization/access";

/**
 * Store permission statements (Shopify "staff permissions", simplified).
 * Each key is a resource; the array is the set of actions.
 */
export const statement = {
  ...defaultStatements,
  products: ["read", "write"],
  orders: ["read", "write", "refund"],
  customers: ["read", "write"],
  discounts: ["read", "write"],
  content: ["read", "write"],
  analytics: ["read"],
  settings: ["read", "write"],
  staff: ["read", "write"],
  /**
   * Email campaigns. Its own right rather than a corner of `customers`, because sending to the whole
   * subscriber list is not the same act as reading a customer's profile. The rule the migration in
   * 20260919090000_phase7_groundwork applies to existing custom roles is that marketing follows
   * `customers:write`: whoever could already mail the list keeps being able to.
   */
  marketing: ["read", "write"],
} as const;

export const ac = createAccessControl(statement);

const everything = {
  products: ["read", "write"],
  orders: ["read", "write", "refund"],
  customers: ["read", "write"],
  discounts: ["read", "write"],
  content: ["read", "write"],
  analytics: ["read"],
  settings: ["read", "write"],
  staff: ["read", "write"],
  marketing: ["read", "write"],
} as const;

export const owner = ac.newRole({ ...ownerAc.statements, ...everything });
export const admin = ac.newRole({ ...adminAc.statements, ...everything });
export const staff = ac.newRole({
  products: ["read", "write"],
  orders: ["read", "write"],
  customers: ["read", "write"],
  discounts: ["read", "write"],
  content: ["read", "write"],
  analytics: ["read"],
  marketing: ["read", "write"],
});
// no marketing here on purpose: limited holds customers:["read"] and nothing else, and the rule is
// that marketing follows customers:write
export const limited = ac.newRole({
  products: ["read"],
  orders: ["read"],
  customers: ["read"],
});

export const roles = { owner, admin, staff, limited } as const;
export type StoreRole = keyof typeof roles;

export type Permission = {
  [K in keyof typeof everything]?: readonly (typeof everything)[K][number][];
};
