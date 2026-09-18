import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { APP_URL } from "./urls";

/**
 * Honouring a deletion request from the customer page.
 *
 * The case this covers is the one "Delete customer" refuses out loud: a customer who has ordered.
 * Their orders are the store's records and keep their customer, so the delete is refused and the
 * dialog now points at the other control. "Redact personal data" empties the person out of the row
 * the orders point at, and the screen says afterwards exactly what went and what stayed.
 *
 * Uses the seeded demo store and its owner account (local test fixture). Everything this test
 * creates carries its run id and is removed afterwards, also when it fails — including the customer,
 * whose email is gone by then, which is why the cleanup is given the id as well as the prefix.
 */

const ROOT = process.cwd();
const HANDLE = "demo";
const OWNER = { email: "owner@example.com", password: "password123" };
const CUSTOMERS = `${APP_URL}/store/${HANDLE}/customers`;
const PREFIX = "redaction-e2e-";

let run = "";
/** Captured as soon as the customer exists: after the redaction their email can no longer find them. */
let customerId: string | null = null;

function sql(query: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL ?? "", "-At", "-c", query], { encoding: "utf8" }).trim();
}

/** Run a TypeScript snippet with the app's modules (react-server condition), passing JSON args in the environment. */
function runTs(code: string, args: object): string {
  return execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, E2E_ARGS: JSON.stringify(args) },
  });
}

/**
 * A run whose process was killed mid-way never reaches its own cleanup. Sweep what an earlier one
 * can have left: a customer still carrying the address, and the orders that name it.
 */
test.beforeAll(() => {
  sql(`with gone as (
         delete from "Customer" c using organization o
         where o.id = c."storeId" and o.slug = '${HANDLE}' and c.email like '${PREFIX}%@example.com'
         returning c.id)
       delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from gone)`);
});

test.beforeEach(() => {
  run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  customerId = null;
});

/**
 * Cancel (restocking) and delete this run's order, then the customer behind it — found by the id the
 * test captured and by the order's own email snapshot, which redaction deliberately keeps.
 */
const CLEANUP = `
import("dotenv").then(async (dotenv) => {
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const { run, handle, customerId } = JSON.parse(process.env.E2E_ARGS);
  const { db } = await import("./src/server/db");
  const { cancelOrder } = await import("./src/server/modules/orders/operations");
  const org = await db.organization.findUniqueOrThrow({ where: { slug: handle }, select: { id: true } });
  const storeId = org.id;
  const emails = { startsWith: "${PREFIX}" + run, mode: "insensitive" };
  const orders = await db.order.findMany({ where: { storeId, email: emails }, select: { id: true, customerId: true, cancelledAt: true, billingAddressId: true, shippingAddressId: true } });
  const byEmail = await db.customer.findMany({ where: { storeId, email: emails }, select: { id: true } });
  const ids = [...new Set([customerId, ...orders.map((o) => o.customerId), ...byEmail.map((c) => c.id)].filter(Boolean))];
  // the customer first: every relation to it is ON DELETE SET NULL, so the orders below still read,
  // and a process killed between the two steps leaves rows the email prefix can still find
  await db.event.deleteMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: { in: ids } } });
  await db.customer.updateMany({ where: { id: { in: ids } }, data: { defaultAddressId: null } });
  await db.customer.deleteMany({ where: { id: { in: ids } } });
  for (const o of orders) {
    // releases the committed stock; the rows are deleted even if cancelling fails
    if (!o.cancelledAt) await cancelOrder(storeId, o.id, { reason: "OTHER", refund: false, restock: true, notifyCustomer: false }, null).catch((e) => console.error("cancel failed:", e && e.message));
    await db.job.deleteMany({ where: { OR: [{ uniqueKey: { in: ["order-confirmation:" + o.id, "staff-new-order:" + o.id] } }, { payload: { path: ["orderId"], equals: o.id } }] } });
    await db.event.deleteMany({ where: { storeId, subjectType: "ORDER", subjectId: o.id } });
    await db.order.delete({ where: { id: o.id } });
    await db.mailingAddress.deleteMany({ where: { id: { in: [o.billingAddressId, o.shippingAddressId].filter(Boolean) } } });
  }
  process.stdout.write(JSON.stringify({ orders: orders.length, customers: ids.length }) + "\\n");
  await db.$disconnect();
});
`;

test.afterEach(() => {
  // never match more than this run's rows: an empty id would match every e2e customer
  if (!/^[0-9a-z]{10,}$/.test(run)) throw new Error(`Refusing to clean up with run id "${run}"`);
  runTs(CLEANUP, { run, handle: HANDLE, customerId });
});

/** Log in; retries when the click lands before the login form has hydrated (busy dev server). */
async function login(page: Page) {
  for (let attempt = 1; ; attempt++) {
    await page.goto(`${APP_URL}/login`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Log in" }).click();
    try {
      await expect(page).toHaveURL(/\/stores$/, { timeout: 20_000 });
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true }).filter({ visible: true });

test("a customer with orders can have their personal data redacted, and keeps the orders", async ({ page }) => {
  test.setTimeout(180_000);
  const email = `${PREFIX}${run}@example.com`;
  const last = `Redact ${run}`;
  const name = `Ada ${last}`;

  await login(page);

  // ── a customer with something to redact ──
  await page.goto(`${CUSTOMERS}/new`);
  await page.locator("#customer-firstName").fill("Ada");
  await page.locator("#customer-lastName").fill(last);
  await page.locator("#customer-email").fill(email);
  await page.locator("#customer-note").fill("Prefers email");
  await page.getByRole("checkbox", { name: /Customer agreed to receive marketing emails/ }).check();
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}$/);
  customerId = new URL(page.url()).pathname.split("/").at(-1)!;
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByTestId("customer-marketing")).toContainText("Subscribed");

  // ── and an order, which is what makes them undeletable ──
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: HANDLE, payment: "paid", email, lines: 1, quantity: 1 })], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  await page.goto(`${CUSTOMERS}/${customerId}`);
  await expect(page.getByTestId("customer-orders-count")).toHaveText("1");

  // ── the delete is refused, and now says where to go instead ──
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete customer" }).click();
  const refuse = page.getByRole("alertdialog", { name: `Delete ${name}?` });
  await expect(refuse).toContainText("Use “Redact personal data” instead.");
  await refuse.getByRole("button", { name: "Delete customer" }).click();
  await expect(toast(page, `${name} has 1 order and can't be deleted`)).toBeVisible();

  // ── redact, after a confirmation that names both halves ──
  await page.goto(`${CUSTOMERS}/${customerId}`);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Redact personal data" }).click();
  const confirm = page.getByRole("alertdialog", { name: /personal data\?$/ });
  await expect(confirm).toContainText("Removed:");
  await expect(confirm).toContainText("Kept:");
  await expect(confirm).toContainText("the name, address and email address each order was placed with");
  // what it promises about mail is what redaction actually does: marketing has no address left to
  // reach, and order mail — which still has one, on the order — is suppressed when it is prepared
  await expect(confirm).toContainText("no email from your store can reach them");
  await expect(confirm).toContainText("email about the orders they already placed all stop");
  await expect(confirm).toContainText("stays on the order as your record of the sale");
  await expect(confirm).toContainText("This can’t be undone.");
  await confirm.getByRole("button", { name: "Redact personal data" }).click();
  await expect(toast(page, `${name}'s personal data was redacted`)).toBeVisible();

  // ── what is left: the row, the order, and nothing of the person ──
  await expect(heading(page, "Unnamed customer")).toBeVisible();
  await expect(page.getByTestId("customer-contact")).not.toContainText(email);
  await expect(page.getByTestId("customer-marketing")).toContainText("Redacted");
  await expect(page.getByTestId("customer-orders-count")).toHaveText("1");
  await expect(page.getByRole("list", { name: "Timeline events" })).toContainText(/Redacted this customer.s personal data/);
  // nothing offers to fill the details back in: a row with an email, an order history and a REDACTED
  // badge could never be redacted again
  await expect(page.getByRole("button", { name: "Edit contact information" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit marketing settings" })).toHaveCount(0);

  // ── and it cannot be done twice ──
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  const done = page.getByRole("menuitem", { name: "Personal data redacted" });
  await expect(done).toBeVisible();
  await expect(done).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  // ── the order the store keeps is still the store's, and still findable by what it was placed with ──
  await page.goto(`${APP_URL}/store/${HANDLE}/orders?q=${encodeURIComponent(email)}`);
  await expect(page.getByRole("table")).toContainText("Paid");
});
