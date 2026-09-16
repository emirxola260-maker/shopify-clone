import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Settings › Policies: write a policy from the starter text, save, see it on the storefront, then
 * unpublish it by emptying it. Uses the seeded demo store and its seed owner account (local test
 * fixture); only the Contact information policy is touched and its row is put back afterwards.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const POLICIES = "/store/demo/settings/policies";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

let before: string;

test.beforeAll(() => {
  before = sql(`select coalesce(body, '') from "ShopPolicy" where "storeId" = '${storeId()}' and type = 'CONTACT_INFORMATION'`);
});

test.afterAll(() => {
  // put the demo store's contact policy back the way it was
  const store = storeId();
  if (before) sql(`update "ShopPolicy" set body = '${before.replace(/'/g, "''")}' where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`);
  else sql(`delete from "ShopPolicy" where "storeId" = '${store}' and type = 'CONTACT_INFORMATION'`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(POLICIES)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${POLICIES}$`), { timeout: 60_000 });
}

test("policies: write from starter text, publish on the store, unpublish by emptying", async ({ page }) => {
  test.skip(Boolean(before), "the demo store already has a contact policy");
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
