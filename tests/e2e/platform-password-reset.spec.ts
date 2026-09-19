import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Platform password reset: "Forgot your password?" emails a one-hour link, the link sets a new
 * password, the old one stops working. Also: an unknown email gets the same answer, a used link
 * can't be reused, and ?next never leaves the site. Uses a throwaway user that is deleted afterwards.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const MAIL_DIR = path.join(process.cwd(), ".data/mail");
const run = Date.now().toString(36);
const EMAIL = `reset-${run}@example.com`;
/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/**
 * The addresses this file asks for reset links for — the same family its SQL cleanup claims. The
 * `nobody-` address it also types is deliberately left out: the test's whole point is that nothing
 * is ever mailed to it, so there is nothing of ours there to delete.
 */
const OURS = /^reset-[0-9a-z]+@example\.com$/;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

test.afterAll(() => {
  sql(`delete from "user" where email like 'reset-%@example.com'`);
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

type Mail = { to: string; subject: string; html: string; text?: string };

function resetLinks(email: string, since: number) {
  const links: string[] = [];
  for (const f of readdirSync(MAIL_DIR).filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since).sort().reverse()) {
    let mail: Mail;
    try {
      mail = JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8"));
    } catch {
      continue;
    }
    if (!mail.to.includes(email) || !/^Reset your .+ password$/.test(mail.subject)) continue;
    const href = /href="([^"]+)"/.exec(mail.html)?.[1];
    if (href) links.push(href.replace(/&amp;/g, "&"));
  }
  return links;
}

test("forgot password: email link sets a new password; the old one and the used link stop working", async ({ page }) => {
  // a user with a password (signs up, then logs out)
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Reset Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("first-password-1");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/);
  await page.context().clearCookies();

  // unknown email: same neutral answer, nothing sent
  const since = Date.now() - 1000;
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await page.getByLabel("Email").fill(`nobody-${run}@example.com`);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText(`If an account exists for nobody-${run}@example.com`);

  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText(`If an account exists for ${EMAIL}`);
  let links: string[] = [];
  await expect.poll(() => (links = resetLinks(EMAIL, since)).length, { message: "reset email" }).toBeGreaterThan(0);
  expect(resetLinks(`nobody-${run}@example.com`, since)).toEqual([]);

  // the link lands on the form with a token
  await page.goto(links[0]!);
  await expect(page).toHaveURL(/\/reset-password\?token=/);
  const resetUrl = page.url();
  await page.getByLabel("New password", { exact: true }).fill("second-password-2");
  await page.getByLabel("Confirm new password").fill("something-else");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("The passwords don't match")).toBeVisible();
  await page.getByLabel("Confirm new password").fill("second-password-2");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("status")).toContainText("Your password was changed");

  // a used link can't be used again
  await page.goto(resetUrl);
  await page.getByLabel("New password", { exact: true }).fill("third-password-3");
  await page.getByLabel("Confirm new password").fill("third-password-3");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("This reset link is invalid or has expired")).toBeVisible();

  // old password refused, new one works; a ?next pointing off-site is ignored
  await page.goto(`/login?next=${encodeURIComponent("//evil.example/steal")}`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("first-password-1");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator("form").getByText(/invalid/i)).toBeVisible();
  await page.getByLabel("Password").fill("second-password-2");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/localhost:\d+\/stores$|\/stores$/, { timeout: 60_000 });
  expect(new URL(page.url()).host).not.toContain("evil.example");
});

test("a bad reset link explains itself", async ({ page }) => {
  await page.goto("/reset-password?error=INVALID_TOKEN");
  await expect(page.getByText("This reset link is invalid or has expired.")).toBeVisible();
  await page.getByRole("link", { name: "Send a new link" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
});
