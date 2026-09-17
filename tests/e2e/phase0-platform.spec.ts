import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Phase 0 "done when": sign up, create two stores, switch between them in the admin,
 * and each store's subdomain renders its own storefront.
 * Uses a throwaway account generated per run.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const email = `e2e-${run}@example.com`;
const password = `pw-${run}-Aa1!`;
const storeA = { name: `Alpha ${run}`, handle: `alpha-${run}` };
const storeB = { name: `Beta ${run}`, handle: `beta-${run}` };
const intruderEmail = `intruder-${run}@example.com`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

/**
 * Two accounts and two stores a run, none of it reused by the next one: without this the database
 * grew by two organizations and two users every time the suite ran, and this was the only spec in
 * the directory that swept nothing. The organizations go first — their `member` rows reference the
 * users.
 */
test.afterAll(() => {
  sql(`delete from organization where slug in ('${storeA.handle}', '${storeB.handle}')`);
  sql(`delete from "user" where email in ('${email}', '${intruderEmail}')`);
});

test("sign up, create two stores, switch, open storefronts", async ({ page }) => {
  // Sign up
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("E2E Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/);
  await expect(page.getByRole("heading", { name: "Create your first store" })).toBeVisible();
  await page.screenshot({ path: "test-results/phase0-01-empty-stores.png", fullPage: true });

  // Create store A
  for (const store of [storeA, storeB]) {
    await page.goto("/stores/new");
    await page.getByLabel("Store name").fill(store.name);
    await page.getByLabel("Store address").fill(store.handle);
    await page.getByRole("button", { name: "Create store" }).click();
    await expect(page).toHaveURL(new RegExp(`/store/${store.handle}$`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText("E2E");
  }
  await page.screenshot({ path: "test-results/phase0-02-admin-home.png", fullPage: true });

  // Store picker lists both
  await page.goto("/stores");
  await expect(page.getByText(storeA.name)).toBeVisible();
  await expect(page.getByText(storeB.name)).toBeVisible();
  await page.screenshot({ path: "test-results/phase0-03-store-picker.png", fullPage: true });

  // Switch via the topbar store switcher
  await page.goto(`/store/${storeA.handle}`);
  await page.getByRole("button", { name: new RegExp(storeA.name) }).click();
  await page.getByRole("menuitem", { name: storeB.name }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${storeB.handle}$`));
  await expect(page.getByText(`Here's what's happening with ${storeB.name} today.`)).toBeVisible();

  // Admin navigation reaches a section page
  await page.getByRole("link", { name: "Orders" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${storeB.handle}/orders$`));
  await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await page.screenshot({ path: "test-results/phase0-04-orders-placeholder.png", fullPage: true });

  // Each subdomain renders its own storefront (public, no session needed)
  for (const store of [storeA, storeB]) {
    await page.goto(`${storefrontUrl(store.handle)}/`);
    // new stores get the default theme; its header links the store name to the home page
    await expect(page.getByRole("banner").getByRole("link", { name: store.name })).toBeVisible();
  }

  // A signed-out visitor cannot open the admin
  await page.context().clearCookies();
  await page.goto(`/store/${storeA.handle}`);
  await expect(page).toHaveURL(/\/login/);
});

test("a user cannot open another user's store admin", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Intruder");
  await page.getByLabel("Email").fill(intruderEmail);
  await page.getByLabel("Password").fill(`pw-${run}-Bb2!`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/);
  // "demo" is owned by the seed user
  await page.goto("/store/demo");
  await expect(page).not.toHaveURL(/\/store\/demo$/);
});
