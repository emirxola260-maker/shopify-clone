import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Settings › Policies: write a policy from the starter text, save, see it on the storefront, then
 * unpublish it by emptying it. Uses the seeded demo store and its seed owner account (local test
 * fixture); only the Contact information policy is touched.
 *
 * That row is captured and **deleted** before the first case and put back after the last one, which
 * is the one place in the suite where a spec mutates a seeded row it did not create. A completed run
 * — passing or failing — leaves the demo store exactly as it found it. A run that dies between the
 * two (SIGINT, a killed worker, `--max-failures`) does not: a hand-written contact policy on the
 * demo store is gone, and nothing outside this file can restore it.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const POLICIES = "/store/demo/settings/policies";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);
const quoted = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The demo store's contact policy as this run found it, or null when there was no row. */
let before: { title: string; body: string } | null = null;

test.beforeAll(() => {
  const store = storeId();
  // whether there is a row, asked of the id rather than of the title: `ShopPolicy.title` is a
  // non-null String with no default, so a row written by hand or by a script can carry "" — and a
  // truthy-title probe would read that as "no row", delete it here and never put it back.
  const found = sql(`select id from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`);
  before = found
    ? {
        title: sql(`select title from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`),
        body: sql(`select coalesce(body, '') from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`),
      }
    : null;
  // make the precondition rather than testing it: both cases below start from "Not published".
  // defaultPolicies() writes no CONTACT_INFORMATION row, so on a seeded store there is nothing to
  // delete — but a run killed between the save and the "unpublish by emptying" step leaves one, and
  // the first case used to skip itself for the rest of that checkout's life, reporting green while
  // running nothing. afterAll puts back whatever was found here, row or no row.
  sql(`delete from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`);
});

test.afterAll(() => {
  // put the demo store's contact policy back the way it was. Written as delete-then-insert rather
  // than an update, because beforeAll may have taken the row away and a case that failed before its
  // first save leaves none to update — the row has to come back whole, title and all.
  const store = storeId();
  sql(`delete from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`);
  if (before) {
    sql(
      `insert into "ShopPolicy" (id, "storeId", type, title, body, "createdAt", "updatedAt") values ('${randomUUID()}', '${store}', 'CONTACT_INFORMATION', ${quoted(before.title)}, ${quoted(before.body)}, (now() at time zone 'UTC'), (now() at time zone 'UTC'))`,
    );
  }
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(POLICIES)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${POLICIES}$`), { timeout: 60_000 });
}

test("policies: write from starter text, publish on the store, unpublish by emptying", async ({ page }) => {
  await login(page);
  await expect(page.getByRole("heading", { name: "Policies", level: 1 })).toBeVisible();
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Contact information" }) });
  await expect(card.getByText("Not published")).toBeVisible();

  await card.getByRole("button", { name: "Insert starter text" }).click();
  await expect(card.getByRole("textbox", { name: "Contact information" })).toContainText("Email:");
  await card.getByRole("textbox", { name: "Contact information" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Phone support on weekdays.");
  const bar = page.getByRole("region", { name: "Unsaved changes" });
  await bar.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Policies saved")).toBeVisible();
  await expect(bar).toBeHidden();
  await expect(card.getByRole("link", { name: /View on your store/ })).toBeVisible();

  // the storefront shows it (and a reload keeps it)
  await page.goto(`${storefrontUrl("demo")}/policies/contact-information`);
  await expect(page.getByRole("heading", { name: "Contact information" })).toBeVisible();
  await expect(page.getByText("Phone support on weekdays.")).toBeVisible();

  // empty it again: the storefront page is gone
  await page.goto(POLICIES);
  const editor = card.getByRole("textbox", { name: "Contact information" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await bar.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Policies saved")).toBeVisible();
  await expect(card.getByText("Not published")).toBeVisible();
  await page.goto(`${storefrontUrl("demo")}/policies/contact-information`);
  await expect(page.getByText("Phone support on weekdays.")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Contact information" })).toHaveCount(0);
});

test("policies: a discarded edit changes nothing", async ({ page }) => {
  await login(page);
  const refund = page.locator("section").filter({ has: page.getByRole("heading", { name: "Return and refund policy" }) });
  const editor = refund.getByRole("textbox", { name: "Return and refund policy" });
  const original = (await editor.textContent()) ?? "";
  await editor.click();
  await page.keyboard.type("Temporary text ");
  const bar = page.getByRole("region", { name: "Unsaved changes" });
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Discard" }).click();
  await expect(bar).toBeHidden();
  await expect(editor).toHaveText(original);
  await expect(editor).not.toContainText("Temporary text");
});
