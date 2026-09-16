import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money";
import { APP_URL, storefrontUrl } from "./urls";

/**
 * Orders › Returns: a real paid order (placed through the order writer by
 * scripts/create-test-order.ts, 1 line × 2 units) is fulfilled, one unit is returned, received
 * with Restock and then refunded from the return.
 *
 * What it proves beyond the screens working: the receipt is the only thing that restocks (one
 * RESTOCK ledger row, `return:<id>`), the refund that settles the return moves the money and no
 * stock at all, and the rest of the line can still be restocked afterwards — the cap is per unit,
 * not per line. The buyer's own order status page is checked too. The spec ends by refunding and
 * restocking the second unit, which leaves the demo store's stock where it found it.
 */

const ROOT = process.cwd();
const OWNER = { email: "owner@example.com", password: "password123" };
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const STOREFRONT = storefrontUrl("demo");

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type OrderLine = { id: string; name: string; title: string; quantity: number; discountedTotal: number; inventoryItemId: string; locationId: string };
type OrderFacts = { currency: string; shipping: number; lines: OrderLine[] };
type LedgerRow = { id: string; delta: number; reason: string; uri: string | null; mine: boolean };
type StockSnapshot = { available: number; ledger: LedgerRow[] };
type ReturnRow = { id: string; name: string; status: string };

/** Place an order in the demo store through the real order writer. */
function createOrder(opts: { payment: "manual" | "paid"; lines: number; quantity: number }): PlacedOrder {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: "demo", ...opts })], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
    } catch (e) {
      // other runs order from the same demo catalog: the variant the fixture picked can sell out
      const stderr = String((e as { stderr?: unknown }).stderr ?? "");
      if (attempt >= 5 || !stderr.includes("no longer available")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 * attempt);
    }
  }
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

function orderFacts(orderId: string): OrderFacts {
  return sql<OrderFacts>(`
    SELECT json_build_object(
      'currency', o."currencyCode",
      'shipping', (SELECT COALESCE(SUM(s."discountedPrice"), 0) FROM "ShippingLine" s WHERE s."orderId" = o.id),
      'lines', (
        SELECT json_agg(json_build_object(
          'id', l.id, 'name', l.name, 'title', l.title, 'quantity', l.quantity, 'discountedTotal', l."discountedTotal", 'inventoryItemId', v."inventoryItemId",
          'locationId', (SELECT fo."assignedLocationId" FROM "FulfillmentOrderLineItem" fl JOIN "FulfillmentOrder" fo ON fo.id = fl."fulfillmentOrderId" WHERE fl."lineItemId" = l.id LIMIT 1)
        ) ORDER BY l."createdAt", l.id)
        FROM "LineItem" l JOIN "ProductVariant" v ON v.id = l."variantId" WHERE l."orderId" = o.id
      )
    ) FROM "Order" o WHERE o.id = ${id(orderId)}`);
}

/**
 * InventoryLevel.available for a line's variant at its location, plus the recent "available"
 * ledger rows, flagged when this order's own returns or refunds wrote them.
 */
function stock(orderId: string, line: OrderLine): StockSnapshot {
  const item = id(line.inventoryItemId);
  const location = id(line.locationId);
  return sql<StockSnapshot>(`
    SELECT json_build_object(
      'available', (SELECT available FROM "InventoryLevel" WHERE "inventoryItemId" = ${item} AND "locationId" = ${location}),
      'ledger', COALESCE((
        SELECT json_agg(json_build_object('id', a.id, 'delta', a.delta, 'reason', a.reason, 'uri', a."referenceDocumentUri", 'mine', COALESCE(
          a."referenceDocumentUri" IN (
            SELECT 'return:' || t.id FROM "Return" t WHERE t."orderId" = ${id(orderId)}
            UNION SELECT 'refund:' || r.id FROM "Refund" r WHERE r."orderId" = ${id(orderId)}
          ), false)))
        FROM "InventoryAdjustment" a
        WHERE a."inventoryItemId" = ${item} AND a."locationId" = ${location} AND a.name = 'AVAILABLE' AND a."createdAt" > (now() AT TIME ZONE 'UTC') - interval '1 day'
      ), '[]'::json)
    )`);
}

/**
 * Units this order put back between two snapshots: from the ledger, and from the level itself
 * after taking out what other writers (parallel specs placing orders) changed meanwhile.
 */
function restocked(before: StockSnapshot, after: StockSnapshot) {
  const known = new Set(before.ledger.map((r) => r.id));
  const fresh = after.ledger.filter((r) => !known.has(r.id));
  const sum = (rows: LedgerRow[]) => rows.reduce((s, r) => s + r.delta, 0);
  return { ledger: sum(fresh.filter((r) => r.mine)), level: after.available - before.available - sum(fresh.filter((r) => !r.mine)), rows: fresh.filter((r) => r.mine) };
}

function returnsOf(orderId: string): ReturnRow[] {
  return sql<ReturnRow[]>(`
    SELECT COALESCE(json_agg(json_build_object('id', r.id, 'name', r.name, 'status', r.status) ORDER BY r.number), '[]'::json)
    FROM "Return" r WHERE r."orderId" = ${id(orderId)}`);
}

async function login(page: Page) {
  await page.goto(`${APP_URL}/login`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const visibleText = (page: Page, text: string | RegExp, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();

test("returns: record, receive with restock, refund from the return; stock moves exactly once", async ({ page }) => {
  test.setTimeout(240_000);
  const order = createOrder({ payment: "paid", lines: 1, quantity: 2 });
  const facts = orderFacts(order.orderId);
  expect(facts.lines).toHaveLength(1);
  const [line] = facts.lines;
  expect(line.quantity).toBe(2);
  const m = (amount: number) => formatMoney(amount, facts.currency);
  const unit = Math.round(line.discountedTotal / 2);

  const orderPath = `/store/demo/orders/${order.orderId}`;
  const onOrderPage = new RegExp(`${orderPath}(#|$)`);
  const card = page.getByRole("region", { name: /^Return #/ }).filter({ visible: true });

  await login(page);

  // ── ship both units, so there is something to send back ──
  await page.goto(`${APP_URL}${orderPath}/fulfill`);
  await expect(page.getByRole("heading", { level: 1, name: "Fulfill items" })).toBeVisible();
  await page.getByRole("button", { name: "Fulfill items", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}$`));
  await expect(visibleText(page, "Fulfilled", true)).toBeVisible();

  // ── record the return: one of the two units ──
  await page.getByRole("link", { name: "Return items", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}/returns/new$`));
  await expect(page.getByRole("heading", { level: 1, name: "Return items" })).toBeVisible();
  const quantity = page.getByRole("spinbutton", { name: `Quantity to return for ${line.name}`, exact: true }).filter({ visible: true });
  await expect(quantity).toHaveValue("0");
  await expect(visibleText(page, "/ 2", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Create return", exact: true }).filter({ visible: true })).toBeDisabled();
  await quantity.fill("1");
  await page.getByRole("combobox", { name: `Return reason for ${line.name}`, exact: true }).filter({ visible: true }).selectOption("SIZE_TOO_SMALL");
  await page.getByRole("textbox", { name: "Return note", exact: true }).filter({ visible: true }).fill("Customer is posting it back");
  await page.getByRole("button", { name: "Create return", exact: true }).filter({ visible: true }).click();

  await expect(page).toHaveURL(onOrderPage);
  const [recorded] = returnsOf(order.orderId);
  expect(recorded.status).toBe("OPEN");
  expect(recorded.name).toBe(`${order.name}-R1`);
  await expect(visibleText(page, `Return ${recorded.name} created`, true)).toBeVisible(); // toast
  await expect(card).toBeVisible();
  await expect(card.getByText("Open", { exact: true })).toBeVisible();
  await expect(card.getByText("Size was too small", { exact: false })).toBeVisible();
  await expect(card.getByText("0 of 1 received", { exact: true })).toBeVisible();

  // it shows up on the Returns list, which links back to this order
  await page.goto(`${APP_URL}/store/demo/orders/returns?q=${encodeURIComponent(order.name)}`);
  const row = page.getByRole("row").filter({ hasText: recorded.name }).filter({ visible: true });
  await expect(row).toBeVisible();
  await expect(row.getByText("Open", { exact: true })).toBeVisible();
  await row.getByRole("link", { name: recorded.name, exact: true }).click();
  await expect(page).toHaveURL(onOrderPage);

  // ── receive it with Restock: the one and only place stock comes back ──
  const beforeReceipt = stock(order.orderId, line);
  await card.getByRole("link", { name: "Receive items", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}/returns/receive\\?r=`));
  await expect(page.getByRole("heading", { level: 1, name: "Receive items" })).toBeVisible();
  await expect(visibleText(page, `${order.name} · ${recorded.name}`, true)).toBeVisible();
  const received = page.getByRole("spinbutton", { name: `Quantity received for ${line.name}`, exact: true }).filter({ visible: true });
  await expect(received).toHaveValue("1");
  await expect(page.getByRole("combobox", { name: `What happens to ${line.name}`, exact: true }).filter({ visible: true })).toHaveValue("RESTOCK");
  await page.getByRole("button", { name: "Receive items", exact: true }).filter({ visible: true }).click();

  await expect(page).toHaveURL(onOrderPage);
  await expect(visibleText(page, /^Received 1 item, 1 back in stock/)).toBeVisible(); // toast
  await expect(card.getByText("Closed", { exact: true })).toBeVisible();
  await expect(card.getByText("1 of 1 received", { exact: true })).toBeVisible();
  await expect(card.getByText("1 restocked", { exact: true })).toBeVisible();
  expect(returnsOf(order.orderId)[0].status).toBe("CLOSED");

  // exactly one unit back, through exactly one ledger row, and it names the return
  const afterReceipt = stock(order.orderId, line);
  const fromReceipt = restocked(beforeReceipt, afterReceipt);
  expect({ ledger: fromReceipt.ledger, level: fromReceipt.level }).toEqual({ ledger: 1, level: 1 });
  expect(fromReceipt.rows.map((r) => [r.reason, r.delta, r.uri])).toEqual([["RESTOCK", 1, `return:${recorded.id}`]]);

  // ── the buyer sees the return on their own order status page ──
  await page.goto(`${STOREFRONT}/orders/${order.statusPageToken}`);
  await expect(page.getByRole("heading", { level: 2, name: "Return complete" })).toBeVisible();
  await expect(visibleText(page, new RegExp(`${line.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*× 1`))).toBeVisible();

  // ── refund from the return: money moves, stock does not ──
  await page.goto(`${APP_URL}${orderPath}`);
  await card.getByRole("link", { name: "Refund", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}/refund\\?return=`));
  await expect(visibleText(page, `Returned on ${recorded.name}`, true)).toBeVisible();
  const refundQuantity = page.getByRole("spinbutton", { name: `Quantity to refund for ${line.name}`, exact: true }).filter({ visible: true });
  await expect(refundQuantity).toHaveValue("1");
  const restockBox = page.getByRole("listitem", { name: line.name, exact: true }).filter({ visible: true }).getByRole("checkbox", { name: "Restock item", exact: true });
  await expect(restockBox).toBeDisabled();
  await expect(restockBox).not.toBeChecked();
  await expect(visibleText(page, `Stock was dealt with when ${recorded.name} was received`, true)).toBeVisible();

  const beforeRefund = stock(order.orderId, line);
  await page.getByRole("button", { name: `Refund ${m(unit)}`, exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}$`));
  await expect(visibleText(page, `Refunded ${m(unit)}`, true)).toBeVisible(); // toast
  await expect(visibleText(page, "Partially refunded", true)).toBeVisible();
  const fromRefund = restocked(beforeRefund, stock(order.orderId, line));
  expect({ ledger: fromRefund.ledger, level: fromRefund.level }).toEqual({ ledger: 0, level: 0 });
  await expect(card.getByText("1 refunded", { exact: true })).toBeVisible();
  await expect(card.getByText(`Refunded through this return: ${m(unit)}`, { exact: true })).toBeVisible();

  // ── the other unit can still be refunded *and* restocked: the cap is per unit, not per line ──
  await page.getByRole("link", { name: "Refund", exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}/refund$`));
  await refundQuantity.fill("1");
  await expect(visibleText(page, "1 came back on a return and is already in stock", true)).toBeVisible();
  await expect(restockBox).toBeEnabled();
  await expect(restockBox).toBeChecked();
  const beforeLast = stock(order.orderId, line);
  await page.getByRole("button", { name: `Refund ${m(unit)}`, exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`${orderPath}$`));
  // the demo store's stock ends where it started: 2 sold, 1 returned, 1 refunded back on the shelf
  const fromLast = restocked(beforeLast, stock(order.orderId, line));
  expect({ ledger: fromLast.ledger, level: fromLast.level }).toEqual({ ledger: 1, level: 1 });
});
