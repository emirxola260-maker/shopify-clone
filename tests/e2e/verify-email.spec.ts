import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";

/**
 * The link in the welcome email.
 *
 * It used to point at `/api/auth/verify-email` with no callback, and that endpoint answers a
 * browser the way it answers a fetch: `{"status":true,"user":null}` when the token was good, and
 * 401 `{"message":"Invalid token"}` when it was not — a JSON blob as the first thing a new account
 * ever saw. The link now carries `callbackURL=/verify-email`, so both answers arrive at a page: one
 * that says the address is verified and points onward, or one that says the link is dead and asks
 * whether to send another.
 *
 * Signs up its own throwaway account and deletes it, along with the rate window its resend spends
 * and the mail it wrote to `.data/mail`.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const MAIL_DIR = path.join(process.cwd(), ".data/mail");
const run = Date.now().toString(36);
const EMAIL = `verify-${run}@example.com`;
/** Read before anything is sent, so the reads below never look at the whole directory. */
const startedAt = Date.now() - 1000;
const OURS = /^verify-[0-9a-z]+@example\.com$/;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

type Mail = { to: string | string[]; subject: string; html: string };

function readMail(since: number): Mail[] {
  const mail: Mail[] = [];
  for (const file of readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()) {
    try {
      mail.push(JSON.parse(readFileSync(path.join(MAIL_DIR, file), "utf8")) as Mail);
    } catch {
      // being written as we read it, or gone already
    }
  }
  return mail;
}

const recipients = (mail: Mail) => (Array.isArray(mail.to) ? mail.to : [mail.to]);

/** Every verification link mailed to this address since `since`, newest first. */
function verificationLinks(email: string, since: number): string[] {
  return readMail(since)
    .filter((m) => m.subject === "Verify your email address" && recipients(m).some((to) => to.includes(email)))
    .flatMap((m) => {
      const href = /href="([^"]+)"/.exec(m.html)?.[1];
      return href ? [href.replace(/&amp;/g, "&")] : [];
    });
}

test.afterAll(() => {
  sql(`delete from "user" where email like 'verify-%@example.com'`); // sessions and accounts cascade
  sql(`delete from "verification" where identifier like '%verify-%@example.com%'`);
  sql(`delete from "ApiRateWindow" where key like 'verify-email:%'`); // the window the resend spent
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

test("the welcome email's link lands on a page, not on JSON, and the account is signed in", async ({ page }) => {
  const since = Date.now() - 1000;
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Verify Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("verify-password-1");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/);

  let links: string[] = [];
  await expect.poll(() => (links = verificationLinks(EMAIL, since)).length, { message: "verification email" }).toBeGreaterThan(0);
  const link = links[0]!;
  expect(new URL(link).searchParams.get("callbackURL")).toBe("/verify-email");

  // clicked out of a mail client, which carries none of this browser's cookies: the endpoint signs
  // the account in itself (autoSignInAfterVerification) and the page is where it says so
  await page.context().clearCookies();
  await page.goto(link);
  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByText("Your email address is verified")).toBeVisible();
  await expect(page.locator("body")).not.toContainText('"status":true');
  await page.getByRole("link", { name: "Go to your stores" }).click();
  await expect(page).toHaveURL(/\/stores$/);
});

test("a dead verification link explains itself and asks whether to send another", async ({ page }) => {
  // the exact request that used to answer 401 {"message":"Invalid token"}
  await page.goto("/api/auth/verify-email?token=bogus&callbackURL=/verify-email");
  await expect(page).toHaveURL(/\/verify-email\?error=INVALID_TOKEN$/);
  await expect(page.getByText("That verification link is no longer valid")).toBeVisible();

  // the resend says the same thing for every address, so it answers nothing about who has an
  // account here — this one exists and is already verified, and reads identically
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByRole("button", { name: "Send a new link" }).click();
  await expect(page.getByRole("status")).toContainText(`If ${EMAIL} is waiting to be verified`);

  // and the other half of the pair, where the token was ours but too old
  await page.goto("/verify-email?error=TOKEN_EXPIRED");
  await expect(page.getByText("That verification link has expired")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send a new link" })).toBeVisible();
});
