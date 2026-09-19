import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Settings › Notifications: customize the order confirmation email (subject and message), preview
 * it, send yourself a test, and check a real order's email uses it and is logged. Also turns the
 * staff "New order" email off and back on.
 * Uses the seeded demo store and its seed owner account (local test fixture); both notifications
 * are reverted afterwards, so the demo store ends as it started.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const NOTIFICATIONS = "/store/demo/settings/notifications";
const MAIL_DIR = path.join(process.cwd(), ".data/mail");
const run = Date.now().toString(36);
const BUYER = `notify-${run}@example.com`;
const INTRO = `Packed by hand in Springfield (${run}).`;
/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/**
 * The two buyers this file invents. `owner@example.com` is deliberately not here: it is the seeded
 * demo owner, and in this window the staff copy of every order placed by any other spec lands there
 * too — that mail is not ours to delete. The one test send this file makes to the owner stays.
 */
const OURS = new RegExp(`^(notify|staff-off)-${run}@example\\.com$`);

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

test.afterAll(() => {
  // the demo store keeps its built-in emails
  sql(`delete from "NotificationTemplate" where "storeId" = '${storeId()}'`);
  const orders = sql(`select id from "Order" where email = '${BUYER}'`).split("\n").filter(Boolean);
  for (const id of orders) {
    sql(`delete from "NotificationDelivery" where "orderId" = '${id}'`);
    sql(`delete from "Event" where "subjectType" = 'ORDER' and "subjectId" = '${id}'`);
  }
  if (orders.length) {
    execSync(`pnpm exec tsx --conditions=react-server tests/support/cancel-orders.ts '${JSON.stringify({ email: BUYER })}'`, { stdio: "ignore" });
  }
  sql(`delete from "Customer" where email = '${BUYER}'`);
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

type Mail = { to: string; subject: string; html: string; text?: string };

function mails(email: string, since: number): Mail[] {
  return readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse()
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as Mail;
      } catch {
        return null;
      }
    })
    .filter((m): m is Mail => Boolean(m?.to.includes(email)));
}

const runJobs = () => execSync(`curl -s -m 120 -H "Authorization: Bearer ${process.env.CRON_SECRET}" http://localhost:3210/api/cron/jobs`, { encoding: "utf8" });
const placeOrder = (email: string) =>
  JSON.parse(
    execSync(`pnpm exec tsx --conditions=react-server scripts/create-test-order.ts '${JSON.stringify({ handle: "demo", payment: "paid", email })}'`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .split("\n")
      .pop()!,
  ) as { orderId: string; name: string };

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(NOTIFICATIONS)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${NOTIFICATIONS}$`), { timeout: 60_000 });
}

test("notifications: customize the order confirmation, preview it, test it, and see it on a real order", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: /Order confirmation/ }).click();
  await expect(page).toHaveURL(/\/settings\/notifications\/order-confirmation$/);

  // a placeholder that doesn't exist here is refused, with the message next to the field
  const subject = page.getByLabel("Subject");
  await subject.fill("Thanks for {{nope}}");
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("main").getByText(/isn't a placeholder you can use here/)).toBeVisible();

  // the real subject and an intro of our own
  await subject.fill("Thanks for order ");
  await page.getByRole("button", { name: "{{order_name}}" }).click();
  await expect(subject).toHaveValue("Thanks for order {{order_name}}");
  await page.getByLabel("Message").fill(INTRO);

  // the preview fills the placeholders in with sample data
  const preview = page.locator("section").filter({ has: page.getByRole("heading", { name: "Preview" }) });
  await expect(preview.getByText("Subject: Thanks for order #1001")).toBeVisible();
  await expect(preview.locator("iframe")).toHaveAttribute("sandbox", "");

  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Notification saved")).toBeVisible();

  // a test email goes to the signed-in staff member
  const testSince = Date.now() - 1000;
  await page.getByRole("button", { name: "Send test email" }).click();
  await expect(page.getByText(`Test email sent to ${OWNER.email}`)).toBeVisible();
  runJobs();
  await expect.poll(() => mails(OWNER.email, testSince).filter((m) => m.subject.startsWith("[Test] ")).length, { message: "test email" }).toBeGreaterThan(0);
  const testMail = mails(OWNER.email, testSince).find((m) => m.subject.startsWith("[Test] "))!;
  expect(testMail.subject).toBe("[Test] Thanks for order #1001");
  expect(testMail.html).toContain(INTRO);

  // ── a real order uses it ──
  const since = Date.now() - 1000;
  const order = placeOrder(BUYER);
  runJobs();
  await expect.poll(() => mails(BUYER, since).length, { message: "order confirmation" }).toBeGreaterThan(0);
  const mail = mails(BUYER, since).find((m) => m.subject.startsWith("Thanks for order "))!;
  expect(mail.subject).toBe(`Thanks for order ${order.name}`);
  expect(mail.html).toContain(INTRO);

  // it is logged, and the order's timeline says so
  await page.goto(NOTIFICATIONS);
  const log = page.getByRole("table", { name: "Recent emails" });
  await expect(log.getByRole("row").filter({ hasText: BUYER }).first()).toContainText("Sent");
  await expect(log.getByRole("row").filter({ hasText: BUYER }).first()).toContainText(order.name);
  await page.goto(`/store/demo/orders/${order.orderId}`);
  await expect(page.getByText(`Order confirmation email was sent to ${BUYER}`)).toBeVisible();

  // ── revert ──
  await page.goto(`${NOTIFICATIONS}/order-confirmation`);
  await page.getByRole("button", { name: "Revert to default" }).click();
  await expect(page.getByText(/Reverted to the default email|already uses the default/)).toBeVisible();
  await expect(page.getByLabel("Subject")).toHaveValue("");
  await page.goto(NOTIFICATIONS);
  await expect(page.getByRole("link", { name: /Order confirmation/ }).getByText("Customized")).toHaveCount(0);
});

test("notifications: turning the staff new-order email off stops it and logs why", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  await page.getByRole("link", { name: /New order/ }).click();
  await expect(page).toHaveURL(/\/settings\/notifications\/staff-new-order$/);
  await page.getByRole("switch", { name: "Send this email" }).click();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Notification saved")).toBeVisible();

  const since = Date.now() - 1000;
  const order = placeOrder(`staff-off-${run}@example.com`);
  runJobs();
  // the customer's email still goes out; the staff one is suppressed
  await expect.poll(() => mails(`staff-off-${run}@example.com`, since).length, { message: "order confirmation" }).toBeGreaterThan(0);
  expect(sql(`select status from "NotificationDelivery" where "orderId" = '${order.orderId}' and kind = 'STAFF_NEW_ORDER'`)).toBe("SUPPRESSED");

  await page.goto(NOTIFICATIONS);
  await expect(page.getByRole("link", { name: /New order/ }).getByText("Off")).toBeVisible();
  await page.getByRole("link", { name: /New order/ }).click();
  await page.getByRole("switch", { name: "Send this email" }).click();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Notification saved")).toBeVisible();

  sql(`delete from "NotificationDelivery" where "orderId" = '${order.orderId}'`);
  sql(`delete from "Event" where "subjectType" = 'ORDER' and "subjectId" = '${order.orderId}'`);
  execSync(`pnpm exec tsx --conditions=react-server tests/support/cancel-orders.ts '${JSON.stringify({ email: `staff-off-${run}@example.com` })}'`, { stdio: "ignore" });
  sql(`delete from "Customer" where email = 'staff-off-${run}@example.com'`);
});
