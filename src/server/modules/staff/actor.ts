import "server-only";

/**
 * Who did it — one type for the whole admin, instead of the `{ id, name } | null` that seven
 * modules each declared privately (domains, content, metafields, metaobjects, markets, webhooks,
 * notification templates).
 *
 * Two things can act on a store: a staff member signed in to the admin, and an app holding an
 * Admin API token. Event carries both (prisma/schema.prisma: `userId` + `attributeToUser`, and
 * `attributeToApp` + `appTitle`), and the campaign sender and the review form already write the app
 * half — but the shared services only ever took a user id, so an app writing through the Admin API
 * was recorded as whoever created the token. This type is what lets a caller say "an app did it".
 *
 * Neither actor column on Event is a foreign key, so an app's row simply leaves `userId` null.
 *
 * Still to do, and deliberately not done here (the activity-log-attribution item owns it): the
 * Admin API routes under src/app/api/admin/[version] still pass `token.userId` into those services,
 * so an app's writes are still recorded as a person until they pass `{ kind: "app", title }` built
 * from the token they already resolved (src/server/api/auth.ts returns its `name`). Three
 * assertions in tests/integration/api-tokens.test.ts pin today's behaviour and have to move with
 * them, and the activity log's Staff column (settings/activity/activity-log.tsx) still renders
 * `userName`, so an app row shows an em dash there until that item reads `actor` instead.
 */
export type StaffOrAppActor = { kind: "user"; id: string; name: string } | { kind: "app"; title: string };

/** An actor, or nobody: checkout, the job queue and webhook deliveries write events with no actor. */
export type Actor = StaffOrAppActor | null;

/**
 * What a service accepts. The widened actor, plus the two shapes callers have always passed: the
 * `{ id, name }` the admin's own server actions hand the seven settings modules, and the bare staff
 * user id the ten services the Admin API calls take. Both mean a staff user, so every existing
 * caller keeps compiling and keeps writing the row it wrote before.
 */
export type ActorInput = Actor | StaffOrAppActor | { id: string; name: string } | string | undefined;

/**
 * The half of `ActorInput` that always has a name to print: the kinded union, plus the `{ id, name }`
 * the admin's server actions pass. No `null`, no `undefined`, and no bare user id — so `actorLabel`
 * on one of these is never null, and a writer whose message embeds the actor's name cannot be handed
 * an actor it would have to call "Someone". Use this, not `ActorInput`, wherever the row the writer
 * produces is unreadable without an actor.
 */
export type NamedActorInput = StaffOrAppActor | { id: string; name: string };

const kinded = (actor: ActorInput): StaffOrAppActor | { id: string; name: string } | null =>
  actor == null || typeof actor === "string" ? null : actor;

/** The staff user id to record, or null when an app (or nobody) did it. */
export function actorUserId(actor: ActorInput): string | null {
  if (actor == null) return null;
  if (typeof actor === "string") return actor;
  if ("kind" in actor) return actor.kind === "user" ? actor.id : null;
  return actor.id;
}

/** The app's name when an app did it, else null. */
export function actorAppTitle(actor: ActorInput): string | null {
  const a = kinded(actor);
  return a && "kind" in a && a.kind === "app" ? a.title : null;
}

/**
 * What to call the actor in an event message — a staff member's name or the app's title. Null when
 * there is nothing to call it: nobody, or a bare user id whose owner's name the caller never looked
 * up (the messages that use this say "Someone" for that case, as they always have).
 */
export function actorLabel(actor: ActorInput): string | null {
  const a = kinded(actor);
  if (!a) return null;
  return "kind" in a ? (a.kind === "app" ? a.title : a.name) : a.name;
}

/**
 * The four Event columns that name who did it. For a user or for nobody these are exactly the
 * values the writers wrote before this type existed — `attributeToApp` false and `appTitle` null are
 * the column defaults — so widening a writer changes nothing until an app actually calls it.
 */
export function actorEventColumns(actor: ActorInput): { userId: string | null; attributeToUser: boolean; attributeToApp: boolean; appTitle: string | null } {
  const userId = actorUserId(actor);
  const appTitle = actorAppTitle(actor);
  return { userId, attributeToUser: userId !== null, attributeToApp: appTitle !== null, appTitle };
}

/**
 * The actor an Event row was written by, for the read side. `userName` is the name the caller
 * resolved from `userId` (the activity log says "Former staff" for a user who has left).
 *
 * An app row needs a title to be worth naming: a row flagged `attributeToApp` with no title has
 * nothing to show, so it reads as the system, which is what the screens did with it before.
 */
export function eventActor(row: { userId: string | null; attributeToApp: boolean; appTitle: string | null }, userName: string | null): Actor {
  if (row.attributeToApp && row.appTitle) return { kind: "app", title: row.appTitle };
  if (row.userId) return { kind: "user", id: row.userId, name: userName ?? "Former staff" };
  return null;
}

/**
 * Who a subject timeline (an order, a customer) credits an entry to. `isComment` is those two
 * timelines' own rule that a merchant's comment always shows its author, whatever it is attributed
 * to.
 */
export function timelineActorName(row: { attributeToUser: boolean; attributeToApp: boolean; appTitle: string | null; userName: string | null }, isComment = false): string | null {
  if (row.attributeToApp && row.appTitle) return row.appTitle;
  if (row.attributeToUser || isComment) return row.userName;
  return null;
}
