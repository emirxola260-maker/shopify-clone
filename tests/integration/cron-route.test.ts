import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The cron route's shape, which five later items each add a line to. What is pinned here is the
 * contract the rest of the system reads: the response keys, the wall clock the drain and the
 * maintenance passes share, and the promise that one failing pass costs nothing but itself.
 *
 * Neither the real passes nor the real drain run in this file — both are replaced — so the suite
 * never touches store data and never sends anything.
 */

const fake = vi.hoisted(() => ({
  /** Names of the passes that actually ran, in order. */
  calls: [] as string[],
  /** Wall-clock time each pass burns, to prove the drain's budget is charged for it. */
  sleepMs: 0,
  /** Name of the pass that should throw. */
  throwIn: null as string | null,
}));

vi.mock("@/server/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/jobs")>()),
  runJobs: vi.fn(async () => ({ processed: 0, failed: 0 })),
}));

vi.mock("@/server/maintenance/tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/maintenance/tasks")>();
  const pass = (name: string, result: unknown) => ({
    name,
    run: async () => {
      fake.calls.push(name);
      if (fake.sleepMs) await new Promise((resolve) => setTimeout(resolve, fake.sleepMs));
      if (fake.throwIn === name) throw new Error(`${name} blew up`);
      return result;
    },
  });
  // the same names the real list publishes, in the same order, so the response shape under test is
  // the real one — a pass appended to tasks.ts is appended here too
  return {
    ...actual,
    maintenanceTasks: [
      pass("maintenance", { released: 0, emails: 0 }),
      pass("webhooks", { deliveriesSwept: 0, failureCountsCleared: 0 }),
      pass("campaignsStarted", 0),
      pass("rateWindowsSwept", 0),
      pass("stripeEvents", { enqueued: 0, inFlight: 0, deadLettered: 0 }),
      pass("retention", { storefrontEvents: 0, jobs: 0, notificationDeliveries: 0, stripeWebhookEvents: 0, cartCleanupQueued: 0, skipped: [] }),
    ],
  };
});

/** Names of the fake passes above, in list order. */
const PASSES = ["maintenance", "webhooks", "campaignsStarted", "rateWindowsSwept", "stripeEvents", "retention"];

import { runJobs } from "@/server/jobs";
import { runMaintenanceTasks, type MaintenanceTask } from "@/server/maintenance/tasks";
import { GET, maxDuration } from "@/app/api/cron/jobs/route";

const SECRET = "cron-route-test-secret";
let realSecret: string | undefined;

beforeEach(() => {
  realSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = SECRET;
  fake.calls.length = 0;
  fake.sleepMs = 0;
  fake.throwIn = null;
  vi.mocked(runJobs).mockClear();
});

afterEach(() => {
  if (realSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = realSecret;
});

const call = (headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) =>
  GET(new Request("https://shopcraft.test/api/cron/jobs", { headers }));

describe("the cron secret, before any work", () => {
  it("refuses a request with no authorization header, and runs nothing", async () => {
    const response = await call({});
    expect(response.status).toBe(401);
    expect(fake.calls).toEqual([]);
    expect(runJobs).not.toHaveBeenCalled();
  });

  it("refuses a wrong bearer token", async () => {
    const response = await call({ authorization: "Bearer not-the-secret" });
    expect(response.status).toBe(401);
    expect(fake.calls).toEqual([]);
    expect(runJobs).not.toHaveBeenCalled();
  });

  it("refuses everything when CRON_SECRET is unset, rather than letting the route open up", async () => {
    delete process.env.CRON_SECRET;
    const response = await call({ authorization: "Bearer " });
    expect(response.status).toBe(401);
    expect(runJobs).not.toHaveBeenCalled();
  });
});

describe("the response keys", () => {
  /**
   * docs/DEPLOY.md's post-deploy probe reads these by name, and so does any monitoring pointed at
   * the cron. A pass may be added; none of these may be renamed or dropped.
   */
  const CONTRACT = ["processed", "failed", ...PASSES];

  it("answers with the drain's counters and one key per maintenance pass", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(CONTRACT);
    expect(body.processed).toBe(0);
    expect(body.maintenance).toEqual({ released: 0, emails: 0 });
    expect(body.campaignsStarted).toBe(0);
  });

  it("runs the passes in list order, before the drain", async () => {
    await call();
    expect(fake.calls).toEqual(PASSES);
    expect(runJobs).toHaveBeenCalledTimes(1);
  });

  /**
   * Deliberately a containment check, not equality: appending a pass to maintenanceTasks is meant
   * to be a one-line change in one file, so a new pass must not fail this suite. What is pinned is
   * that no documented name is renamed or dropped, and that no two passes share a key — two passes
   * with the same name would silently overwrite each other's result in the response.
   *
   * The list read here is the REAL one, fetched through importActual. The `vi.mock` at the top of
   * this file replaces `maintenanceTasks` with fakes for every other test in the suite, so the
   * module binding would make this assertion a tautology over the fixture: renaming a real pass, or
   * appending a second one called `maintenance`, would leave it green.
   */
  it("still publishes every documented key, whatever passes have been added since", async () => {
    const { maintenanceTasks: real } = await vi.importActual<typeof import("@/server/maintenance/tasks")>("@/server/maintenance/tasks");
    const names = real.map((t) => t.name);
    for (const key of CONTRACT.slice(2)) expect(names).toContain(key);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("the wall clock the passes and the drain share", () => {
  it("gives the drain what is left of maxDuration, not a fixed 50 seconds", async () => {
    await call();
    const budgetMs = vi.mocked(runJobs).mock.calls[0]?.[0]?.budgetMs ?? 0;
    expect(maxDuration).toBe(60);
    expect(budgetMs).toBeLessThanOrEqual(maxDuration * 1_000 - 5_000);
    expect(budgetMs).toBeGreaterThan(maxDuration * 1_000 - 10_000);
  });

  it("charges the drain for the time the maintenance passes spent", async () => {
    fake.sleepMs = 120; // one sleep per pass, all of it off the drain's budget
    await call();
    const budgetMs = vi.mocked(runJobs).mock.calls[0]?.[0]?.budgetMs ?? 0;
    expect(budgetMs).toBeLessThanOrEqual(maxDuration * 1_000 - 5_000 - PASSES.length * fake.sleepMs);
  });
});

describe("a maintenance pass that throws", () => {
  it("costs itself and nothing else: later passes and the drain still run", async () => {
    fake.throwIn = "webhooks";
    const response = await call();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.webhooks).toEqual({ error: "webhooks blew up" });
    expect(fake.calls).toEqual(PASSES);
    expect(body.campaignsStarted).toBe(0);
    expect(runJobs).toHaveBeenCalledTimes(1);
  });
});

describe("runMaintenanceTasks against a deadline", () => {
  const task = (name: string, run: () => Promise<unknown>): MaintenanceTask => ({ name, run: run as MaintenanceTask["run"] });

  it("publishes null for a pass the clock ran out on, so the key never disappears", async () => {
    const ran: string[] = [];
    const slow = task("slow", async () => {
      ran.push("slow");
      await new Promise((resolve) => setTimeout(resolve, 40));
      return 1;
    });
    const next = task("next", async () => {
      ran.push("next");
      return 2;
    });
    const results = await runMaintenanceTasks([slow, next], Date.now() + 20);
    expect(ran).toEqual(["slow"]);
    expect(results).toEqual({ slow: 1, next: null });
  });

  it("starts no pass at all once the deadline is already past", async () => {
    const ran: string[] = [];
    const results = await runMaintenanceTasks([task("a", async () => (ran.push("a"), 1))], Date.now() - 1);
    expect(ran).toEqual([]);
    expect(results).toEqual({ a: null });
  });

  it("records a non-Error throw as a string rather than losing it", async () => {
    const results = await runMaintenanceTasks(
      [
        task("bad", async () => {
          throw "just a string";
        }),
        task("good", async () => "fine"),
      ],
      Date.now() + 10_000,
    );
    expect(results).toEqual({ bad: { error: "just a string" }, good: "fine" });
  });
});
