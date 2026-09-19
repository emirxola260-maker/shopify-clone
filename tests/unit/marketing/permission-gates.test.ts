import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adminNav } from "@/components/admin/nav";
import { builtInPermissions, can, resolvePermissions, STAFF_RESOURCES, toAuthPermission, type StaffResource } from "@/server/modules/staff/roles";

/**
 * Mailing the subscriber list is `marketing`, not `customers:write`.
 *
 * The vocabulary itself is pinned next to the code that defines it
 * (src/server/modules/staff/roles.test.ts); this file pins the surfaces. Two invariants, and they
 * pull in opposite directions, which is why both are here:
 *
 *  - nobody loses access they hold today. `marketing` only ever exists where `customers:write` did
 *    — that is the rule the built-in roles follow and the rule the data migration applies to every
 *    stored custom role — so each gate below admits exactly the people its old one did.
 *  - nobody gains the ability to mail the list without the permission. Every campaign surface names
 *    `marketing`, and every server action names it *itself* rather than trusting the page that drew
 *    the button, because a Server Action is a POST endpoint that anyone with a session can call.
 *
 * Reading the source is the only way to check the second one without a request: `requireStore`
 * needs a session and Better Auth needs a database. A gate added to these files later without
 * `marketing` in it fails here, which is the point — the rule has to survive the next hand.
 */

const ROOT = path.resolve(__dirname, "../../..");
const CAMPAIGNS = "src/app/(platform)/store/[handle]/marketing/campaigns";
const ACTIONS = `${CAMPAIGNS}/actions.ts`;

/** Every screen and action behind Marketing, with what each one is. */
const SURFACES: readonly { file: string; kind: "read" | "write" | "both" }[] = [
  { file: "src/app/(platform)/store/[handle]/marketing/page.tsx", kind: "read" },
  { file: `${CAMPAIGNS}/page.tsx`, kind: "read" },
  { file: `${CAMPAIGNS}/[id]/page.tsx`, kind: "read" },
  { file: `${CAMPAIGNS}/new/page.tsx`, kind: "write" },
  { file: `${CAMPAIGNS}/_lib/access.ts`, kind: "write" },
  { file: ACTIONS, kind: "both" },
];

/** A permission check against the store: `requireStore(handle, { … })` and its two siblings. */
const GATE = /(?:requireStoreOrRedirect|requireStore|storeAllows)\(\s*handle,\s*(\{[^}]*\})/g;

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const gatesIn = (file: string) => [...read(file).matchAll(GATE)].map((m) => m[1]);

describe("the campaign surfaces", () => {
  it("gate every screen and action on marketing", () => {
    for (const { file } of SURFACES) {
      const gates = gatesIn(file);
      expect(gates.length, `${file}: no permission check found at all`).toBeGreaterThan(0);
      for (const gate of gates) expect(gate, file).toContain("marketing:");
    }
  });

  it("no longer spend customers:write, the right they used to ride on", () => {
    for (const { file } of SURFACES) for (const gate of gatesIn(file)) expect(gate, file).not.toMatch(/customers:\s*\[[^\]]*"write"/);
  });

  it("ask for the action they take: read to look, write to send", () => {
    for (const { file, kind } of SURFACES) {
      const gates = gatesIn(file);
      const writes = gates.filter((g) => /marketing:\s*\["write"\]/.test(g));
      if (kind === "read") expect(writes, `${file} only reads`).toEqual([]);
      else expect(writes.length, `${file} writes`).toBeGreaterThan(0);
    }
  });

  /**
   * **The gate names one resource, and it is the one the sidebar entry names.** This is the
   * invariant, not a style rule, and it is here because breaking it is silent.
   *
   * Better Auth evaluates a multi-resource request with the AND connector *inside a single role*
   * (`role.authorize` in better-auth/plugins/access) and only ORs across the roles a member holds
   * (`hasPermissionFn` in better-auth/plugins/organization). The sidebar answers from this
   * codebase's own `resolvePermissions`, which is a *union* over those roles and is keyed on one
   * resource per entry. A gate asking for `{ marketing, customers }` therefore refuses two people
   * the sidebar has already offered the link to: a custom role holding Marketing and not Customers,
   * and a member whose two roles split the pair. The nav entry cannot express either case, so the
   * gate does not get to ask the question.
   */
  it("name exactly one resource, the nav entry's, so the sidebar cannot offer a page the gate refuses", () => {
    const entry = adminNav.find((item) => item.label === "Marketing");
    for (const { file } of SURFACES) {
      for (const gate of gatesIn(file)) {
        const resources = [...gate.matchAll(/(\w+):\s*\[/g)].map((m) => m[1]);
        expect(resources, `${file}: ${gate}`).toEqual([entry!.resource]);
      }
    }
  });

  /**
   * The page decides what to draw; it does not decide what may happen. Each exported action either
   * goes through `writer()` (which is one `requireStore` with `marketing: ["write"]`) or runs its
   * own check — no action is reachable on the strength of having been rendered a button.
   */
  it("re-check the permission inside every action, not only on the page that drew the button", () => {
    const text = read(ACTIONS);
    const actions = text.split(/\nexport async function /).slice(1);
    expect(actions.length, "exported campaign actions").toBeGreaterThanOrEqual(12);
    for (const body of actions) {
      const name = body.slice(0, body.indexOf("("));
      expect(body, name).toMatch(/\bwriter\(handle\)|requireStore\(\s*handle,\s*\{[^}]*marketing:/);
    }
    // and the shared writer is the write gate itself
    expect(text).toMatch(/async function writer\(handle: string\)[\s\S]*?requireStore\(handle, \{[^}]*marketing: \["write"\]/);
  });
});

/**
 * The one thing that genuinely changes hands, recorded here rather than discovered later: a member
 * who holds `customers: ["read"]` and nothing more — the built-in `limited` role, and any custom
 * role shaped like it — could open Marketing and read the campaign list before, and cannot now. That
 * is the point of the change and not an oversight: they never held the right to send anything, and
 * a campaign report names the people it reached. The Marketing entry disappears from their sidebar
 * with the page, so nothing offers a link that redirects them back out.
 */
describe("the Marketing navigation entry", () => {
  const marketing = adminNav.find((item) => item.label === "Marketing");
  /** What the sidebar computes for a role, the way getNavAccess does (src/server/modules/staff/access.ts). */
  const access = (role: string) => Object.fromEntries(STAFF_RESOURCES.map((r) => [r, can(resolvePermissions(role, []), r, "read")])) as Record<StaffResource, boolean>;

  it("is hidden from a member who cannot open it, and shown to one who can", () => {
    expect(marketing?.resource).toBe("marketing");
    const resource = marketing!.resource as StaffResource;
    // limited is customers:["read"] only — it never held the right to mail anyone, and gains nothing
    expect(builtInPermissions("limited").marketing).toBeUndefined();
    expect(access("limited")[resource]).toBe(false);
    for (const role of ["owner", "admin", "staff"]) expect(access(role)[resource], role).toBe(true);
  });
});

/**
 * The activity log's link to a campaign.
 *
 * `subjectResource` takes the action as an optional second argument — optional so the callers that
 * ask about a subject they have no action for keep compiling — and defaults to `""`, which answers
 * `settings` for a STORE row. That default is the pre-Phase-7 answer, so a caller that stops passing
 * `e.action` compiles, says nothing, and quietly hands every campaign event back to `settings`: the
 * log offers /marketing/campaigns to a reader the page redirects away, which is the whole defect the
 * change exists to remove. There is exactly one caller that renders STORE rows, and this is what
 * makes the docblock above `subjectResource` true.
 */
describe("the activity log's STORE rows", () => {
  const ACTIVITY_PAGE = "src/app/(platform)/store/[handle]/settings/activity/page.tsx";

  it("ask for the resource of the action, not only of the subject type", () => {
    expect(read(ACTIVITY_PAGE)).toMatch(/subjectResource\(e\.subjectType,\s*e\.action\)/);
  });

  it("are the only caller that needs the action, so the optional argument is safe", () => {
    const callers = readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && readFileSync(path.join(ROOT, "src", f), "utf8").includes("subjectResource("))
      .map((f) => `src/${f}`);
    // the function's own file, and the one page that renders STORE rows
    expect(callers.sort()).toEqual(["src/server/modules/staff/activity-subjects.ts", ACTIVITY_PAGE].sort());
  });
});

/**
 * The one state this change could have created and must not: somebody who could mail the list on
 * Monday and cannot on Tuesday. It cannot happen to a stored role, because the migration in
 * 20260919090000_phase7_groundwork grants `marketing` to exactly the rows that hold `customers:write`
 * — quoted below, and actually executed against the database by tests/integration/campaigns.test.ts.
 * A role that holds `customers:write` and no marketing key is therefore one somebody wrote *after*
 * this change, with the box unticked, and it is meant to be refused.
 */
describe("customers:write without marketing", () => {
  const MIGRATION = read("prisma/migrations/20260919090000_phase7_groundwork/migration.sql");

  it("is a state the migration never leaves a role in", () => {
    expect(MIGRATION).toContain(`(parsed -> 'customers') ? 'write'`);
    expect(MIGRATION).toContain(`'{"marketing":["read","write"]}'::jsonb`);
    // and it is not handed back to a role somebody has since narrowed
    expect(MIGRATION).toContain(`NOT (parsed ? 'marketing')`);
  });

  it("cannot send, schedule or write a campaign", () => {
    const record = { role: "customer editor", permission: JSON.stringify(toAuthPermission({ customers: ["read", "write"] })) };
    const held = resolvePermissions("customer editor", [record]);
    expect(can(held, "customers", "write")).toBe(true);
    expect(can(held, "marketing", "write")).toBe(false);
    expect(can(held, "marketing", "read")).toBe(false);
  });
});
