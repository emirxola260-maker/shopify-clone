import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Orders › Fulfill items: a real order (placed through the order writer by
 * scripts/create-test-order.ts) is fulfilled in two steps with tracking. Checks the order page
 * status after each step and after reload, the service error shown inline on a stale form, the
 * empty state once everything shipped, the on-hold banner, and the shipping confirmation emails
 * the job runner writes to .data/mail. Uses the seeded demo store and its seed owner account
 * (local test fixture).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const ROOT = process.cwd();
const MAIL_DIR = path.join(ROOT, ".data", "mail");
const OWNER = { email: "owner@example.com", password: "password123" };
const BUYER = "buyer@example.com";

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type MailFile = { to: string[]; subject: string; html: string; sentAt: string };

/** Place an order in the demo store through the real order writer. */
function createOrder(opts: { payment: "manual" | "paid"; lines: number; quantity: number }): PlacedOrder {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: "demo", email: BUYER, ...opts })], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
}

/** Test setup only: put every fulfillment order of an order on hold (a fraud hold staff would add). */
function holdFulfillmentOrders(orderId: string, notes: string) {
  const code = `import(${JSON.stringify(path.join(ROOT, "src/server/db.ts"))}).then(async ({ db }) => {
    const fos = await db.fulfillmentOrder.findMany({ where: { orderId: ${JSON.stringify(orderId)} } });
    for (const fo of fos) {
      await db.fulfillmentHold.create({ data: { storeId: fo.storeId, fulfillmentOrderId: fo.id, reason: "HIGH_RISK_OF_FRAUD", reasonNotes: ${JSON.stringify(notes)} } });
      await db.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: "ON_HOLD" } });
    }
    await db.$disconnect();
  });`;
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
}

/** Shipping confirmation emails (SHIPPING_CONFIRMATION) for an order, written since `since`. */
function shippingEmails(orderName: string, since: number): MailFile[] {
  const subject = `A shipment from order ${orderName} is on the way`;
  let files: string[] = [];
  try {
    files = readdirSync(MAIL_DIR).filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since - 1000);
  } catch {
    return [];
  }
  return files
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as MailFile;
      } catch {
        return null; // being written right now
      }
    })
    .filter((m): m is MailFile => m?.subject === subject);
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/);
}

const visibleText = (page: Page, text: string, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();

test("fulfill items: partial with tracking, then the rest; order status, stale form, shipping emails", async ({ page, request }) => {
  test.setTimeout(240_000);
  const since = Date.now();
  const run = since.toString(36).toUpperCase();
  const firstTracking = `1ZE2E${run}A`;
  const secondTracking = `7788${since}`;
  const order = createOrder({ payment: "paid", lines: 2, quantity: 2 });
  const orderUrl = `/store/demo/orders/${order.orderId}`;
  const fulfillUrl = `${orderUrl}/fulfill`;
  const onOrderPage = new RegExp(`${orderUrl}$`);

  await login(page);

  // ── the page: every remaining line defaults to its remaining quantity ──
  await page.goto(fulfillUrl);
  await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
  await expect(visibleText(page, order.name, true)).toBeVisible();
  const qty = page.getByRole("spinbutton", { name: /^Quantity to fulfill for / }).filter({ visible: true });
  await expect(qty).toHaveCount(2);
  await expect(qty.nth(0)).toHaveValue("2");
  await expect(qty.nth(1)).toHaveValue("2");
  await expect(page.getByText("of 2", { exact: true }).filter({ visible: true })).toHaveCount(2);
  await expect(visibleText(page, "Location: Shop location", true)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tracking information" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Shipping address" })).toBeVisible();
  await expect(visibleText(page, "1 Main St", true)).toBeVisible();
  await expect(visibleText(page, "Standard", true)).toBeVisible();
  await expect(visibleText(page, "4 of 4 items", true)).toBeVisible();
  const notify = page.getByRole("checkbox", { name: "Send a notification to the customer" });
  await expect(notify).toBeChecked();
  const fulfillButton = page.getByRole("button", { name: "Fulfill items", exact: true });

  // nothing selected → nothing to submit
  await qty.nth(0).fill("0");
  await qty.nth(1).fill("0");
  await expect(visibleText(page, "0 of 4 items", true)).toBeVisible();
  await expect(fulfillButton).toBeDisabled();

  // ── first fulfillment: 1 of 2 units of the first line, with UPS tracking ──
  await qty.nth(0).fill("1");
  await expect(visibleText(page, "1 of 4 items", true)).toBeVisible();
  await page.getByLabel("Tracking number", { exact: true }).fill(firstTracking);
  await page.getByLabel("Shipping carrier", { exact: true }).selectOption("UPS");
  await expect(visibleText(page, "Optional. Leave blank to link to the UPS tracking page.", true)).toBeVisible();
  // an invalid tracking URL is reported next to the field and nothing is saved
  await page.getByLabel("Tracking URL", { exact: true }).fill("not a url");
  await fulfillButton.click();
  await expect(visibleText(page, "Enter a valid URL, like https://example.com/track/123", true)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${fulfillUrl}$`));
  await page.getByLabel("Tracking URL", { exact: true }).fill("");
  await fulfillButton.click();

  await expect(page).toHaveURL(onOrderPage);
  await expect(visibleText(page, "1 item fulfilled", true)).toBeVisible(); // toast
  await expect(visibleText(page, "Partially fulfilled", true)).toBeVisible();
  await expect(visibleText(page, firstTracking)).toBeVisible();
  await page.reload();
  await expect(visibleText(page, "Partially fulfilled", true)).toBeVisible();
  await expect(visibleText(page, firstTracking)).toBeVisible();

  // ── back on the fulfill page the defaults are what's left ──
  await page.goto(fulfillUrl);
  await expect(qty).toHaveCount(2);
  await expect(qty.nth(0)).toHaveValue("1");
  await expect(qty.nth(1)).toHaveValue("2");
  await expect(visibleText(page, "3 of 3 items", true)).toBeVisible();
  await expect(visibleText(page, "1 of 2 already fulfilled or removed", true)).toBeVisible();
  await expect(page.getByLabel("Tracking number", { exact: true })).toHaveValue("");

  // ── a second tab fulfills the rest first (FedEx, custom URL) ──
  const other = await page.context().newPage();
  await other.goto(fulfillUrl);
  await expect(other.getByRole("spinbutton", { name: /^Quantity to fulfill for / }).filter({ visible: true })).toHaveCount(2);
  await other.getByLabel("Tracking number", { exact: true }).fill(secondTracking);
  await other.getByLabel("Shipping carrier", { exact: true }).selectOption("Other");
  await other.getByLabel("Carrier name", { exact: true }).fill("E2E Couriers");
  await other.getByLabel("Tracking URL", { exact: true }).fill(`https://track.example.com/${secondTracking}`);
  await other.getByRole("button", { name: "Fulfill items", exact: true }).click();
  await expect(other).toHaveURL(onOrderPage);
  await expect(visibleText(other, "Fulfilled", true)).toBeVisible();
  await expect(visibleText(other, secondTracking)).toBeVisible();
  await other.close();

  // ── the first tab is now stale: the service's error shows inline and nothing moves ──
  await fulfillButton.click();
  await expect(page.getByRole("alert").filter({ hasText: "left to fulfill" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${fulfillUrl}$`));
  await page.reload();
  await expect(page.getByRole("heading", { name: "All items have been fulfilled" })).toBeVisible();
  await page.getByRole("link", { name: "Back to order" }).click();
  await expect(page).toHaveURL(onOrderPage);
  await expect(visibleText(page, "Fulfilled", true)).toBeVisible();
  await expect(visibleText(page, firstTracking)).toBeVisible();
  await expect(visibleText(page, secondTracking)).toBeVisible();

  // ── shipping confirmation emails (SHIPPING_CONFIRMATION), one per fulfillment ──
  const secret = process.env.CRON_SECRET;
  expect(secret, "CRON_SECRET in .env.local").toBeTruthy();
  await expect
    .poll(
      async () => {
        const res = await request.get("/api/cron/jobs", { headers: { Authorization: `Bearer ${secret}` } });
        expect(res.status()).toBe(200);
        return shippingEmails(order.name, since).length;
      },
      { timeout: 60_000, intervals: [1_000, 2_000, 3_000] },
    )
    .toBe(2);
  const mails = shippingEmails(order.name, since);
  expect(mails.every((m) => m.to.includes(BUYER))).toBe(true);
  const first = mails.find((m) => m.html.includes(firstTracking));
  const second = mails.find((m) => m.html.includes(secondTracking));
  expect(first, "email with the UPS tracking number").toBeTruthy();
  expect(second, "email with the custom carrier tracking number").toBeTruthy();
  // UPS numbers link to the carrier's tracking page when no URL is entered
  expect(first!.html).toContain(`https://www.ups.com/track?tracknum=${firstTracking}`);
  expect(second!.html).toContain(`https://track.example.com/${secondTracking}`);
  expect(second!.html).toContain("E2E Couriers");
});

test("fulfill items: a held fulfillment shows the hold reason and can't be fulfilled", async ({ page }) => {
  test.setTimeout(120_000);
  const order = createOrder({ payment: "manual", lines: 1, quantity: 1 });
  holdFulfillmentOrders(order.orderId, "Card flagged by the bank");

  await login(page);
  await page.goto(`/store/demo/orders/${order.orderId}/fulfill`);
  await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
  await expect(visibleText(page, "This fulfillment is on hold", true)).toBeVisible();
  await expect(visibleText(page, "Reason: High risk of fraud — Card flagged by the bank", true)).toBeVisible();
  await expect(visibleText(page, "Release the hold on the order page before fulfilling these items.", true)).toBeVisible();
  await expect(visibleText(page, "On hold", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Fulfill items", exact: true })).toBeDisabled();

  // an unknown fulfillment order id is a 404, not somebody else's items
  await page.goto(`/store/demo/orders/${order.orderId}/fulfill?fo=00000000-0000-0000-0000-000000000000`);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
});
