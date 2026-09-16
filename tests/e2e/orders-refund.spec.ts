import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney, toMajorString } from "../../src/lib/money";
import { APP_URL } from "./urls";

/**
 * Orders › Refund: a real paid order (placed through the order writer by
 * scripts/create-test-order.ts, 2 lines × 2 units + $5.00 shipping) is refunded in two steps.
 * Step 1 refunds one unit of the first line with restock plus all shipping; step 2 refunds
 * everything else. Checks the refund screen (engine preview, inline engine errors, the amount
 * cap, the service error on a stale tab), the order page status and refunded amount before and
 * after reload, the refund rows (reason, notification flag) and the stock that came back.
 * Uses the seeded demo store and its seed owner account (local test fixture).
 */

const ROOT = process.cwd();
const OWNER = { email: "owner@example.com", password: "password123" };
const DATABASE_URL = process.env.DATABASE_URL ?? "";

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type OrderLine = { id: string; name: string; quantity: number; discountedTotal: number; inventoryItemId: string; locationId: string };
type OrderFacts = { currency: string; shipping: number; lines: OrderLine[] };
type StockSnapshot = { available: number; ledger: { id: string; delta: number; mine: boolean }[] };
type RefundRow = { note: string | null; notifyCustomer: boolean; totalRefunded: number };

/** Place an order in the demo store through the real order writer. */
function createOrder(opts: { payment: "manual" | "paid"; lines: number; quantity: number }): PlacedOrder {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: "demo", ...opts })], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
}

/** An id safe to inline in SQL (the app's ids are UUIDs). */
function id(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error(`Not a UUID: ${value}`);
  return `'${value}'`;
}

/** Test-only read: run one SELECT returning a single JSON value through psql (DATABASE_URL in .env.local). */
function sql<T>(query: string): T {
  expect(DATABASE_URL, "DATABASE_URL in .env.local").toBeTruthy();
  const out = execFileSync("psql", [DATABASE_URL, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", query], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out.trim()) as T;
}

/** Line items (in page order), shipping and currency of an order, with each line's stock location. */
function orderFacts(orderId: string): OrderFacts {
  return sql<OrderFacts>(`
    SELECT json_build_object(
      'currency', o."currencyCode",
      'shipping', (SELECT COALESCE(SUM(s."discountedPrice"), 0) FROM "ShippingLine" s WHERE s."orderId" = o.id),
      'lines', (
        SELECT json_agg(json_build_object(
          'id', l.id, 'name', l.name, 'quantity', l.quantity, 'discountedTotal', l."discountedTotal", 'inventoryItemId', v."inventoryItemId",
          'locationId', (SELECT fo."assignedLocationId" FROM "FulfillmentOrderLineItem" fl JOIN "FulfillmentOrder" fo ON fo.id = fl."fulfillmentOrderId" WHERE fl."lineItemId" = l.id LIMIT 1)
        ) ORDER BY l."createdAt", l.id)
        FROM "LineItem" l JOIN "ProductVariant" v ON v.id = l."variantId" WHERE l."orderId" = o.id
      )
    ) FROM "Order" o WHERE o.id = ${id(orderId)}`);
}

/**
 * InventoryLevel.available for a line's variant at its location, plus the recent "available"
 * ledger rows (flagged when written by one of this order's refunds). One statement, one snapshot.
 */
function stock(orderId: string, line: OrderLine): StockSnapshot {
  const item = id(line.inventoryItemId);
  const location = id(line.locationId);
  return sql<StockSnapshot>(`
    SELECT json_build_object(
      'available', (SELECT available FROM "InventoryLevel" WHERE "inventoryItemId" = ${item} AND "locationId" = ${location}),
      'ledger', COALESCE((
        SELECT json_agg(json_build_object('id', a.id, 'delta', a.delta, 'mine', COALESCE(a."referenceDocumentUri" IN (SELECT 'refund:' || r.id FROM "Refund" r WHERE r."orderId" = ${id(orderId)}), false)))
        FROM "InventoryAdjustment" a
        WHERE a."inventoryItemId" = ${item} AND a."locationId" = ${location} AND a.name = 'AVAILABLE' AND a."createdAt" > (now() AT TIME ZONE 'UTC') - interval '1 day'
      ), '[]'::json)
    )`);
}

/**
 * Units this order's refunds put back between two snapshots: from the ledger, and from the level
 * itself after taking out what other writers (parallel specs placing orders) changed meanwhile.
 */
function restocked(before: StockSnapshot, after: StockSnapshot) {
  const known = new Set(before.ledger.map((r) => r.id));
  const fresh = after.ledger.filter((r) => !known.has(r.id));
  const sum = (rows: StockSnapshot["ledger"]) => rows.reduce((s, r) => s + r.delta, 0);
  return { ledger: sum(fresh.filter((r) => r.mine)), level: after.available - before.available - sum(fresh.filter((r) => !r.mine)) };
}

function refunds(orderId: string): RefundRow[] {
  return sql<RefundRow[]>(`
    SELECT COALESCE(json_agg(json_build_object('note', r.note, 'notifyCustomer', r."notifyCustomer", 'totalRefunded', r."totalRefunded") ORDER BY r."createdAt"), '[]'::json)
    FROM "Refund" r WHERE r."orderId" = ${id(orderId)}`);
}

async function login(page: Page) {
  await page.goto(`${APP_URL}/login`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

/** The order page's "Refund" action. */
const refundLink = (page: Page) => page.getByRole("link", { name: "Refund", exact: true }).filter({ visible: true }).first();

const visibleText = (page: Page, text: string | RegExp, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();

/** The refund screen's controls, scoped to the visible route (visited routes stay mounted hidden). */
function refundScreen(page: Page) {
  const visible = <T extends ReturnType<Page["locator"]>>(l: T) => l.filter({ visible: true });
  return {
    quantity: (line: OrderLine) => visible(page.getByRole("spinbutton", { name: `Quantity to refund for ${line.name}`, exact: true })),
    line: (line: OrderLine) => visible(page.getByRole("listitem", { name: line.name, exact: true })),
    restock: (line: OrderLine) => visible(page.getByRole("listitem", { name: line.name, exact: true })).getByRole("checkbox", { name: "Restock item", exact: true }),
    shipping: visible(page.getByRole("textbox", { name: "Refund shipping", exact: true })),
    reason: visible(page.getByRole("textbox", { name: "Reason for refund", exact: true })),
    amount: visible(page.getByRole("textbox", { name: "Refund amount", exact: true })),
    notify: visible(page.getByRole("checkbox", { name: "Send a notification to the customer", exact: true })),
    submit: (label: string) => visible(page.getByRole("button", { name: label, exact: true })),
    /** Value next to a label in the Summary card. */
    summary: (label: string) => visible(page.locator("dt").filter({ hasText: new RegExp(`^${label}`) })).locator("xpath=following-sibling::dd[1]"),
  };
}

test("refund: one unit with restock and shipping, then everything else; statuses, stock, errors", async ({ page }) => {
  test.setTimeout(240_000);
  const order = createOrder({ payment: "paid", lines: 2, quantity: 2 });
  const facts = orderFacts(order.orderId);
  expect(facts.lines).toHaveLength(2);
  const [first, second] = facts.lines;
  expect(first.quantity).toBe(2);
  expect(facts.shipping).toBeGreaterThan(0);
  const m = (amount: number) => formatMoney(amount, facts.currency);
  const major = (amount: number) => toMajorString(amount, facts.currency);
  // one of two units of the first line (half-up share of its total) + all shipping; no taxes on fixture orders
  const step1 = Math.round(first.discountedTotal / 2) + facts.shipping;
  const step2 = order.totalPrice - step1;
  const negative = (amount: number) => new RegExp(`^[-−]${m(amount).replace(/[$.]/g, "\\$&")}$`);

  const orderUrl = `/store/demo/orders/${order.orderId}`;
  const refundUrl = `${orderUrl}/refund`;
  const onOrderPage = new RegExp(`${orderUrl}$`);
  const onRefundPage = new RegExp(`${refundUrl}$`);
  const ui = refundScreen(page);

  await login(page);

  // ── the order page links to the refund screen ──
  await page.goto(`${APP_URL}${orderUrl}`);
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible();
  await refundLink(page).click();
  await expect(page).toHaveURL(onRefundPage);
  await expect(page.getByRole("heading", { level: 1, name: "Refund" })).toBeVisible();
  await expect(visibleText(page, order.name, true)).toBeVisible();
  await expect(page.getByRole("link", { name: "Back", exact: true }).filter({ visible: true })).toHaveAttribute("href", orderUrl);

  // every line starts at 0 of its refundable quantity, restock on; nothing to refund yet
  await expect(ui.quantity(first)).toHaveValue("0");
  await expect(ui.quantity(second)).toHaveValue("0");
  await expect(page.getByText("/ 2", { exact: true }).filter({ visible: true })).toHaveCount(2);
  await expect(ui.restock(first)).toBeChecked();
  await expect(ui.restock(second)).toBeChecked();
  await expect(ui.shipping).toHaveValue("");
  await expect(visibleText(page, `Standard · ${m(facts.shipping)} left to refund`, true)).toBeVisible();
  await expect(visibleText(page, "Only you and other staff can see this reason.", true)).toBeVisible();
  await expect(ui.summary("Total available to refund")).toHaveText(m(order.totalPrice));
  await expect(ui.notify).toBeChecked();
  await expect(visibleText(page, "Manual", true)).toBeVisible(); // the payment the money goes back to
  await expect(ui.submit(`Refund ${m(0)}`)).toBeDisabled();

  // ── engine errors from the live preview ──
  await ui.quantity(second).fill("3");
  await expect(visibleText(page, `Only 2 of ${second.name} can be refunded`, true)).toBeVisible();
  await expect(ui.line(second).getByText("—", { exact: true })).toBeVisible(); // a rejected quantity adds no money
  await expect(ui.summary("Items subtotal")).toHaveText(m(0));
  await expect(ui.submit(`Refund ${m(0)}`)).toBeDisabled();
  await ui.quantity(second).fill("0");
  await ui.shipping.fill(major(facts.shipping + 100));
  await expect(visibleText(page, `You can refund up to ${m(facts.shipping)} of shipping`, true)).toBeVisible();
  await ui.shipping.fill("");
  await expect(page.getByText(`You can refund up to ${m(facts.shipping)} of shipping`, { exact: true }).filter({ visible: true })).toHaveCount(0);

  // ── a second tab prepares a shipping-only refund that will be stale by the time it's sent ──
  const stale = await page.context().newPage();
  const staleUi = refundScreen(stale);
  await stale.goto(`${APP_URL}${refundUrl}`);
  await staleUi.shipping.fill(major(facts.shipping));
  await expect(staleUi.submit(`Refund ${m(facts.shipping)}`)).toBeEnabled();

  // ── step 1: one unit of the first line (restocked) + all shipping ──
  await ui.quantity(first).fill("1");
  await ui.shipping.fill(major(facts.shipping));
  await expect(ui.summary("Items subtotal")).toHaveText(m(step1 - facts.shipping));
  await expect(ui.summary("Shipping")).toHaveText(m(facts.shipping));
  await expect(ui.summary("Tax")).toHaveText(m(0));
  await expect(ui.summary("Refund total")).toHaveText(m(step1));
  await expect(ui.amount).toHaveValue(major(step1));
  // the refund amount is editable but capped at what's left to refund
  await ui.amount.fill(major(order.totalPrice + 100));
  await expect(visibleText(page, `You can refund up to ${m(order.totalPrice)}`, true)).toBeVisible();
  await expect(ui.submit(`Refund ${m(order.totalPrice + 100)}`)).toBeDisabled();
  await ui.amount.fill(major(step1));
  await expect(ui.submit(`Refund ${m(step1)}`)).toBeEnabled();
  await ui.reason.fill("Damaged in transit");

  const firstBefore = stock(order.orderId, first);
  await ui.submit(`Refund ${m(step1)}`).click();
  await expect(page).toHaveURL(onOrderPage);
  await expect(visibleText(page, `Refunded ${m(step1)}`, true)).toBeVisible(); // toast
  await expect(visibleText(page, "Partially refunded", true)).toBeVisible();
  await expect(visibleText(page, negative(step1))).toBeVisible();
  await page.reload();
  await expect(visibleText(page, "Partially refunded", true)).toBeVisible();
  await expect(visibleText(page, negative(step1))).toBeVisible();
  // the restocked unit is back in "available" at the order's location
  expect(restocked(firstBefore, stock(order.orderId, first))).toEqual({ ledger: 1, level: 1 });
  expect(refunds(order.orderId)).toEqual([{ note: "Damaged in transit", notifyCustomer: true, totalRefunded: step1 }]);

  // ── the stale tab's refund is refused by the service and nothing changes ──
  await staleUi.submit(`Refund ${m(facts.shipping)}`).click();
  await expect(stale.getByRole("alert").filter({ hasText: "Shipping refund is more than the shipping left to refund" })).toBeVisible();
  await expect(stale).toHaveURL(onRefundPage);
  expect(refunds(order.orderId)).toHaveLength(1);
  await stale.close();

  // ── back on the refund screen: only what's left ──
  await refundLink(page).click();
  await expect(page).toHaveURL(onRefundPage);
  await expect(ui.quantity(first)).toHaveValue("0");
  await expect(visibleText(page, "/ 1", true)).toBeVisible();
  await expect(ui.quantity(second)).toHaveValue("0");
  await expect(ui.shipping).toHaveValue("");
  await expect(visibleText(page, "Shipping has been fully refunded", true)).toBeVisible();
  await expect(ui.reason).toHaveValue("");
  await expect(ui.summary("Total available to refund")).toHaveText(m(order.totalPrice - step1));
  await expect(ui.summary("Refunded")).toHaveText(m(step1));

  // shipping is gone now: any amount is an engine error
  await ui.shipping.fill(major(100));
  await expect(visibleText(page, `You can refund up to ${m(0)} of shipping`, true)).toBeVisible();
  await ui.shipping.fill("");

  // ── step 2: everything else, without notifying the customer ──
  await ui.quantity(first).fill("1");
  await ui.quantity(second).fill("2");
  await expect(ui.summary("Refund total")).toHaveText(m(step2));
  await expect(ui.amount).toHaveValue(major(step2));
  await ui.notify.click();
  await expect(ui.notify).not.toBeChecked();
  const firstBefore2 = stock(order.orderId, first);
  const secondBefore = stock(order.orderId, second);
  await ui.submit(`Refund ${m(step2)}`).click();
  await expect(page).toHaveURL(onOrderPage);
  const paymentStatus = page.getByRole("region", { name: "Payment", exact: true }).filter({ visible: true }).getByRole("heading", { level: 2 });
  await expect(paymentStatus).toHaveText("Refunded");
  await expect(visibleText(page, negative(order.totalPrice))).toBeVisible();
  await page.reload();
  await expect(paymentStatus).toHaveText("Refunded");
  await expect(page.getByText("Partially refunded", { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(visibleText(page, negative(order.totalPrice))).toBeVisible();
  expect(restocked(firstBefore2, stock(order.orderId, first))).toEqual({ ledger: 1, level: 1 });
  expect(restocked(secondBefore, stock(order.orderId, second))).toEqual({ ledger: 2, level: 2 });
  expect(refunds(order.orderId)).toEqual([
    { note: "Damaged in transit", notifyCustomer: true, totalRefunded: step1 },
    { note: null, notifyCustomer: false, totalRefunded: step2 },
  ]);

  // ── nothing left: the screen says so and can't submit ──
  await page.goto(`${APP_URL}${refundUrl}`);
  await expect(visibleText(page, "Nothing left to refund", true)).toBeVisible();
  await expect(ui.summary("Total available to refund")).toHaveText(m(0));
  await expect(ui.submit(`Refund ${m(0)}`)).toBeDisabled();
});
