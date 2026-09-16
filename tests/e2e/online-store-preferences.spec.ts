import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Online Store › Preferences: the home page's search listing, and the password page in front of a
 * store that isn't open yet. Runs against a store of its own — closing a store to the public is not
 * something to do to the shared demo store while other suites are shopping in it.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const EMAIL = `e2e-prefs-${run}@example.com`;
const PASSWORD = `pw-${run}-Aa1!`;
const STORE = { name: `Preferences ${run}`, handle: `prefs-${run}` };
const SHOP_PASSWORD = "open-sesame";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

test.afterAll(() => {
  sql(`delete from organization where slug = '${STORE.handle}'`);
  sql(`delete from "user" where email = '${EMAIL}'`);
});

test("a store can be closed with a password, and says what it wants search engines to show", async ({ page, browser }) => {
  test.setTimeout(240_000);

  // a throwaway account with a store of its own
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Preferences Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  const STOREFRONT = storefrontUrl(STORE.handle);
  await page.goto(`/store/${STORE.handle}/online-store/preferences`);
  await expect(page.getByRole("heading", { name: "Preferences", level: 1 })).toBeVisible({ timeout: 60_000 });

  // the home page's search listing
  await page.getByLabel("Home page title").fill(`${STORE.name} — handmade in the studio`);
  await page.getByLabel("Home page meta description").fill("Small-batch homeware, made to last.");
  const saveBar = page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" });
  const save = async () => {
    await saveBar.click();
    await expect(page.getByText("Preferences saved")).toBeVisible();
    // the toast outlives the save; let it go before the next one so it can't be mistaken for it
    await expect(page.getByText("Preferences saved")).toBeHidden({ timeout: 30_000 });
  };
  await save();

  const shopper = await (await browser.newContext()).newPage();
  await shopper.goto(STOREFRONT);
  await expect(shopper).toHaveTitle(`${STORE.name} — handmade in the studio`);
  await expect(shopper.getByRole("banner").getByRole("link", { name: STORE.name })).toBeVisible();

  // close the store
  await page.getByLabel("Restrict access to visitors with the password").check();
  // by id: the sign-up form this test came through is still mounted, with a "Password" of its own
  await page.locator("#storefront-password").fill(SHOP_PASSWORD);
  await page.getByLabel("Message for your visitors").fill("We open on Friday. Come back then!");
  await save();

  expect(sql(`select "passwordEnabled"::text from "Store" where id in (select id from organization where slug = '${STORE.handle}')`)).toBe("true");
  // the shopper is sent to the password page, wherever they go
  await shopper.goto(`${STOREFRONT}/collections/all`);
  await shopper.waitForURL(`${STOREFRONT}/password`);
  await expect(shopper.getByRole("heading", { name: "Opening soon" })).toBeVisible();
  await expect(shopper.getByText("We open on Friday. Come back then!")).toBeVisible();
  await shopper.goto(STOREFRONT);
  await shopper.waitForURL(`${STOREFRONT}/password`);

  // the wrong password gets nowhere
  await shopper.getByLabel("Password").fill("not-it");
  await shopper.getByRole("button", { name: "Enter" }).click();
  await expect(shopper.locator("#password-error")).toHaveText("That password doesn't match");
  expect(new URL(shopper.url()).pathname).toBe("/password");

  // the right one opens the store, and keeps it open
  await shopper.getByLabel("Password").fill(SHOP_PASSWORD);
  await shopper.getByRole("button", { name: "Enter" }).click();
  await expect(shopper.getByRole("banner").getByRole("link", { name: STORE.name })).toBeVisible({ timeout: 30_000 });
  await shopper.goto(`${STOREFRONT}/collections/all`);
  await expect(shopper.getByRole("banner")).toBeVisible();
  expect(new URL(shopper.url()).pathname).toBe("/collections/all");

  // somebody else still sees the curtain
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(STOREFRONT);
  await stranger.waitForURL(`${STOREFRONT}/password`);
  await stranger.context().close();

  // and opening the store again lets everyone in
  await page.getByLabel("Restrict access to visitors with the password").uncheck();
  await save();
  const returning = await (await browser.newContext()).newPage();
  await returning.goto(STOREFRONT);
  await expect(returning.getByRole("banner").getByRole("link", { name: STORE.name })).toBeVisible({ timeout: 30_000 });
  await returning.context().close();
  await shopper.context().close();
});
