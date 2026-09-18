import "server-only";
import type { StaffOrAppActor } from "@/server/modules/staff/actor";

/**
 * Who an Admin API write is recorded as.
 *
 * A token is not a person. It is created by one — `AccessToken.createdByUserId`, which
 * `authenticateAdmin` hands back as `token.userId` — and every write through the API used to be
 * credited to that person, so the activity log showed a name that had never touched the store that
 * day, and a token that outlived its creator kept signing their name to writes they knew nothing
 * about. The shared services now take an actor (src/server/modules/staff/actor.ts), so the honest
 * answer is available: the app did it, and the app is the token's own name.
 *
 * The " (Admin API)" suffix is part of the title rather than a separate column because `appTitle` is
 * the only thing the log has to print, and "Warehouse sync" alone would read as a person. The other
 * two app writers name themselves the same way — "Online Store" for the storefront review form,
 * "Campaigns" for the sender — so a merchant reading the Staff column can tell a token apart from
 * the store's own machinery without opening Settings › Apps and API.
 *
 * `token.userId` stays on `ApiActor`: the token screens show who created a token, and nothing about
 * that changed. It is simply no longer the answer to "who made this write".
 */
export function apiActor(token: { name: string }): StaffOrAppActor {
  return { kind: "app", title: `${token.name} (Admin API)` };
}
