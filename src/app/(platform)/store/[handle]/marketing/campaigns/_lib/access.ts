import "server-only";
import { storeAllows } from "@/server/session";

/**
 * What the current staff member may do on the campaign screens.
 *
 * Campaigns hold `marketing`, a right of their own since Phase 7: sending to the whole subscriber
 * list is not the same act as reading one customer's profile, and it used to ride on
 * `customers:write`, so anyone who could correct an address could also mail everybody.
 *
 * **One resource, and it is the one the sidebar entry names.** Better Auth ANDs a multi-resource
 * request *within* a role and only ORs across roles (`role.authorize`, and `hasPermissionFn` in
 * better-auth/plugins/organization), while the sidebar answers from this codebase's own
 * `resolvePermissions`, which is a union over every role the member holds and is keyed on one
 * resource per entry (src/components/admin/nav.ts, src/server/modules/staff/access.ts). A gate
 * naming two resources can therefore refuse somebody the sidebar has just offered the link to —
 * a custom role holding Marketing but not Customers, or two roles that split the pair between
 * them. So a campaign screen asks for `marketing` and nothing else, and what "Marketing" grants
 * sight of is the subscriber list, which is what a campaign is written against. Customer *profiles*
 * are still the Customers screen's own right.
 *
 * The list and the report are read-gated; every action is a write and re-checks on the server, so
 * this only decides what is drawn. The probe is `storeAllows` in src/server/session.ts.
 */
export async function campaignPermissions(handle: string): Promise<{ canWrite: boolean }> {
  return { canWrite: await storeAllows(handle, { marketing: ["write"] }) };
}
