import { describe, expect, it } from "vitest";
import { actorAppTitle, actorEventColumns, actorLabel, actorUserId, eventActor, timelineActorName } from "@/server/modules/staff/actor";

/**
 * The shapes a caller may hand a service, and the Event columns each one turns into. The point of
 * the matrix is the promise the widening rests on: a bare user id and a `{ id, name }` — the two
 * shapes every existing caller passes — still produce exactly the row they produced before, so
 * widening a writer is invisible until an app actually calls it.
 */

const USER = "usr_1";
const APP = { kind: "app", title: "Storefront Sync (Admin API)" } as const;

describe("actor shapes", () => {
  it("reads the staff user id out of every shape that carries one", () => {
    expect(actorUserId(USER)).toBe(USER);
    expect(actorUserId({ id: USER, name: "Ada" })).toBe(USER);
    expect(actorUserId({ kind: "user", id: USER, name: "Ada" })).toBe(USER);
    expect(actorUserId(APP)).toBeNull();
    expect(actorUserId(null)).toBeNull();
    expect(actorUserId(undefined)).toBeNull();
  });

  it("names an app only when an app did it", () => {
    expect(actorAppTitle(APP)).toBe(APP.title);
    expect(actorAppTitle({ kind: "user", id: USER, name: "Ada" })).toBeNull();
    expect(actorAppTitle({ id: USER, name: "Ada" })).toBeNull();
    expect(actorAppTitle(USER)).toBeNull();
    expect(actorAppTitle(null)).toBeNull();
  });

  it("labels an actor for an event message, and says nothing for a bare id", () => {
    expect(actorLabel({ id: USER, name: "Ada Lovelace" })).toBe("Ada Lovelace");
    expect(actorLabel({ kind: "user", id: USER, name: "Ada Lovelace" })).toBe("Ada Lovelace");
    expect(actorLabel(APP)).toBe(APP.title);
    // a bare id is all the caller had: the messages that use this fall back to "Someone", as before
    expect(actorLabel(USER)).toBeNull();
    expect(actorLabel(null)).toBeNull();
  });

  it("writes the same four columns for a user, whichever user shape it was given", () => {
    const expected = { userId: USER, attributeToUser: true, attributeToApp: false, appTitle: null };
    expect(actorEventColumns(USER)).toEqual(expected);
    expect(actorEventColumns({ id: USER, name: "Ada" })).toEqual(expected);
    expect(actorEventColumns({ kind: "user", id: USER, name: "Ada" })).toEqual(expected);
  });

  it("writes the app half for an app, and leaves the user half null", () => {
    expect(actorEventColumns(APP)).toEqual({ userId: null, attributeToUser: false, attributeToApp: true, appTitle: APP.title });
  });

  it("writes nothing at all for nobody — checkout, the job queue, webhook deliveries", () => {
    const nobody = { userId: null, attributeToUser: false, attributeToApp: false, appTitle: null };
    expect(actorEventColumns(null)).toEqual(nobody);
    expect(actorEventColumns(undefined)).toEqual(nobody);
  });
});

describe("reading an actor back off an event row", () => {
  it("tells a user, an app and the system apart", () => {
    expect(eventActor({ userId: USER, attributeToApp: false, appTitle: null }, "Ada")).toEqual({ kind: "user", id: USER, name: "Ada" });
    expect(eventActor({ userId: null, attributeToApp: true, appTitle: "Campaigns" }, null)).toEqual({ kind: "app", title: "Campaigns" });
    expect(eventActor({ userId: null, attributeToApp: false, appTitle: null }, null)).toBeNull();
  });

  it("names a user who has left the store", () => {
    expect(eventActor({ userId: USER, attributeToApp: false, appTitle: null }, null)).toEqual({ kind: "user", id: USER, name: "Former staff" });
  });

  it("falls back to the system for an app row with no title to show", () => {
    expect(eventActor({ userId: null, attributeToApp: true, appTitle: null }, null)).toBeNull();
  });
});

describe("the name a subject timeline shows", () => {
  const row = { attributeToUser: false, attributeToApp: false, appTitle: null, userName: "Ada" };

  it("shows the app that wrote the entry", () => {
    expect(timelineActorName({ ...row, attributeToApp: true, appTitle: "Online Store" })).toBe("Online Store");
  });

  it("shows the staff member the entry is attributed to", () => {
    expect(timelineActorName({ ...row, attributeToUser: true })).toBe("Ada");
  });

  it("shows nobody for an entry attributed to nobody", () => {
    expect(timelineActorName(row)).toBeNull();
  });

  it("still shows the author of a merchant's own comment", () => {
    expect(timelineActorName(row, true)).toBe("Ada");
  });

  it("prefers the app over a comment's author, since an app writes no comments", () => {
    expect(timelineActorName({ ...row, attributeToApp: true, appTitle: "Campaigns" }, true)).toBe("Campaigns");
  });
});

/**
 * The widening was meant to let a caller say "an app did it", not to let a caller say nothing. Three
 * services took a required `userId: string | null` before this wave and must still refuse to compile
 * without an actor; the two notification-template writers embed the actor's name in the Event
 * message, so they take the half of the union that always has one.
 *
 * These are compile-time assertions — `pnpm exec tsc --noEmit -p .` is what fails, not the runner —
 * so the `expect` below only exists to keep them from being dead code. The types are imported with
 * `import type`, which erases, so no server module is loaded here.
 */
import type { createCustomer, updateCustomer } from "@/server/modules/customers/mutations";
import type { updateOrderNote } from "@/server/modules/orders/operations";
import type { saveNotificationTemplate, revertNotificationTemplate } from "@/server/modules/notifications/templates";

/** True only when A and B are the same type — an optional last parameter widens `length` to a union. */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Arity<F extends (...args: never[]) => unknown> = Parameters<F>["length"];
type Accepts<F extends (...args: never[]) => unknown, I extends number, T> = T extends Parameters<F>[I] ? true : false;

describe("the actor argument a service cannot be called without", () => {
  it("stays required on the three services that always required one", () => {
    // an optional third/fourth parameter would make these `2 | 3` and `3 | 4`
    const createCustomerArity: Exact<Arity<typeof createCustomer>, 3> = true;
    const updateCustomerArity: Exact<Arity<typeof updateCustomer>, 4> = true;
    const updateOrderNoteArity: Exact<Arity<typeof updateOrderNote>, 4> = true;
    expect([createCustomerArity, updateCustomerArity, updateOrderNoteArity]).toEqual([true, true, true]);
  });

  it("refuses an actor with no name where the event message prints one", () => {
    // `${actorLabel(actor) ?? "Someone"}` in these two must stay unreachable: NamedActorInput admits
    // neither null/undefined nor the bare user id whose owner's name nobody looked up
    const saveRejectsNull: Exact<Accepts<typeof saveNotificationTemplate, 2, null>, false> = true;
    const saveRejectsBareId: Exact<Accepts<typeof saveNotificationTemplate, 2, string>, false> = true;
    const revertRejectsNull: Exact<Accepts<typeof revertNotificationTemplate, 2, null>, false> = true;
    const revertAcceptsApp: Exact<Accepts<typeof revertNotificationTemplate, 2, { kind: "app"; title: string }>, true> = true;
    expect([saveRejectsNull, saveRejectsBareId, revertRejectsNull, revertAcceptsApp]).toEqual([true, true, true, true]);
  });
});
