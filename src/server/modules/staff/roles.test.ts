import { describe, expect, it } from "vitest";
import { roles } from "@/server/permissions";
import {
  builtInPermissions,
  can,
  canManageRole,
  missingPermissions,
  normalizeMatrix,
  normalizeRoleName,
  RESOURCE_ACTIONS,
  resolvePermissions,
  roleLabel,
  rolesLabel,
  STAFF_RESOURCES,
  summarizeMatrix,
  toAuthPermission,
  fromAuthPermission,
} from "./roles";
import { parseDay, subjectPath, zonedDayBoundary } from "./activity-subjects";

const catalogEditor = { role: "catalog editor", permission: JSON.stringify(toAuthPermission({ products: ["read", "write"] })) };

describe("permission matrix", () => {
  it("adds view to anything that manages or refunds, drops unknown actions and empty areas", () => {
    expect(normalizeMatrix({ products: ["write"], orders: ["refund"], analytics: ["write"], staff: [] })).toEqual({ products: ["read", "write"], orders: ["read", "refund"] });
    expect(normalizeMatrix({ bogus: ["read"] })).toEqual({});
  });

  it("maps staff access onto Better Auth's organization statements", () => {
    expect(toAuthPermission({ staff: ["write"] })).toEqual({
      staff: ["read", "write"],
      member: ["create", "update", "delete"],
      invitation: ["create", "cancel"],
      ac: ["create", "read", "update", "delete"],
    });
    expect(toAuthPermission({ staff: ["read"] })).toEqual({ staff: ["read"], ac: ["read"] });
    expect(toAuthPermission({ products: ["read"] })).toEqual({ products: ["read"] });
    // stored permissions show only store areas again
    expect(fromAuthPermission(toAuthPermission({ staff: ["write"], orders: ["read"] }))).toEqual({ orders: ["read"], staff: ["read", "write"] });
  });

  it("summarizes a matrix for role lists", () => {
    expect(summarizeMatrix({ products: ["read", "write"] })).toBe("Products: View, Manage");
    expect(summarizeMatrix({})).toBe("No permissions");
  });
});

describe("role names", () => {
  it("normalizes like Better Auth (lower case) and rejects reserved or list-breaking names", () => {
    expect(normalizeRoleName("  Catalog   Editor ")).toEqual({ ok: true, name: "catalog editor" });
    expect(normalizeRoleName("Owner")).toMatchObject({ ok: false });
    expect(normalizeRoleName("member")).toMatchObject({ ok: false });
    expect(normalizeRoleName("a,b")).toMatchObject({ ok: false });
    expect(normalizeRoleName("")).toMatchObject({ ok: false });
    expect(normalizeRoleName("x".repeat(41))).toMatchObject({ ok: false });
  });

  it("labels built-in and custom roles", () => {
    expect(roleLabel("limited")).toBe("Limited");
    expect(roleLabel("catalog editor")).toBe("Catalog editor");
    expect(rolesLabel("admin,catalog editor")).toBe("Admin, Catalog editor");
    expect(rolesLabel("")).toBe("No role");
  });
});

describe("resolvePermissions", () => {
  it("matches Better Auth's built-in role statements for every area and action", () => {
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      const resolved = resolvePermissions(name, []);
      for (const resource of STAFF_RESOURCES) {
        for (const action of RESOURCE_ACTIONS[resource]) {
          expect(can(resolved, resource, action), `${name} ${resource}:${action}`).toBe(roles[name].authorize({ [resource]: [action] }).success);
        }
      }
    }
  });

  it("the limited role can read products, orders and customers only", () => {
    expect(builtInPermissions("limited")).toEqual({ products: ["read"], orders: ["read"], customers: ["read"] });
    expect(can(resolvePermissions("limited", []), "settings")).toBe(false);
  });

  it("resolves custom roles from their stored permission and unions multiple roles", () => {
    const editor = resolvePermissions("catalog editor", [catalogEditor]);
    expect(editor).toEqual({ products: ["read", "write"] });
    expect(can(editor, "orders")).toBe(false);
    expect(resolvePermissions("limited,catalog editor", [catalogEditor])).toEqual({ products: ["read", "write"], orders: ["read"], customers: ["read"] });
    // unknown or deleted roles grant nothing; a broken stored value too
    expect(resolvePermissions("ghost", [catalogEditor])).toEqual({});
    expect(resolvePermissions("broken", [{ role: "broken", permission: "{not json" }])).toEqual({});
  });

  it("finds what a role grants beyond what someone holds (privilege escalation check)", () => {
    const staff = resolvePermissions("staff", []);
    expect(missingPermissions(resolvePermissions("catalog editor", [catalogEditor]), staff)).toEqual([]);
    expect(missingPermissions(resolvePermissions("admin", []), staff)).toEqual(expect.arrayContaining(["settings:read", "staff:write", "orders:refund"]));
  });

  it("only lets people manage colleagues whose permissions they hold; owners are untouchable except by owners", () => {
    const staffManager = { role: "staff manager", permission: JSON.stringify(toAuthPermission({ staff: ["write"], products: ["write"] })) };
    const custom = [catalogEditor, staffManager];
    expect(canManageRole("owner", "owner", custom)).toBe(true);
    expect(canManageRole("admin", "owner", custom)).toBe(false);
    expect(canManageRole("admin", "admin", custom)).toBe(true);
    expect(canManageRole("staff manager", "catalog editor", custom)).toBe(true);
    expect(canManageRole("staff manager", "admin", custom)).toBe(false);
    expect(canManageRole("staff manager", "limited", custom)).toBe(false); // limited can read orders and customers
  });
});

describe("activity log helpers", () => {
  it("parses real calendar days only", () => {
    expect(parseDay("2026-09-14")).toBe("2026-09-14");
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("14/09/2026")).toBeNull();
    expect(parseDay(undefined)).toBeNull();
  });

  it("turns a day in the store's time zone into UTC bounds, across DST changes", () => {
    expect(zonedDayBoundary("2026-09-14", "America/New_York")?.toISOString()).toBe("2026-09-14T04:00:00.000Z");
    expect(zonedDayBoundary("2026-09-14", "America/New_York", true)?.toISOString()).toBe("2026-09-15T04:00:00.000Z");
    // spring forward: the day starts at EST and ends at EDT
    expect(zonedDayBoundary("2026-03-08", "America/New_York")?.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(zonedDayBoundary("2026-03-08", "America/New_York", true)?.toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(zonedDayBoundary("2026-09-14", "Asia/Tokyo")?.toISOString()).toBe("2026-09-13T15:00:00.000Z");
    expect(zonedDayBoundary("2026-09-14", "Not/AZone")?.toISOString()).toBe("2026-09-14T00:00:00.000Z");
    expect(zonedDayBoundary("nope", "UTC")).toBeNull();
  });

  it("links each subject to its admin page", () => {
    expect(subjectPath("ORDER", "o1", "placed")).toBe("/orders/o1");
    expect(subjectPath("DRAFT_ORDER", "d1", "created")).toBe("/orders/drafts/d1");
    expect(subjectPath("COLLECTION", "c1", "create")).toBe("/products/collections/c1");
    expect(subjectPath("STORE", "s1", "staff_invited")).toBe("/settings/users");
    expect(subjectPath("STORE", "s1", "update")).toBe("/settings");
  });
});
