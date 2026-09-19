import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";
import { storefrontUrl } from "./urls";

/**
 * Settings › Customer accounts and what the storefront does with it: "required" sends a guest
 * from checkout to the code login and back, the checkout then shows the account (with Log out);
 * "don't use accounts" hides the storefront's Account links. Uses the seeded demo store and its
 * seed owner account (local test fixture).
 *
 * This file runs in its own Playwright project after every other suite ("exclusive-*"): while
 * accounts are required, nobody else can check out as a guest in the demo store.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const SETTINGS = "/store/demo/settings/customer-accounts";
const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data/mail");
const EMAIL = `required-${Date.now().toString(36)}@example.com`;
/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/** The login codes this file asks for, and nobody else's: the same family its SQL cleanup claims. */
const OURS = /^required-[0-9a-z]+@example\.com$/;

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

let before: string;

test.beforeAll(() => {
  before = sql(`select "customerAccounts" from "Store" where id = '${storeId()}'`);
});

test.afterAll(() => {
  sql(`update "Store" set "customerAccounts" = '${before}' where id = '${storeId()}'`);
  sql(`delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from "Customer" where email like 'required-%@example.com')`);
  sql(`delete from "Customer" where email like 'required-%@example.com'`);
  sql(`delete from "user" where email like 'required-%@example.com'`);
  sql(`delete from verification where identifier like 'sign-in-otp-required-%@example.com'`);
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

async function loginOwner(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(SETTINGS)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  // the first visit may wait for the dev server to compile the page
  await expect(page).toHaveURL(new RegExp(`${SETTINGS}$`), { timeout: 60_000 });
}

async function choose(page: Page, label: string) {
  await page.goto(SETTINGS);
  const radio = page.getByRole("radio", { name: label });
  if (await radio.isChecked()) return;
  await radio.check();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Customer accounts saved")).toBeVisible();
}

function newestCode(email: string, since: number) {
  for (const f of readdirSync(MAIL_DIR).filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since).sort().reverse()) {
    try {
      const mail = JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as { to: string; subject: string };
      const match = mail.to.includes(email) ? /^(\d{6}) is your .+ login code$/.exec(mail.subject) : null;
      if (match) return match[1];
    } catch {
      // still being written
    }
  }
  return null;
}

test("required accounts: checkout sends a guest to the code login and back, with the account shown", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await loginOwner(page);
  await expect(page.getByRole("heading", { name: "Customer accounts", level: 1 })).toBeVisible();
  await choose(page, "Accounts are required");

  // a guest shopper in a fresh browser context
  const shopper = await (await browser.newContext()).newPage();
  await shopper.goto(`${STOREFRONT}/products/stoneware-mug`);
  await shopper.getByRole("button", { name: "Add to cart" }).click();
  await expect(shopper.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await shopper.goto(`${STOREFRONT}/checkout`);
  await shopper.waitForURL(`${STOREFRONT}/account/login?next=%2Fcheckout`);
  // the login page says why it is asking: the shopper did not choose to be here
  await expect(shopper.getByText(/asks you to log in before checking out/)).toBeVisible();

  const since = Date.now() - 1000;
  await shopper.getByLabel("Email").fill(EMAIL);
  await shopper.getByRole("button", { name: "Continue" }).click();
  let code: string | null = null;
  await expect.poll(() => (code = newestCode(EMAIL, since)), { message: "login code email" }).not.toBeNull();
  await shopper.getByLabel("6-digit code").fill(code!);
  await shopper.getByRole("button", { name: "Log in", exact: true }).click();

  // back at checkout, as the customer
  await shopper.waitForURL(`${STOREFRONT}/checkout`);
  const contact = shopper.getByRole("region", { name: "Contact" }).or(shopper.locator("section[aria-labelledby=contact-h]"));
  await expect(contact.getByText(EMAIL)).toBeVisible();
  await expect(contact.getByRole("textbox", { name: "Email" })).toHaveCount(0);

  // logging out while accounts are required clears the checkout, so it is asked for first
  await contact.getByRole("button", { name: "Log out", exact: true }).click();
  await expect(contact.getByText(/Logging out clears this checkout/)).toBeVisible();
  await contact.getByRole("button", { name: "Stay logged in" }).click();
  await expect(contact.getByText(EMAIL)).toBeVisible();

  // and once confirmed, it does what it warned about: back to the login
  await contact.getByRole("button", { name: "Log out", exact: true }).click();
  await contact.getByRole("button", { name: "Log out anyway" }).click();
  await shopper.waitForURL(/\/account\/login\?next=%2Fcheckout$/);
  await shopper.context().close();
});

test("no accounts: the storefront has no Account links and checkout offers no login", async ({ page, browser }) => {
  await loginOwner(page);
  await choose(page, "Don't use accounts");
  const shopper = await (await browser.newContext()).newPage();
  await shopper.goto(`${STOREFRONT}/products/stoneware-mug`);
  await expect(shopper.getByRole("link", { name: "Account", exact: true })).toHaveCount(0);
  await shopper.getByRole("button", { name: "Add to cart" }).click();
  await expect(shopper.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await shopper.goto(`${STOREFRONT}/checkout`);
  await expect(shopper.getByRole("textbox", { name: "Email" })).toBeVisible();
  await expect(shopper.getByRole("link", { name: "Log in" })).toHaveCount(0);
  await shopper.context().close();

  // optional accounts: the link is back
  await choose(page, "Accounts are optional");
  const again = await (await browser.newContext()).newPage();
  await again.goto(`${STOREFRONT}/products/stoneware-mug`);
  await expect(again.getByRole("link", { name: "Account", exact: true })).toBeVisible();
  await again.context().close();
});
