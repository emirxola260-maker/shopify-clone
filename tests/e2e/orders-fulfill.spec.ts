import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";
import { APP_URL } from "./urls";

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

/** Read before the first order is placed, so the sweep below never looks at the whole directory. */
const startedAt = Date.now() - 1000;

/**
 * Nothing else prunes `.data/mail`, and the four orders a run each write a confirmation and up to
 * two shipping notices. The predicate is this file's one buyer — which is also the order fixture's
 * default address, so orders-detail and orders-refund write confirmations to it too. Neither of
 * those ever reads mail, so the only thing the wider reach takes is more of the same litter, and the
 * window still starts where this file was loaded.
 */
test.afterAll(() => {
  sweepDevMail(startedAt, (to) => to.includes(BUYER));
});

/** Place an order in the demo store through the real order writer. */
function createOrder(opts: { payment: "manual" | "paid"; lines: number; quantity: number }): PlacedOrder {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: "demo", email: BUYER, ...opts })], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
    } catch (e) {
      // other runs order from the same demo catalog: the variant the fixture picked can sell out
      // before its order commits. Retrying re-reads stock and picks a variant that's still available.
      const stderr = String((e as { stderr?: unknown }).stderr ?? "");
      if (attempt >= 5 || !stderr.includes("no longer available")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 * attempt);
    }
  }
}

/** Test setup/inspection only: run a snippet against the database with `db` in scope; returns its last stdout line. */
function withDb(snippet: string): string {
  const code = `import(${JSON.stringify(path.join(ROOT, "src/server/db.ts"))}).then(async ({ db }) => {
    ${snippet}
    await db.$disconnect();
  });`;
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.trim().split("\n").filter(Boolean).at(-1) ?? "";
}

/** Put every fulfillment order of an order on hold (a fraud hold staff would add). */
function holdFulfillmentOrders(orderId: string, notes: string) {
  withDb(`
    const fos = await db.fulfillmentOrder.findMany({ where: { orderId: ${JSON.stringify(orderId)} } });
    for (const fo of fos) {
      await db.fulfillmentHold.create({ data: { storeId: fo.storeId, fulfillmentOrderId: fo.id, reason: "HIGH_RISK_OF_FRAUD", reasonNotes: ${JSON.stringify(notes)} } });
      await db.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: "ON_HOLD" } });
    }`);
}

type Shipment = { inventoryItemId: string; locationId: string; quantity: number; available: number; committed: number };

/** The stock levels an order's shipments draw on, as they stand right now. */
function shipmentStock(orderId: string): Shipment[] {
  return JSON.parse(
    withDb(`
      const rows = await db.fulfillmentOrderLineItem.findMany({
        where: { fulfillmentOrder: { orderId: ${JSON.stringify(orderId)} } },
        select: { inventoryItemId: true, totalQuantity: true, fulfillmentOrder: { select: { assignedLocationId: true } } },
      });
      const out = [];
      for (const r of rows) {
        if (!r.inventoryItemId) continue;
        const locationId = r.fulfillmentOrder.assignedLocationId;
        const level = await db.inventoryLevel.findUnique({
          where: { inventoryItemId_locationId: { inventoryItemId: r.inventoryItemId, locationId } },
          select: { available: true, committed: true },
        });
        out.push({ inventoryItemId: r.inventoryItemId, locationId, quantity: r.totalQuantity, ...level });
      }
      console.log(JSON.stringify(out));`),
  ) as Shipment[];
}

/**
 * Put the demo store back: the order goes (its fulfillment orders, holds and fulfillments with it)
 * and the units it took out of `available` at placement go back on the shelf. Stock is asserted as
 * deltas rather than absolutes because the order fixture tops the demo catalogue up as it goes.
 *
 * Both halves matter, because deleting an order moves no stock at all — every movement in this app
 * goes through `moveInventory`. Placement did `available -q, committed +q`; only a fulfillment moves
 * the `committed` half back. So the units still committed when cleanup runs — every unit, if an
 * assertion failed before the shipment went out — have to be handed back too, or the demo store is
 * left holding stock committed to an order that no longer exists and `available + committed` quietly
 * exceeds what is on the shelf for that variant.
 */
function removeOrder(orderId: string, shipments: Shipment[]) {
  withDb(`
    const open = await db.fulfillmentOrderLineItem.findMany({
      where: { fulfillmentOrder: { orderId: ${JSON.stringify(orderId)} } },
      select: { inventoryItemId: true, remainingQuantity: true, fulfillmentOrder: { select: { assignedLocationId: true } } },
    });
    const stillCommitted = new Map();
    for (const l of open) {
      if (!l.inventoryItemId || !l.remainingQuantity) continue;
      const key = l.inventoryItemId + "@" + l.fulfillmentOrder.assignedLocationId;
      stillCommitted.set(key, (stillCommitted.get(key) ?? 0) + l.remainingQuantity);
    }
    const back = new Map();
    for (const s of ${JSON.stringify(shipments)}) {
      const key = s.inventoryItemId + "@" + s.locationId;
      back.set(key, (back.get(key) ?? 0) + s.quantity);
    }

    await db.order.delete({ where: { id: ${JSON.stringify(orderId)} } });
    for (const [key, quantity] of back) {
      const [inventoryItemId, locationId] = key.split("@");
      await db.inventoryLevel.update({
        where: { inventoryItemId_locationId: { inventoryItemId, locationId } },
        data: { available: { increment: quantity }, committed: { decrement: stillCommitted.get(key) ?? 0 } },
      });
    }`);
}

/** Turn an order's fulfillment orders into local pickup, as checkout does for a pickup rate. */
function makePickup(orderId: string, methodName: string) {
  withDb(`await db.fulfillmentOrder.updateMany({ where: { orderId: ${JSON.stringify(orderId)} }, data: { deliveryMethodType: "PICK_UP", deliveryMethodName: ${JSON.stringify(methodName)}, destinationId: null } });`);
}

/** Emails with this exact subject written since `since`. */
function emailsWithSubject(subject: string, since: number): MailFile[] {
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

/** Shipping confirmation emails (SHIPPING_CONFIRMATION) for an order. */
const shippingEmails = (orderName: string, since: number) => emailsWithSubject(`A shipment from order ${orderName} is on the way`, since);

/** Drain the job queue the way Vercel Cron does. */
async function runJobs(request: APIRequestContext) {
  const secret = process.env.CRON_SECRET;
  expect(secret, "CRON_SECRET in .env.local").toBeTruthy();
  const res = await request.get(`${APP_URL}/api/cron/jobs`, { headers: { Authorization: `Bearer ${secret}` } });
  expect(res.status()).toBe(200);
}

async function login(page: Page) {
  await page.goto(`${APP_URL}/login`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const visibleText = (page: Page, text: string, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();

/**
 * Order page shows the order as fully fulfilled. Each fulfillment card is also headed
 * "Fulfilled", so the partial badge disappearing is what proves the order status changed.
 */
async function expectOrderFulfilled(page: Page) {
  await expect(visibleText(page, "Fulfilled", true)).toBeVisible();
  await expect(page.getByText("Partially fulfilled", { exact: true }).filter({ visible: true })).toHaveCount(0);
}

test("fulfill items: partial with tracking, then the rest; order status, stale form, shipping emails", async ({ page, request }) => {
  test.setTimeout(240_000);
  const since = Date.now();
  const run = since.toString(36).toUpperCase();
  const firstTracking = `1ZE2E${run}A`;
  const secondTracking = `7788${since}`;
  const order = createOrder({ payment: "paid", lines: 2, quantity: 2 });
  const orderPath = `/store/demo/orders/${order.orderId}`;
  const fulfillPath = `${orderPath}/fulfill`;
  const fulfillUrl = `${APP_URL}${fulfillPath}`;
  const onOrderPage = new RegExp(`${orderPath}$`);
  const onFulfillPage = new RegExp(`${fulfillPath}$`);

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
  // tracking URLs that aren't web addresses are reported next to the field and nothing is saved
  for (const bad of ["not a url", "javascript:alert(1)"]) {
    await page.getByLabel("Tracking URL", { exact: true }).fill(bad);
    await fulfillButton.click();
    await expect(visibleText(page, "Enter a valid URL starting with http:// or https://", true)).toBeVisible();
    await expect(page).toHaveURL(onFulfillPage);
  }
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

  // ── a second tab fulfills the rest first (custom carrier and URL) ──
  const other = await page.context().newPage();
  await other.goto(fulfillUrl);
  await expect(other.getByRole("spinbutton", { name: /^Quantity to fulfill for / }).filter({ visible: true })).toHaveCount(2);
  await other.getByLabel("Tracking number", { exact: true }).fill(secondTracking);
  await other.getByLabel("Shipping carrier", { exact: true }).selectOption("Other");
  await other.getByLabel("Carrier name", { exact: true }).fill("E2E Couriers");
  await other.getByLabel("Tracking URL", { exact: true }).fill(`https://track.example.com/${secondTracking}`);
  await other.getByRole("button", { name: "Fulfill items", exact: true }).click();
  await expect(other).toHaveURL(onOrderPage);
  await expectOrderFulfilled(other);
  await expect(visibleText(other, secondTracking)).toBeVisible();
  await other.close();

  // ── the first tab is now stale: the service's error shows inline and nothing moves ──
  await fulfillButton.click();
  await expect(page.getByRole("alert").filter({ hasText: "left to fulfill" })).toBeVisible();
  await expect(page).toHaveURL(onFulfillPage);
  await page.reload();
  await expect(page.getByRole("heading", { name: "All items have been fulfilled" })).toBeVisible();
  await page.getByRole("link", { name: "Back to order" }).click();
  await expect(page).toHaveURL(onOrderPage);
  await expectOrderFulfilled(page);
  await expect(visibleText(page, firstTracking)).toBeVisible();
  await expect(visibleText(page, secondTracking)).toBeVisible();

  // ── shipping confirmation emails (SHIPPING_CONFIRMATION), one per fulfillment ──
  await expect
    .poll(
      async () => {
        await runJobs(request);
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
  await page.goto(`${APP_URL}/store/demo/orders/${order.orderId}/fulfill`);
  await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
  await expect(visibleText(page, "This fulfillment is on hold", true)).toBeVisible();
  await expect(visibleText(page, "Reason: High risk of fraud — Card flagged by the bank", true)).toBeVisible();
  await expect(visibleText(page, "Release the hold on the order page before fulfilling these items.", true)).toBeVisible();
  await expect(visibleText(page, "On hold", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Fulfill items", exact: true })).toBeDisabled();

  // an unknown fulfillment order id is a 404, not somebody else's items
  await page.goto(`${APP_URL}/store/demo/orders/${order.orderId}/fulfill?fo=00000000-0000-0000-0000-000000000000`);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
});

test("fulfill items: a merchant holds a shipment with a reason and a note, then releases it and fulfills", async ({ page }) => {
  test.setTimeout(180_000);
  const order = createOrder({ payment: "paid", lines: 1, quantity: 1 });
  const orderPath = `/store/demo/orders/${order.orderId}`;
  const onOrderPage = new RegExp(`${orderPath}$`);
  // right after placement: the unit is committed to this order, and only the fulfillment below moves it
  const before = shipmentStock(order.orderId);
  expect(before).toHaveLength(1);

  try {
    await login(page);
    await page.goto(`${APP_URL}${orderPath}`);

    // ── the hold, from the order page ──
    await page.getByRole("button", { name: "Hold fulfillment", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Hold fulfillment" })).toBeVisible();
    await dialog.getByLabel("Reason for the hold").selectOption("HIGH_RISK_OF_FRAUD");
    await dialog.getByLabel("Note", { exact: true }).fill("Bank asked us to wait");
    await dialog.getByRole("button", { name: "Hold fulfillment", exact: true }).click();

    await expect(visibleText(page, "Fulfillment put on hold", true)).toBeVisible(); // toast
    await expect(visibleText(page, "On hold: High risk of fraud (Bank asked us to wait)", true)).toBeVisible();
    await expect(visibleText(page, "On hold", true)).toBeVisible(); // the order's own status
    await expect(page.getByRole("button", { name: "Fulfill items", exact: true })).toBeDisabled();
    await page.reload();
    await expect(visibleText(page, "On hold: High risk of fraud (Bank asked us to wait)", true)).toBeVisible();
    // and it is on the timeline (whose rows carry the staff member's name after the message)
    await expect(visibleText(page, "Fulfillment put on hold: High risk of fraud — Bank asked us to wait")).toBeVisible();

    // ── the fulfill screen refuses, and says where the control is ──
    await page.goto(`${APP_URL}${orderPath}/fulfill`);
    await expect(visibleText(page, "This fulfillment is on hold", true)).toBeVisible();
    await expect(visibleText(page, "Reason: High risk of fraud — Bank asked us to wait", true)).toBeVisible();
    await expect(visibleText(page, "Release the hold on the order page before fulfilling these items.", true)).toBeVisible();
    await expect(page.getByRole("button", { name: "Fulfill items", exact: true })).toBeDisabled();

    // ── the release, and then the shipment goes out ──
    await page.goto(`${APP_URL}${orderPath}`);
    await page.getByRole("button", { name: "Release the hold for High risk of fraud" }).click();
    await expect(visibleText(page, "Hold released", true)).toBeVisible(); // toast
    await expect(page.getByText("On hold: High risk of fraud (Bank asked us to wait)", { exact: true })).toHaveCount(0);
    await expect(visibleText(page, "Unfulfilled", true)).toBeVisible();
    await expect(visibleText(page, "Hold released: High risk of fraud")).toBeVisible(); // timeline

    await page.getByRole("link", { name: "Fulfill items", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Send a notification to the customer" }).uncheck();
    await page.getByRole("button", { name: "Fulfill items", exact: true }).click();
    await expect(page).toHaveURL(onOrderPage);
    await expectOrderFulfilled(page);

    // the hold moved no stock; only the fulfillment did, and only out of committed
    const after = shipmentStock(order.orderId);
    expect(after.map((s) => [s.available - before[0].available, s.committed - before[0].committed])).toEqual([[0, -before[0].quantity]]);
  } finally {
    removeOrder(order.orderId, before);
  }
});

test("fulfill items: a pickup order is marked as ready for pickup, without tracking or a notification", async ({ page }) => {
  test.setTimeout(120_000);
  const order = createOrder({ payment: "paid", lines: 1, quantity: 1 });
  makePickup(order.orderId, "In-store pickup");
  const orderPath = `/store/demo/orders/${order.orderId}`;

  await login(page);
  await page.goto(`${APP_URL}${orderPath}/fulfill`);
  await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pickup location" })).toBeVisible();
  await expect(visibleText(page, "Pickup (In-store pickup)", true)).toBeVisible();
  await expect(visibleText(page, "Ready for pickup at Shop location", true)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tracking information" })).toHaveCount(0);
  await expect(page.getByLabel("Tracking number", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Fulfill items", exact: true })).toHaveCount(0);
  await expect(visibleText(page, `We'll email ${BUYER} that the order is ready for pickup.`, true)).toBeVisible();

  const notify = page.getByRole("checkbox", { name: "Send a notification to the customer" });
  await notify.uncheck();
  await expect(notify).not.toBeChecked();
  await page.getByRole("button", { name: "Mark as ready for pickup", exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`${orderPath}$`));
  await expect(visibleText(page, "Marked as ready for pickup", true)).toBeVisible(); // toast
  await expect(visibleText(page, "Ready for pickup", true)).toBeVisible();
  await page.reload();
  await expect(visibleText(page, "Ready for pickup", true)).toBeVisible();

  // saved as a pickup fulfillment with the notification off, so no pickup email was queued
  const saved = JSON.parse(
    withDb(`
      const orderId = ${JSON.stringify(order.orderId)};
      const f = await db.fulfillment.findMany({ where: { orderId }, select: { displayStatus: true, notifyCustomer: true, totalQuantity: true } });
      const emails = await db.job.count({ where: { type: "SEND_EMAIL", AND: [{ payload: { path: ["orderId"], equals: orderId } }, { payload: { path: ["kind"], equals: "READY_FOR_PICKUP" } }] } });
      console.log(JSON.stringify({ f, emails }));`),
  ) as { f: { displayStatus: string; notifyCustomer: boolean; totalQuantity: number }[]; emails: number };
  expect(saved).toEqual({ f: [{ displayStatus: "READY_FOR_PICKUP", notifyCustomer: false, totalQuantity: 1 }], emails: 0 });
});
