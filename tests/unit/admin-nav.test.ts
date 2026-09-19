import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adminNav, salesChannels, settingsNav, settingsSections, STAFF_SETTINGS_HREF, type NavItem } from "@/components/admin/nav";

/**
 * The admin navigation, checked against the routes that exist rather than against a reviewer's
 * memory — the same shape as tests/unit/docs.test.ts, and for the same reason.
 *
 * Three settings rows (Plan, Billing and Languages) pointed at directories that were never built.
 * Until Phase 7 a catch-all under each top-level section caught them and answered "Plan is coming in
 * Phase 5", so the sidebar could advertise a page indefinitely and nothing went red. Those catch-alls
 * are gone, a typed /settings/plan now gets the real 404 from src/app/global-not-found.tsx, and this
 * is what stops a row from being added back without the page behind it.
 *
 * The rule: every href in the navigation resolves to a directory holding a page.tsx under
 * src/app/(platform)/store/[handle]/. Literal segments only, which is exactly the point — a dynamic
 * segment that swallowed the miss is the defect being closed.
 */

const ROOT = path.resolve(__dirname, "../..");
const STORE_ROUTES = path.join(ROOT, "src/app/(platform)/store/[handle]");

/** Every href the sidebar can render, as [where it came from, href relative to /store/{handle}]. */
function navHrefs(): [source: string, href: string][] {
  const fromItems = (source: string, items: NavItem[]): [string, string][] =>
    items.flatMap((item) => [
      [source, item.href] as [string, string],
      ...(item.children ?? []).map((child) => [`${source} › ${item.label}`, child.href] as [string, string]),
    ]);
  return [
    ...fromItems("adminNav", adminNav),
    ...fromItems("salesChannels", salesChannels),
    // settings hrefs are relative to the settings layout, which is itself a route
    ...settingsSections.map((section) => [`settingsSections (${section.label})`, `/settings${section.href}`] as [string, string]),
    // the sidebar's own Settings link, and the one a staff-only member gets in its place
    // (settings-nav.tsx swaps the href). Both are already absolute under /store/{handle}, and
    // neither is reachable from the three arrays above: today they happen to coincide with two
    // settingsSections rows, and an edit to either alone would 404 with nothing to catch it.
    ["settingsNav", settingsNav.href],
    ["STAFF_SETTINGS_HREF", STAFF_SETTINGS_HREF],
  ];
}

describe("admin navigation", () => {
  it.each(navHrefs())("%s → %s is a route with a page", (_source, href) => {
    const dir = path.join(STORE_ROUTES, href);
    expect(existsSync(path.join(dir, "page.tsx")), `${href} has no page.tsx under src/app/(platform)/store/[handle]`).toBe(true);
  });

  /** The cases above are worthless if the arrays emptied out; this is what proves they ran. */
  it("finds the hrefs it is meant to be checking", () => {
    const hrefs = navHrefs();
    expect(hrefs.length, "the admin navigation should have a few dozen hrefs").toBeGreaterThan(30);
    expect(hrefs.map(([, href]) => href)).toContain("/settings/policies");
  });
});

/** Every .ts/.tsx file under src/, as [path relative to the repo, text]. */
function sourceFiles(): [name: string, text: string][] {
  const files: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        // the generated Prisma client is not our source
        if (entry !== "generated") walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry)) continue;
      files.push([path.relative(ROOT, full), readFileSync(full, "utf8")]);
    }
  };
  walk(path.join(ROOT, "src"));
  return files;
}

describe("the admin promises no unbuilt phase", () => {
  /**
   * The placeholder screens rendered "<section> is coming in Phase <n>" from a hard-coded table that
   * nothing updated as the phases shipped — the last one still offered Marketing in Phase 5, two
   * phases after Marketing was built. A promise about a phase that ended is worse than a 404, so the
   * string itself is what this forbids: bringing the placeholder back brings this case back with it.
   */
  it("contains the phrase nowhere under src/", () => {
    const offenders = sourceFiles()
      .filter(([, text]) => text.includes("is coming in Phase"))
      .map(([name]) => name);
    expect(offenders, "an admin page promises a phase; delete the placeholder or 404 instead").toEqual([]);
  });
});
