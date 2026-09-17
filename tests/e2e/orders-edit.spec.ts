import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money";
import { APP_URL } from "./urls";

/**
 * Orders › Edit items: one save on a paid, unfulfilled order (placed through the order writer by
 * scripts/create-test-order.ts, 1 line × 2 units + $5.00 shipping) that adds a unit of a catalogue
 * product and takes one unit off the line that is there.
 *
 * What it proves beyond the screen working: the two halves of an edit are independent — the removed
 * unit's money goes back on the original payment through a Refund linked to the OrderEdit, while
 * the added unit leaves a balance the customer owes that "Mark as paid" then collects to the cent
 * and no further. Stock is checked as a delta both ways (the removed unit back on the shelf, the
 * added one committed), fulfilledQuantity never moves, and a second submit carrying the same edit
 * id — what the screen sends when the first answer is lost — changes nothing at all.
 *
 * Uses the seeded demo store and its seed owner account (local test fixture), and cancels the order
 * it placed afterwards, so the store's stock and order list are left as they were found.
 */

const ROOT = process.cwd();
const OWNER = { email: "owner@example.com", password: "password123" };
const BUYER = "order-edit@example.com";
const DATABASE_URL = process.env.DATABASE_URL ?? "";

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type OrderLine = { id: string; name: string; quantity: number; fulfilledQuantity: number; discountedTotal: number; inventoryItemId: string; locationId: string };
type OrderFacts = { currency: string; shipping: number; lines: OrderLine[] };
type Addable = { variantId: string; inventoryItemId: string; title: string; price: number };
type StockSnapshot = { available: number; ledger: { id: string; delta: number; reason: string; mine: boolean }[] };
type OrderMoney = { totalPrice: number; currentTotalPrice: number; totalReceived: number; totalRefunded: number; totalOutstanding: number; financialStatus: string };
type EditRow = { id: string; refundId: string | null; addedTotal: number; removedTotal: number; applied: boolean; addedLines: number; refundTotal: number | null; editEvents: number };

/** Place an order in the demo store through the real order writer. */
function createOrder(opts: { payment: "manual" | "paid"; lines: number; quantity: number; email: string }): PlacedOrder {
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

/** Line items (in page order), shipping and currency of an order, with each line's stock location. */
function orderFacts(orderId: string): OrderFacts {
  return sql<OrderFacts>(`
    SELECT json_build_object(
      'currency', o."currencyCode",
      'shipping', (SELECT COALESCE(SUM(s."discountedPrice"), 0) FROM "ShippingLine" s WHERE s."orderId" = o.id),
      'lines', (
        SELECT json_agg(json_build_object(
          'id', l.id, 'name', l.name, 'quantity', l."currentQuantity", 'fulfilledQuantity', l."fulfilledQuantity",
          'discountedTotal', l."discountedTotal", 'inventoryItemId', v."inventoryItemId",
          'locationId', (SELECT fo."assignedLocationId" FROM "FulfillmentOrderLineItem" fl JOIN "FulfillmentOrder" fo ON fo.id = fl."fulfillmentOrderId" WHERE fl."lineItemId" = l.id LIMIT 1)
        ) ORDER BY l."createdAt", l.id)
        FROM "LineItem" l JOIN "ProductVariant" v ON v.id = l."variantId" WHERE l."orderId" = o.id
      )
    ) FROM "Order" o WHERE o.id = ${id(orderId)}`);
}

/**
 * A catalogue product this order does not already have: one variant only (so the picker lists it as
 * a single row), tracked, and with stock to spare. Chosen at run time rather than named here, so the
 * spec survives the demo catalogue changing.
 */
function addableProduct(orderId: string): Addable {
  return sql<Addable>(`
    SELECT json_build_object('variantId', v.id, 'inventoryItemId', v."inventoryItemId", 'title', p.title, 'price', v.price)
    FROM "ProductVariant" v
    JOIN "Product" p ON p.id = v."productId"
    JOIN "InventoryItem" i ON i.id = v."inventoryItemId"
    WHERE p."storeId" = (SELECT "storeId" FROM "Order" WHERE id = ${id(orderId)})
      AND p.status = 'ACTIVE' AND i.tracked AND v.price > 0
      AND (SELECT count(*) FROM "ProductVariant" v2 WHERE v2."productId" = p.id) = 1
      AND v.id NOT IN (SELECT l."variantId" FROM "LineItem" l WHERE l."orderId" = ${id(orderId)} AND l."variantId" IS NOT NULL)
      AND (SELECT COALESCE(SUM(il.available), 0) FROM "InventoryLevel" il WHERE il."inventoryItemId" = v."inventoryItemId") >= 5
    ORDER BY p."createdAt", v.position
    LIMIT 1`);
}

/**
 * InventoryLevel.available for one item at one location, plus the recent "available" ledger rows,
 * flagged when this order's own writes (its placement, its edits, its refunds) made them.
 */
function stock(orderId: string, inventoryItemId: string, locationId: string): StockSnapshot {
  const item = id(inventoryItemId);
  const location = id(locationId);
  return sql<StockSnapshot>(`
    SELECT json_build_object(
      'available', (SELECT available FROM "InventoryLevel" WHERE "inventoryItemId" = ${item} AND "locationId" = ${location}),
      'ledger', COALESCE((
        SELECT json_agg(json_build_object('id', a.id, 'delta', a.delta, 'reason', a.reason, 'mine', COALESCE(
          a."referenceDocumentUri" = 'order:' || ${id(orderId)}
          OR a."referenceDocumentUri" IN (SELECT 'refund:' || r.id FROM "Refund" r WHERE r."orderId" = ${id(orderId)}), false)))
        FROM "InventoryAdjustment" a
        WHERE a."inventoryItemId" = ${item} AND a."locationId" = ${location} AND a.name = 'AVAILABLE' AND a."createdAt" > (now() AT TIME ZONE 'UTC') - interval '1 day'
      ), '[]'::json)
    )`);
}

/**
 * Units this order moved between two snapshots: from the ledger, and from the level itself after
 * taking out what other writers (parallel specs buying from the demo store) changed meanwhile.
 */
function moved(before: StockSnapshot, after: StockSnapshot) {
  const known = new Set(before.ledger.map((r) => r.id));
  const fresh = after.ledger.filter((r) => !known.has(r.id));
  const sum = (rows: StockSnapshot["ledger"]) => rows.reduce((s, r) => s + r.delta, 0);
  return { ledger: sum(fresh.filter((r) => r.mine)), level: after.available - before.available - sum(fresh.filter((r) => !r.mine)) };
}

function money(orderId: string): OrderMoney {
  return sql<OrderMoney>(`
    SELECT json_build_object('totalPrice', o."totalPrice", 'currentTotalPrice', o."currentTotalPrice", 'totalReceived', o."totalReceived",
      'totalRefunded', o."totalRefunded", 'totalOutstanding', o."totalOutstanding", 'financialStatus', o."financialStatus")
    FROM "Order" o WHERE o.id = ${id(orderId)}`);
}

/** Every edit on the order, with the refund it is linked to and what it added. */
function edits(orderId: string): EditRow[] {
  return sql<EditRow[]>(`
    SELECT COALESCE(json_agg(json_build_object(
      'id', e.id, 'refundId', e."refundId", 'addedTotal', e."addedTotal", 'removedTotal', e."removedTotal", 'applied', e."appliedAt" IS NOT NULL,
      'addedLines', (SELECT count(*) FROM "LineItem" l WHERE l."orderEditId" = e.id),
      'refundTotal', (SELECT r."totalRefunded" FROM "Refund" r WHERE r.id = e."refundId"),
      'editEvents', (SELECT count(*) FROM "Event" ev WHERE ev."subjectType" = 'ORDER' AND ev."subjectId" = ${id(orderId)} AND ev.action = 'edited')
    ) ORDER BY e."createdAt"), '[]'::json)
    FROM "OrderEdit" e WHERE e."orderId" = ${id(orderId)}`);
}

const refundCount = (orderId: string) => sql<number>(`SELECT count(*) FROM "Refund" WHERE "orderId" = ${id(orderId)}`);

async function login(page: Page) {
  await page.goto(`${APP_URL}/login`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const visibleText = (page: Page, text: string | RegExp, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();

/** Value next to a label in a Summary card (the edit screen's <dl>). */
const summary = (page: Page, label: string) =>
  page
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label}`) })
    .filter({ visible: true })
    .first()
    .locator("xpath=following-sibling::dd[1]");

/** Amount cell of one row of the order page's payment tables. */
const paymentRow = (page: Page, table: string, label: string) =>
  page
    .getByRole("table", { name: table, exact: true })
    .filter({ visible: true })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) })
    .locator("td")
    .last();

test.afterAll(() => {
  // cancel (restocking) and delete what this spec placed, so the demo store is as it was found
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "tests/support/cancel-orders.ts", JSON.stringify({ email: BUYER })], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
});

test("edit: add a catalogue item and take one unit off; money, stock and a replay that changes nothing", async ({ page }) => {
  test.setTimeout(240_000);
  const order = createOrder({ payment: "paid", lines: 1, quantity: 2, email: BUYER });
  const facts = orderFacts(order.orderId);
  expect(facts.lines).toHaveLength(1);
  const [line] = facts.lines;
  expect(line.quantity).toBe(2);
  expect(line.fulfilledQuantity).toBe(0);
  const extra = addableProduct(order.orderId);
  const m = (amount: number) => formatMoney(amount, facts.currency);
  // no tax rates on the demo store, so an added item is owed at its price and a removed unit's
  // half-up share of its line total is what goes back
  const added = extra.price;
  const removed = Math.round(line.discountedTotal / 2);

  const orderPath = `/store/demo/orders/${order.orderId}`;
  const onOrderPage = new RegExp(`${orderPath}$`);
  const onEditPage = new RegExp(`${orderPath}/edit$`);

  await login(page);

  // ── the order page's More actions menu offers the edit screen ──
  await page.goto(`${APP_URL}${orderPath}`);
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible({ timeout: 60_000 });
  await expect(paymentRow(page, "Payment summary", "Total")).toHaveText(m(order.totalPrice));
  await page.getByRole("button", { name: "More actions" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Edit items", exact: true }).click();
  await expect(page).toHaveURL(onEditPage);
  await expect(page.getByRole("heading", { level: 1, name: "Edit items" })).toBeVisible({ timeout: 60_000 });
  await expect(visibleText(page, order.name, true)).toBeVisible();

  // ── take one of the two units off ──
  const removeQuantity = page.getByRole("spinbutton", { name: `Quantity to remove for ${line.name}`, exact: true }).filter({ visible: true });
  await expect(removeQuantity).toHaveValue("0");
  await expect(visibleText(page, "/ 2", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes", exact: true }).filter({ visible: true })).toBeDisabled();
  await removeQuantity.fill("1");
  await expect(summary(page, "Removed")).toHaveText(`−${m(removed)}`);
  await expect(summary(page, "Refunded to the customer")).toHaveText(m(removed));

  // ── add one of a catalogue product through the shared picker ──
  await page.getByRole("button", { name: "Add items", exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Select products" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search products", exact: true }).fill(extra.title);
  await page.getByRole("dialog").getByRole("checkbox", { name: extra.title, exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // the summary shows two independent figures, never one netted number
  await expect(summary(page, "Added")).toHaveText(m(added));
  await expect(summary(page, "Tax on added items")).toHaveText(m(0));
  await expect(summary(page, "New order total")).toHaveText(m(order.totalPrice + added));
  await expect(summary(page, "Customer owes")).toHaveText(m(added));
  await expect(summary(page, "Refunded to the customer")).toHaveText(m(removed));
  await expect(visibleText(page, `${m(added)} of that is new. Collect it with Mark as paid on the order.`, true)).toBeVisible();

  const teeBefore = stock(order.orderId, line.inventoryItemId, line.locationId);
  const extraBefore = stock(order.orderId, extra.inventoryItemId, line.locationId);

  // ── the first save reaches the server, but its answer never gets back ──
  // that is exactly when the screen re-sends the same edit id, so it must be the one that is tested
  let breakOnce = true;
  await page.route(`**${orderPath}/edit`, async (route) => {
    if (!breakOnce || route.request().method() !== "POST") return route.continue();
    breakOnce = false;
    await route.fetch(); // the server really applies the edit…
    await route.abort("failed"); // …and the browser never hears about it
  });
  const save = page.getByRole("button", { name: "Save changes", exact: true }).filter({ visible: true });
  await save.click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(visibleText(page, `${m(removed)} will go back to Manual`)).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Something went wrong. Try again." })).toBeVisible();
  await expect(page).toHaveURL(onEditPage);
  expect(edits(order.orderId)).toHaveLength(1);

  // ── the same edit again: the id is the idempotency key, so this one only reports what happened ──
  await page.unroute(`**${orderPath}/edit`);
  await save.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page).toHaveURL(onOrderPage);
  await expect(visibleText(page, "Order updated", true)).toBeVisible(); // toast

  // one edit, one refund, one timeline entry — whatever the browser did
  const [edit] = edits(order.orderId);
  expect(edit).toMatchObject({ applied: true, addedTotal: added, removedTotal: removed, addedLines: 1, refundTotal: removed, editEvents: 1 });
  expect(edit.refundId).toBe(edit.id); // the edit id is the refund's id too
  expect(refundCount(order.orderId)).toBe(1);

  // ── the order page after the edit ──
  await page.reload();
  await expect(paymentRow(page, "Payment summary", "Total")).toHaveText(m(order.totalPrice + added));
  await expect(paymentRow(page, "Payment totals", "Refunded")).toHaveText(m(-removed));
  await expect(paymentRow(page, "Payment totals", "Balance")).toHaveText(m(added));
  await expect(visibleText(page, "Customer owes", true)).toBeVisible();
  // one timeline entry naming both halves, and the customer heard about it (Notify was on)
  await expect(visibleText(page, `Order edited: added 1 × ${extra.title} (${m(added)} owed); removed 1 × ${line.name} (${m(removed)} refunded)`)).toBeVisible();
  await expect(visibleText(page, `Order edited email was sent to ${BUYER}`, true)).toBeVisible();
  await expect(visibleText(page, "Added by an edit", true)).toBeVisible();

  // ── stock: the removed unit is back on the shelf, the added one is committed off it ──
  expect(moved(teeBefore, stock(order.orderId, line.inventoryItemId, line.locationId))).toEqual({ ledger: 1, level: 1 });
  expect(moved(extraBefore, stock(order.orderId, extra.inventoryItemId, line.locationId))).toEqual({ ledger: -1, level: -1 });

  // nothing shipped, and the edit never pretended otherwise
  const after = orderFacts(order.orderId);
  expect(after.lines.map((l) => l.fulfilledQuantity)).toEqual([0, 0]);
  expect(after.lines.map((l) => l.quantity)).toEqual([line.quantity - 1, 1]);
  expect(after.lines[1].locationId).toBe(line.locationId);

  // ── Mark as paid collects the added item, to the cent and no further ──
  const beforePaid = money(order.orderId);
  expect(beforePaid).toMatchObject({ totalPrice: order.totalPrice + added, currentTotalPrice: order.totalPrice + added - removed, totalRefunded: removed, totalOutstanding: added });
  await page.getByRole("button", { name: "Mark as paid", exact: true }).filter({ visible: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Mark as paid", exact: true }).click();
  await expect(visibleText(page, "Order marked as paid", true)).toBeVisible(); // toast
  await expect(paymentRow(page, "Payment totals", "Balance")).toHaveText(m(0));
  const paid = money(order.orderId);
  expect(paid.totalReceived - beforePaid.totalReceived).toBe(added);
  expect({ outstanding: paid.totalOutstanding, refunded: paid.totalRefunded }).toEqual({ outstanding: 0, refunded: removed });
});
