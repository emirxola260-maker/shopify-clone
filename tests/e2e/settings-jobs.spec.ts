import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Jobs, the screen that answers "the confirmation email never arrived".
 *
 * Two seeded rows carry the whole point: one failed job belonging to the demo store, and one
 * platform-level job with no store id at all. The first has to be visible, readable and retryable;
 * the second must never appear, because it is the deployment's own work and no merchant owns it.
 * Both are deleted afterwards, whatever happens.
 *
 * Uses the seeded demo store and its seed owner account (local test fixture).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const JOBS = "/store/demo/settings/jobs";
const run = Date.now().toString(36);
const MINE_ERROR = `Export of ${run} gave up: the bucket said no`;
const PLATFORM_ERROR = `Platform sweep ${run} should stay out of sight`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

const MINE_KEY = `e2e-jobs-mine-${run}`;
const PLATFORM_KEY = `e2e-jobs-platform-${run}`;

test.beforeAll(() => {
  const store = storeId();
  // FAILED, out of attempts, finished a minute ago: the state a job reaches after its eighth try
  sql(
    `insert into "Job" ("id", "storeId", "type", "status", "payload", "attempts", "maxAttempts", "runAt", "finishedAt", "lastError", "uniqueKey", "createdAt", "updatedAt")
     values (gen_random_uuid()::text, '${store}', 'EXPORT_CSV', 'FAILED', '{}', 8, 8, (now() at time zone 'UTC'), (now() at time zone 'UTC') - interval '1 minute', '${MINE_ERROR}', '${MINE_KEY}', (now() at time zone 'UTC') - interval '10 minutes', (now() at time zone 'UTC'))`,
  );
  sql(
    `insert into "Job" ("id", "storeId", "type", "status", "payload", "attempts", "maxAttempts", "runAt", "finishedAt", "lastError", "uniqueKey", "createdAt", "updatedAt")
     values (gen_random_uuid()::text, null, 'METAFIELD_CLEANUP', 'FAILED', '{}', 8, 8, (now() at time zone 'UTC'), (now() at time zone 'UTC'), '${PLATFORM_ERROR}', '${PLATFORM_KEY}', (now() at time zone 'UTC'), (now() at time zone 'UTC'))`,
  );
});

test.afterAll(() => {
  sql(`delete from "Job" where "uniqueKey" in ('${MINE_KEY}', '${PLATFORM_KEY}')`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(JOBS)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${JOBS}$`), { timeout: 60_000 });
}

test("jobs: a failed job is visible with its error, retryable, and the platform's own work is not shown", async ({ page }) => {
  await login(page);
  await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();
  // and Settings knows the page exists
  await expect(page.getByRole("navigation", { name: "Settings", exact: true }).getByRole("link", { name: "Jobs" })).toBeVisible();

  const table = page.getByRole("table", { name: "Background jobs" });
  const mine = table.getByRole("row").filter({ hasText: MINE_ERROR });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText("CSV export");
  await expect(mine).toContainText("Failed");
  await expect(mine).toContainText("8 of 8");
  // a job with no store belongs to the deployment, not to this merchant
  await expect(page.getByText(PLATFORM_ERROR)).toHaveCount(0);

  // filtering by a kind this row is not narrows it away, and back
  await page.getByLabel("Kind").selectOption("CAMPAIGN_SEND");
  await expect(page.getByText(MINE_ERROR)).toHaveCount(0);
  await page.getByLabel("Kind").selectOption("EXPORT_CSV");
  await expect(page.getByText(MINE_ERROR)).toBeVisible();

  await mine.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("CSV export is back in the queue")).toBeVisible();
  // it is in the queue again: no longer FAILED, and its attempt budget has been given back
  await expect
    .poll(() => sql(`select status from "Job" where "uniqueKey" = '${MINE_KEY}'`), { timeout: 30_000 })
    .not.toBe("FAILED");
  await expect(mine.getByRole("button", { name: "Retry" })).toHaveCount(0);
});
