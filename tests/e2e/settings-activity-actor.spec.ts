import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Store activity log: the column that says who did it.
 *
 * An app's write — the storefront review form, the campaign sender, an Admin API token — carries no
 * staff user id, so the log used to render it as an em dash, indistinguishable from a checkout or a
 * cron run, and the merchant had no way to tell which app. Two seeded rows prove the fix: both are
 * named in the table and tagged as apps, and the "Made by" filter can narrow to one of them.
 *
 * Uses the seeded demo store and its seed owner account (local test fixture); both rows are deleted
 * afterwards, whatever happens.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const ACTIVITY = "/store/demo/settings/activity";
const run = Date.now().toString(36);
const STOREFRONT_MESSAGE = `A shopper reviewed something (${run})`;
const TOKEN_MESSAGE = `A token changed something (${run})`;
const TOKEN_APP = `Nightly Sync ${run} (Admin API)`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

test.beforeAll(() => {
  const store = storeId();
  const insert = (message: string, appTitle: string) =>
    sql(
      `insert into "Event" ("id", "storeId", "subjectType", "subjectId", "action", "message", "attributeToUser", "attributeToApp", "appTitle", "createdAt")
       values (gen_random_uuid()::text, '${store}', 'STORE', '${store}', 'e2e_actor', '${message}', false, true, '${appTitle}', (now() at time zone 'UTC'))`,
    );
  insert(STOREFRONT_MESSAGE, "Online Store");
  insert(TOKEN_MESSAGE, TOKEN_APP);
});

test.afterAll(() => {
  sql(`delete from "Event" where action = 'e2e_actor' and message like '%(${run})%'`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(`${ACTIVITY}?type=store`)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/settings\/activity/, { timeout: 60_000 });
}

test("activity log: an app's write is named and tagged, and can be filtered down to", async ({ page }) => {
  await login(page);
  const log = page.getByRole("table", { name: "Store activity" });

  const storefrontRow = log.getByRole("row").filter({ hasText: STOREFRONT_MESSAGE });
  await expect(storefrontRow).toContainText("Online Store");
  await expect(storefrontRow).toContainText("App");
  const tokenRow = log.getByRole("row").filter({ hasText: TOKEN_MESSAGE });
  await expect(tokenRow).toContainText(TOKEN_APP);

  // The filter offers the apps by name, and picking one keeps that app's row and leaves the other
  // behind. Both halves have to be asserted against the *filtered* page: the select navigates in a
  // transition, so the old rows are still on screen for a moment, and a filter that returned nothing
  // at all would satisfy "the other one is gone" on its own. So: wait for the filtered URL, then
  // count the rows that survived.
  await page.getByLabel("Made by").selectOption({ label: TOKEN_APP });
  await expect(page).toHaveURL(/[?&]user=app%3A/);
  await expect(log.getByRole("row").filter({ hasText: TOKEN_MESSAGE })).toHaveCount(1);
  // the header row and that one match, and nothing else
  await expect(log.getByRole("row")).toHaveCount(2);
  await expect(page.getByText(STOREFRONT_MESSAGE)).toHaveCount(0);

  // and the broad bucket still holds both, as it always did
  await page.getByLabel("Made by").selectOption("system");
  await expect(page.getByText(TOKEN_MESSAGE)).toBeVisible();
  await expect(page.getByText(STOREFRONT_MESSAGE)).toBeVisible();
});
