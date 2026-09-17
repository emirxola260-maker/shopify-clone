import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Analytics end to end: browsing the storefront records sessions, an order shows up in the
 * dashboard, and the numbers on screen match a SQL check over the same orders. Also opens a report
 * and downloads its CSV. Uses the seeded demo store and its seed owner account (local test fixture);
 * the order and the events it creates are removed afterwards.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const STOREFRONT = storefrontUrl("demo");
const run = Date.now().toString(36);
const BUYER = `analytics-${run}@example.com`;

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

let orderId = "";

test.afterAll(() => {
  if (orderId) {
    sql(`delete from "StorefrontEvent" where "orderId" = '${orderId}'`);
    sql(`delete from "NotificationDelivery" where "orderId" = '${orderId}'`);
    sql(`delete from "Event" where "subjectType" = 'ORDER' and "subjectId" = '${orderId}'`);
    execSync(`pnpm exec tsx --conditions=react-server tests/support/cancel-orders.ts '${JSON.stringify({ email: BUYER })}'`, { stdio: "ignore" });
  }
  sql(`delete from "Customer" where email = '${BUYER}'`);
  sql(`delete from "StorefrontEvent" where "visitorId" like 'v-e2e-%'`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent("/store/demo/analytics")}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/store\/demo\/analytics$/, { timeout: 60_000 });
}

test("analytics: browsing and buying show up, and the dashboard agrees with the database", async ({ page, browser }) => {
  test.setTimeout(180_000);

  // ── a shopper browses and buys ──
  const shopper = await (await browser.newContext()).newPage();
  await shopper.goto(`${STOREFRONT}/?utm_source=e2e-newsletter`);
  await shopper.goto(`${STOREFRONT}/products/stoneware-mug`);
  await shopper.getByRole("button", { name: "Add to cart" }).click();
  await expect(shopper.getByRole("dialog", { name: "Your cart" })).toBeVisible();
  await shopper.goto(`${STOREFRONT}/checkout`);
  await shopper.getByRole("textbox", { name: "Email" }).fill(BUYER);
  await shopper.getByLabel("Country/Region").selectOption("US");
  await shopper.getByLabel("First name").fill("Ana");
  await shopper.getByLabel("Last name").fill("Lytics");
  await shopper.getByLabel("Address", { exact: true }).fill("12 Market St");
  await shopper.getByLabel("City").fill("Springfield");
  await shopper.getByLabel("Postal code").fill("62701");
  await shopper.getByLabel("State", { exact: true }).selectOption("IL");
  for (const [label, value] of [["Company", "Analytics Ltd"], ["Apartment, suite, etc.", "Unit 2"], ["Phone", "+1 217 555 0100"]] as const) {
    const input = shopper.getByLabel(label, { exact: true });
    if (await input.isVisible()) await input.fill(value);
  }
  await shopper.getByRole("button", { name: "Continue to shipping" }).click();
  await expect(shopper.getByRole("radiogroup", { name: "Shipping method" })).toBeVisible();
  await shopper.getByText("Cash on Delivery (COD)").click();
  await shopper.getByRole("button", { name: "Complete order" }).click();
  await shopper.waitForURL(/\/orders\/[0-9a-f-]+$/, { timeout: 60_000 });
  await shopper.context().close();

  orderId = sql(`select id from "Order" where email = '${BUYER}' order by "createdAt" desc limit 1`);
  expect(orderId).not.toBe("");

  // the beacon recorded the visit, and the checkout recorded the funnel
  const store = storeId();
  await expect
    .poll(() => Number(sql(`select count(*) from "StorefrontEvent" where "storeId" = '${store}' and type = 'PAGE_VIEW' and "utmSource" = 'e2e-newsletter'`)), { message: "page view event" })
    .toBeGreaterThan(0);
  expect(Number(sql(`select count(*) from "StorefrontEvent" where "storeId" = '${store}' and type = 'CHECKOUT_COMPLETED' and "orderId" = '${orderId}'`))).toBeGreaterThan(0);

  // ── the dashboard ──
  const zoneOf = `(select "ianaTimezone" from "Store" where id = '${store}')`;
  const from = `((date_trunc('day', now() at time zone ${zoneOf}) at time zone ${zoneOf}) at time zone 'UTC')`;
  const ordersQuery = `select count(*) from "Order" o where o."storeId" = '${store}' and o.test = false and o."processedAt" >= ${from}`;
  const sessionsQuery = `select count(distinct "sessionId") from "StorefrontEvent" where "storeId" = '${store}' and "sessionId" is not null and "occurredAt" >= ${from}`;
  const ordersBefore = Number(sql(ordersQuery));
  const sessionsBefore = Number(sql(sessionsQuery));
  await login(page);
  await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
  await page.getByLabel("Date range").selectOption("today");
  // the range lives in the URL: wait for the page to come back with today's numbers
  await expect(page).toHaveURL(/range=today/);
  await expect(page.getByLabel("Date range")).toHaveValue("today");
  const metricCard = (label: string) => page.locator("section.p-card").filter({ has: page.getByText(label, { exact: true }) }).first();
  await expect(metricCard("Total sales")).toBeVisible();

  // what the page shows for today, against the same figures from SQL
  const zone = `(select "ianaTimezone" from "Store" where id = '${store}')`;
  // The columns hold UTC without a zone, so the day start has to be naive UTC as well: a timestamptz
  // would be read through the database session's own zone (Europe/Istanbul here), three hours off.
  const dayStart = `((date_trunc('day', now() at time zone ${zone}) at time zone ${zone}) at time zone 'UTC')`;
  const shown = await metricCard("Total sales").locator("p.text-2xl").innerText();
  // total sales = what today's orders were charged, minus what today's refunds gave back
  const expected = sql(`
    select
      coalesce((select sum(o."totalPrice") from "Order" o
                where o."storeId" = '${store}' and o.test = false and o."processedAt" >= ${dayStart}), 0)
      - coalesce((select sum(rli.subtotal + case when o."taxesIncluded" then 0 else rli."totalTax" end)
                  from "RefundLineItem" rli
                  join "Refund" r on r.id = rli."refundId"
                  join "Order" o on o.id = r."orderId"
                  where r."storeId" = '${store}' and o.test = false and coalesce(r."processedAt", r."createdAt") >= ${dayStart}), 0)
      - coalesce((select sum(rsl."subtotalAmount" + case when o."taxesIncluded" then 0 else rsl."taxAmount" end)
                  from "RefundShippingLine" rsl
                  join "Refund" r on r.id = rsl."refundId"
                  join "Order" o on o.id = r."orderId"
                  where r."storeId" = '${store}' and o.test = false and coalesce(r."processedAt", r."createdAt") >= ${dayStart}), 0)`);
  expect(Math.round(Number(shown.replace(/[^0-9.]/g, "")) * 100)).toBe(Number(expected));

  // Orders and Sessions count rows other suites keep adding to the same demo store, so each card is
  // checked against the counts taken before the page was drawn and after the card was read.
  const between = async (label: string, before: number, query: string) => {
    const shownValue = Number((await metricCard(label).locator("p.text-2xl").innerText()).replace(/[^0-9]/g, ""));
    const after = Number(sql(query));
    expect(shownValue).toBeGreaterThanOrEqual(Math.min(before, after));
    expect(shownValue).toBeLessThanOrEqual(Math.max(before, after));
    return shownValue;
  };
  await between("Orders", ordersBefore, ordersQuery);
  const sessions = await between("Sessions", sessionsBefore, sessionsQuery);
  expect(sessions).toBeGreaterThan(0);

  // ── a report and its CSV ──
  await page.getByRole("link", { name: "View reports" }).click();
  await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Sales over time" }).click();
  await expect(page.getByRole("table", { name: "Sales over time" })).toBeVisible();
  const download = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Export CSV/ }).click().catch(() => page.getByRole("button", { name: /Export CSV/ }).click())]).then(([d]) => d);
  expect(download.suggestedFilename()).toMatch(/^sales-over-time-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
});
