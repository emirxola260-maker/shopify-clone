import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";
import { storefrontUrl } from "./urls";

/**
 * Products › Gift cards: issue a card (the code is shown once), read it back on the card page,
 * adjust its balance, deactivate and reactivate it, resend it by email, and spend it at the demo
 * storefront's checkout. Also creates a gift card product with two denominations.
 * Uses the seeded demo store and its seed owner account (local test fixture); everything it
 * creates (gift cards, their events, the product) is removed again.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const GIFT_CARDS = "/store/demo/products/gift-cards";
const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data/mail");
const run = Date.now().toString(36);
const NOTE = `E2E gift card ${run}`;
const RECIPIENT = `gc-${run}@example.com`;
const PRODUCT_TITLE = `E2E Gift card ${run}`;
/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/** Both addresses a gift card goes to here — the issue and the resend — and the family afterAll claims. */
const OURS = /^gc-(resend-)?[0-9a-z]+@example\.com$/;

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

test.afterAll(() => {
  // gift cards this run created (their transactions and events go with them)
  const ids = sql(`select id from "GiftCard" where note like 'E2E gift card %' or "recipientEmail" like 'gc-%@example.com'`).split("\n").filter(Boolean);
  if (ids.length) {
    const list = ids.map((id) => `'${id}'`).join(",");
    sql(`delete from "Event" where "subjectType" = 'GIFT_CARD' and "subjectId" in (${list})`);
    sql(`delete from "GiftCard" where id in (${list})`);
  }
  execSync(`pnpm exec tsx --conditions=react-server tests/support/cleanup-demo.ts '{"products":["e2e-gift-card-"]}'`, { stdio: "ignore" });
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(GIFT_CARDS)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${GIFT_CARDS}$`), { timeout: 60_000 });
}

function mailTo(email: string, since: number) {
  return readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as { to: string; subject: string; html: string };
      } catch {
        return null;
      }
    })
    .filter((m): m is { to: string; subject: string; html: string } => Boolean(m?.to.includes(email)));
}

const runJobs = () => execSync(`curl -s -m 120 -H "Authorization: Bearer ${process.env.CRON_SECRET}" http://localhost:3210/api/cron/jobs`, { encoding: "utf8" });

test("gift cards: issue, adjust, deactivate, resend and spend at checkout", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await login(page);
  const since = Date.now() - 1000;

  // ── issue a $25 card for a recipient, emailed right away ──
  await page.getByRole("link", { name: "Issue gift card" }).click();
  await expect(page.getByRole("heading", { name: "Issue gift card", level: 1 })).toBeVisible();
  await page.getByRole("radiogroup", { name: "Initial value" }).getByText("$25", { exact: true }).click();
  await page.locator("#gift-card-recipient-email").fill(RECIPIENT);
  await page.locator("#gift-card-note").fill(NOTE);
  await page.getByRole("checkbox", { name: /Send the gift card/ }).click();
  await page.getByRole("button", { name: "Issue gift card" }).click();

  await expect(page.getByRole("heading", { name: "Gift card issued", level: 1 })).toBeVisible();
  const code = (await page.getByRole("status", { name: "Gift card code" }).or(page.locator("output[aria-label='Gift card code']")).innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}( [A-Z0-9]{4}){3}$/);
  const last4 = code.slice(-4);

  // the email carries the full code
  runJobs();
  await expect.poll(() => mailTo(RECIPIENT, since).length, { message: "gift card email" }).toBeGreaterThan(0);
  const mail = mailTo(RECIPIENT, since)[0]!;
  expect(mail.subject).toMatch(/gift card/i);
  expect(mail.html.replace(/<[^>]+>/g, "")).toContain(code);

  // ── the card page ──
  await page.getByRole("button", { name: "View gift card" }).click();
  await expect(page).toHaveURL(/\/products\/gift-cards\/[0-9a-f-]{36}$/);
  const cardUrl = page.url();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`•••• ${last4}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Active");
  await expect(page.getByText("$25.00").first()).toBeVisible();
  // the full code is never shown again
  expect(await page.getByText(code, { exact: false }).count()).toBe(0);
  const transactions = page.locator("section").filter({ has: page.getByRole("heading", { name: "Transactions" }) });
  await expect(transactions.getByText("Issued")).toBeVisible();
  await expect(transactions.getByText("+$25.00")).toBeVisible();

  // ── adjust the balance ──
  await page.getByRole("button", { name: "Adjust balance" }).click();
  const adjust = page.getByRole("dialog");
  await adjust.getByLabel("Amount").fill("10");
  await adjust.getByRole("button", { name: "Adjust balance" }).click();
  await expect(adjust.getByText("Enter a reason for the adjustment")).toBeVisible();
  await adjust.getByLabel("Reason").fill("Goodwill top-up");
  await adjust.getByRole("button", { name: "Adjust balance" }).click();
  await expect(page.getByText("Balance adjusted to $35.00")).toBeVisible();
  await expect(transactions.getByText("Adjustment: Goodwill top-up")).toBeVisible();

  // ── details: expiry and note ──
  const details = page.locator("section").filter({ has: page.getByRole("heading", { name: "Details" }) });
  await details.getByRole("radio", { name: "Expires on" }).check();
  const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  await details.getByLabel("Expiry date").fill(nextYear);
  await details.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Gift card updated")).toBeVisible();
  await page.reload();
  await expect(details.getByRole("radio", { name: "Expires on" })).toBeChecked();
  await expect(details.getByLabel("Expiry date")).toHaveValue(nextYear);
  await expect(page.getByText(NOTE)).toBeVisible();

  // ── spend it at the storefront checkout ──
  const shopper = await (await browser.newContext()).newPage();
  await shopper.goto(`${STOREFRONT}/products/stoneware-mug`);
  await shopper.getByRole("button", { name: "Add to cart" }).click();
  await expect(shopper.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await shopper.goto(`${STOREFRONT}/checkout`);
  const summary = shopper.locator("dl").filter({ hasText: "Subtotal" }).first();
  const totalBefore = await summary.innerText();
  await shopper.getByRole("textbox", { name: /Discount code/ }).fill(code.toLowerCase());
  await shopper.getByRole("button", { name: "Apply" }).click();
  // $35 covers the whole order: nothing is left to pay, and the rest stays on the card
  await expect(summary.getByText(`Gift card •••• ${last4}`, { exact: true })).toBeVisible();
  await expect(shopper.getByText(/will remain on gift card •••• /)).toBeVisible();
  const totalRow = summary.locator("div").filter({ has: shopper.getByText("Total", { exact: true }) });
  await expect(totalRow).toContainText("$0.00");
  await expect(shopper.getByText("Paid by gift card")).toBeVisible();
  expect(await summary.innerText()).not.toBe(totalBefore);
  await shopper.getByRole("button", { name: `Remove gift card ending in ${last4}` }).click();
  await expect(summary.getByText(`Gift card •••• ${last4}`, { exact: true })).toHaveCount(0);
  await shopper.context().close();

  // ── deactivate and reactivate ──
  await page.goto(cardUrl);
  await page.getByRole("button", { name: "Deactivate" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Deactivated");
  await expect(page.getByRole("button", { name: "Resend" })).toBeDisabled();
  await page.getByRole("button", { name: "Reactivate" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reactivate" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Active");

  // ── resend to another address ──
  const resendSince = Date.now() - 1000;
  const other = `gc-resend-${run}@example.com`;
  await page.getByRole("button", { name: "Resend" }).click();
  const resend = page.getByRole("dialog");
  await resend.getByRole("radio", { name: "Another email" }).check();
  await resend.getByRole("textbox", { name: "Email" }).fill("not-an-email");
  await resend.getByRole("button", { name: "Send gift card" }).click();
  await expect(resend.getByText("Enter a valid email")).toBeVisible();
  await resend.getByRole("textbox", { name: "Email" }).fill(other);
  await resend.getByRole("button", { name: "Send gift card" }).click();
  await expect(page.getByText(`Gift card sent to ${other}`)).toBeVisible();
  runJobs();
  await expect.poll(() => mailTo(other, resendSince).length, { message: "resent gift card email" }).toBeGreaterThan(0);

  // the index lists it with its masked code, and the search finds it
  await page.goto(GIFT_CARDS);
  await page.getByLabel("Search gift cards").fill(last4);
  await expect(page.getByRole("table", { name: "Gift cards" }).getByText(`•••• ${last4}`)).toBeVisible();
});

test("gift cards: create a gift card product with two denominations", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.getByRole("button", { name: "Create gift card product" }).first().click();
  const dialog = page.getByRole("dialog");
  const amount = (n: number) => dialog.getByRole("textbox", { name: `Denomination ${n}` });
  // the dialog starts with four suggested denominations; keep two
  await expect(amount(4)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove denomination 4" }).click();
  await dialog.getByRole("button", { name: "Remove denomination 3" }).click();
  await dialog.getByRole("textbox", { name: "Title" }).fill(PRODUCT_TITLE);

  // the same amount twice is refused
  await amount(2).fill("10");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog.getByText("Each denomination can only be listed once")).toBeVisible();

  await amount(2).fill("50");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(page.getByText(`Gift card product “${PRODUCT_TITLE}” created`)).toBeVisible();
  await expect(page.getByRole("list", { name: "Gift card products" }).getByText(PRODUCT_TITLE)).toBeVisible();

  const handle = sql(`select handle from "Product" where title = '${PRODUCT_TITLE}'`);
  expect(handle).toMatch(/^e2e-gift-card-/);
  expect(sql(`select "isGiftCard" from "Product" where handle = '${handle}'`)).toBe("t");
  // gift cards are not shipped, not taxed and not stocked
  expect(sql(`select distinct i."requiresShipping"::text || ':' || v.taxable::text || ':' || i.tracked::text from "ProductVariant" v join "InventoryItem" i on i.id = v."inventoryItemId" join "Product" p on p.id = v."productId" where p.handle = '${handle}'`)).toBe("false:false:false");

  // it sells on the storefront
  await page.goto(`${STOREFRONT}/products/${handle}`);
  await expect(page.getByRole("heading", { level: 1, name: PRODUCT_TITLE })).toBeVisible();
  await expect(page.getByText("$10.00").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "$50", exact: true })).toBeVisible();
});
