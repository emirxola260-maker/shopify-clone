import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";
import { storefrontUrl } from "./urls";

/**
 * Account › Reviews, end to end: a signed-in customer reads the review they left, rewrites it — which
 * sends it back to the store for approval — and then takes it back.
 *
 * What only a browser can prove here, and the reason this file exists beside the integration suite:
 * that the page renders behind `requireCustomer`, that the edit form is the storefront's own review
 * form in its `existing` mode, and that both Server Actions reach the service with the session's
 * customer rather than anything the client sent. The ownership rule itself — a customer may only ever
 * touch their own review — is proven against the database in tests/integration/reviews.test.ts, which
 * can try another customer's id; a browser cannot even ask for one.
 *
 * Against the shared demo store, so it needs no signup: it creates one customer (by logging in), one
 * review row, and deletes both. The review is written straight to the table rather than through
 * `submitReview` on purpose — the service arms a STAFF_NEW_REVIEW job in the same transaction, and a
 * job the dev server's queue drains mid-run would mail the demo store and leave a delivery row behind
 * for whatever settings spec runs next.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data", "mail");
const run = Date.now().toString(36);
const EMAIL = `acctrev-${run}@example.com`;
const AUTHOR = `Ada ${run}`;
const FIRST_BODY = `The cotton is heavier than I expected (${run}).`;
const REWRITTEN_BODY = `On second thought the collar stretched (${run}).`;
const startedAt = Date.now() - 1;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL!}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

/** The demo store's id, and a product of it a shopper could be looking at. */
const storeId = () => sql(`select id from organization where slug = 'demo'`);
const product = (store: string) => sql(`select id || '|' || title from "Product" where "storeId" = '${store}' and status = 'ACTIVE' and "publishedAt" is not null order by "createdAt" limit 1`).split("|");

/** Login codes emailed to this address since a moment, newest first. */
function loginCodes(since: number) {
  const codes: string[] = [];
  for (const file of readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()) {
    try {
      const mail = JSON.parse(readFileSync(path.join(MAIL_DIR, file), "utf8")) as { to: string[]; subject: string };
      const match = mail.to.includes(EMAIL) ? /^(\d{6}) is your .+ login code$/.exec(mail.subject) : null;
      if (match) codes.push(match[1]!);
    } catch {
      // still being written; the poll below comes back
    }
  }
  return codes;
}

async function logIn(page: Page) {
  const since = Date.now() - 1000;
  await page.goto(`${STOREFRONT}/account/login`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(`We sent a code to ${EMAIL}`)).toBeVisible();
  let codes: string[] = [];
  await expect.poll(() => (codes = loginCodes(since)).length, { message: `a login code for ${EMAIL}` }).toBeGreaterThan(0);
  await page.getByLabel("6-digit code").fill(codes[0]!);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForURL(`${STOREFRONT}/account`);
}

test.afterAll(() => {
  // the address is this file's alone, and every row below hangs off it
  if (!/^acctrev-[a-z0-9]+@example\.com$/.test(EMAIL)) return;
  sql(`delete from "Review" where "customerId" in (select id from "Customer" where email = '${EMAIL}')`);
  sql(`delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from "Customer" where email = '${EMAIL}')`);
  // …and the two PRODUCT events the rewrite and the withdrawal write. They hang off the demo store's
  // own product rather than off anything this file created, so the run marker in the author name —
  // which both messages carry — is what makes them ours to delete.
  sql(`delete from "Event" where "subjectType" = 'PRODUCT' and action in ('review_revised','review_withdrawn') and message like '%${run}%'`);
  sql(`delete from "Customer" where email = '${EMAIL}'`);
  sql(`delete from "user" where email = '${EMAIL}'`); // sessions and accounts cascade
  sql(`delete from verification where identifier = 'sign-in-otp-${EMAIL}'`);
  sweepDevMail(startedAt, (to) => to.includes(EMAIL));
});

test("a customer reads, rewrites and withdraws their own review", async ({ page }) => {
  test.setTimeout(150_000);
  const store = storeId();
  const [productId, productTitle] = product(store);
  await logIn(page);

  // the account navigation now has a fourth section, and it is empty until they write something
  const nav = page.getByRole("navigation", { name: "Account" });
  await nav.getByRole("link", { name: "Reviews" }).click();
  await page.waitForURL(`${STOREFRONT}/account/reviews`);
  await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible();
  await expect(page.getByText("You haven't written any reviews yet.")).toBeVisible();

  // a review of theirs, published — the state where a rewrite has something to take back
  const customerId = sql(`select id from "Customer" where email = '${EMAIL}'`);
  expect(customerId).not.toBe("");
  sql(
    `insert into "Review" (id, "storeId", "productId", "customerId", rating, title, body, "authorName", email, status, "verifiedPurchase", "publishedAt", "createdAt", "updatedAt")
     values (gen_random_uuid()::text, '${store}', '${productId}', '${customerId}', 5, 'Worth it', '${FIRST_BODY}', '${AUTHOR}', '${EMAIL}', 'PUBLISHED', false, (now() at time zone 'UTC'), (now() at time zone 'UTC'), (now() at time zone 'UTC'))`,
  );

  await page.reload();
  const row = page.getByRole("listitem").filter({ hasText: FIRST_BODY });
  await expect(row).toContainText(productTitle);
  await expect(row).toContainText("Published");

  // rewriting it: the same three fields, and neither the name nor the address is on the form
  await row.getByRole("button", { name: "Edit" }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Save changes" }) });
  await expect(form.getByText(`Shown with your review as ${AUTHOR}`)).toBeVisible();
  await expect(form.getByLabel("Email")).toHaveCount(0);
  await expect(form.getByRole("textbox", { name: "Your review" })).toHaveValue(FIRST_BODY);
  await form.getByRole("textbox", { name: "Your review" }).fill(REWRITTEN_BODY);
  await form.getByRole("radio", { name: "2 — Not great" }).check();
  await form.getByRole("button", { name: "Save changes" }).click();

  const rewritten = page.getByRole("listitem").filter({ hasText: REWRITTEN_BODY });
  await expect(rewritten).toBeVisible();
  // back to the moderation queue, which is the point: published words cannot be swapped out silently
  await expect(rewritten).toContainText("Pending");
  expect(sql(`select status || '|' || ("publishedAt" is null) || '|' || rating from "Review" where "customerId" = '${customerId}'`)).toBe("PENDING|true|2");

  // withdrawing it asks first, and the row is gone for good
  await rewritten.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Remove this review?")).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(page.getByText("You haven't written any reviews yet.")).toBeVisible();
  expect(sql(`select count(*) from "Review" where "customerId" = '${customerId}'`)).toBe("0");
});
