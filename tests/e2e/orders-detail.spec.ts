import { execFileSync } from "node:child_process";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money";
import { createOrder } from "../support/order-spec";

/**
 * Orders › order page: real orders placed through the order writer (scripts/create-test-order.ts).
 * Covers totals and "Mark as paid", notes, tags, timeline comments and archiving (all asserted
 * after a reload), the packing slip, cancelling with restock (plus the service error a stale page
 * gets when cancelling again), and the fulfillment card: tracking validation, delivery status and
 * cancelling the fulfillment. Uses the seeded demo store and its owner account (local test fixture).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const ROOT = process.cwd();
const OWNER = { email: "owner@example.com", password: "password123" };
const CURRENCY = "USD";

/** Test setup only: fulfill every remaining unit of the order through the orders service (no email). */
function fulfillEverything(orderId: string) {
  const code = `Promise.all([import(${JSON.stringify(path.join(ROOT, "src/server/db.ts"))}), import(${JSON.stringify(path.join(ROOT, "src/server/modules/orders/operations.ts"))})]).then(async ([{ db }, { createFulfillment }]) => {
    const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId: ${JSON.stringify(orderId)} }, include: { lineItems: true } });
    await createFulfillment(fo.storeId, fo.orderId, { fulfillmentOrderId: fo.id, lines: fo.lineItems.map((l) => ({ fulfillmentOrderLineItemId: l.id, quantity: l.remainingQuantity })), tracking: null, notifyCustomer: false }, null);
    await db.$disconnect();
  });`;
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const money = (minor: number) => formatMoney(minor, CURRENCY);
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
/** A row of the payment card's summary tables, found by its label. */
const summaryRow = (card: Locator, label: string) => card.getByRole("row").filter({ has: card.page().getByRole("rowheader", { name: label, exact: true }) });
/** A side card, found by its heading. */
const sideCard = (page: Page, title: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

test("order page: totals, mark as paid, note, tag, comment, archive and packing slip", async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const note = `Leave the parcel with the neighbour ${run}`;
  const tag = `e2e-${run}`;
  const comment = `Called the customer to confirm the address ${run}`;
  const order = createOrder({ payment: "manual", lines: 2, quantity: 2 });
  const orderUrl = `/store/demo/orders/${order.orderId}`;

  await login(page);
  await page.goto(orderUrl);

  // ── header and money summary for an unpaid manual-payment order ──
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible();
  await expect(page.getByText(/ from Online Store$/)).toBeVisible();
  const payment = page.getByRole("region", { name: "Payment" });
  await expect(payment.getByText("Payment pending", { exact: true })).toBeVisible();
  await expect(page.getByText("Payment pending", { exact: true })).toHaveCount(2); // header badge + card
  await expect(page.getByText("Unfulfilled", { exact: true }).first()).toBeVisible();
  await expect(summaryRow(payment, "Subtotal")).toContainText("4 items");
  await expect(summaryRow(payment, "Shipping")).toContainText("Standard");
  await expect(summaryRow(payment, "Shipping")).toContainText(money(500));
  await expect(summaryRow(payment, "Subtotal")).toContainText(money(order.totalPrice - 500));
  await expect(summaryRow(payment, "Total")).toContainText(money(order.totalPrice));
  await expect(summaryRow(payment, "Paid by customer")).toContainText(money(0));
  await expect(summaryRow(payment, "Balance")).toContainText(money(order.totalPrice));

  // one open fulfillment order with both lines and the Fulfill link
  const unfulfilled = page.getByRole("region", { name: "Unfulfilled (4)" });
  await expect(unfulfilled.getByRole("listitem")).toHaveCount(2);
  const fulfillLink = unfulfilled.getByRole("link", { name: "Fulfill items" });
  await expect(fulfillLink).toHaveAttribute("href", new RegExp(`${orderUrl}/fulfill\\?fo=`));

  // customer and addresses
  const customer = sideCard(page, "Customer");
  await expect(customer.locator('a[href^="/store/demo/customers/"]')).toHaveCount(1);
  await expect(customer.getByText(/^\d+ orders?$/)).toBeVisible();
  await expect(customer.getByRole("link", { name: "buyer@example.com" })).toHaveAttribute("href", "mailto:buyer@example.com");
  await expect(customer.getByLabel("Shipping address")).toContainText("1 Main St");
  await expect(customer.getByText("Same as shipping address")).toBeVisible();
  await expect(sideCard(page, "Conversion summary")).toContainText("Online Store");

  // transactions list is collapsed until asked for
  const transactions = payment.getByRole("table", { name: "Transactions" });
  await expect(transactions).toHaveCount(0);
  await payment.getByRole("button", { name: /^Show transactions/ }).click();
  await expect(transactions.getByRole("row").nth(1)).toContainText("Sale");
  await expect(transactions.getByRole("row").nth(1)).toContainText("Pending");

  // ── mark as paid (confirm dialog) ──
  await payment.getByRole("button", { name: "Mark as paid" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Mark as paid?" });
  await expect(confirm).toContainText(money(order.totalPrice));
  await confirm.getByRole("button", { name: "Mark as paid" }).click();
  await expect(toast(page, "Order marked as paid")).toBeVisible();
  await expect(confirm).toBeHidden();
  await expect(payment.getByText("Paid", { exact: true })).toBeVisible();
  await expect(summaryRow(payment, "Paid by customer")).toContainText(money(order.totalPrice));
  await expect(summaryRow(payment, "Balance")).toContainText(money(0));
  await expect(payment.getByRole("button", { name: "Mark as paid" })).toHaveCount(0);
  // paid order: the header offers a refund
  await expect(page.getByRole("link", { name: "Refund", exact: true })).toHaveAttribute("href", `${orderUrl}/refund`);

  // ── note (edit dialog) ──
  await page.getByRole("button", { name: "Edit notes" }).click();
  const noteDialog = page.getByRole("dialog", { name: "Edit note" });
  await noteDialog.getByLabel("Note", { exact: true }).fill(note);
  await noteDialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Note saved")).toBeVisible();
  await expect(noteDialog).toBeHidden();
  await expect(page.getByTestId("order-note")).toHaveText(note);

  // ── tag (saved on add) ──
  await page.getByLabel("Order tags").fill(tag);
  await page.getByLabel("Order tags").press("Enter");
  await expect(toast(page, "Tags saved")).toBeVisible();
  await expect(page.getByRole("button", { name: `Remove ${tag}` })).toBeVisible();

  // ── timeline comment ──
  const post = page.getByRole("button", { name: "Post", exact: true });
  await expect(post).toBeDisabled(); // nothing written yet
  await page.getByLabel("Comment", { exact: true }).fill(comment);
  await post.click();
  await expect(toast(page, "Comment posted")).toBeVisible();
  await expect(page.getByLabel("Comment", { exact: true })).toHaveValue("");
  const timeline = page.getByRole("list", { name: "Timeline events" });
  await expect(timeline).toContainText(comment);

  // ── archive, then unarchive ──
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(toast(page, "Order archived")).toBeVisible();
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();

  // ── everything is persisted ──
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible();
  await expect(page.getByText("Paid", { exact: true })).toHaveCount(2); // header badge + card
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(page.getByTestId("order-note")).toHaveText(note);
  await expect(page.getByRole("button", { name: `Remove ${tag}` })).toBeVisible();
  await expect(timeline).toContainText(comment);
  await expect(timeline).toContainText(`Order marked as paid: ${money(order.totalPrice)}`);
  await expect(timeline).toContainText("Order note updated");
  // newest first: the comment is above the note update, which is above the payment
  const text = (await timeline.innerText()).replace(/\s+/g, " ");
  expect(text.indexOf(comment)).toBeLessThan(text.indexOf("Order note updated"));
  expect(text.indexOf("Order note updated")).toBeLessThan(text.indexOf("Order marked as paid"));

  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  await expect(toast(page, "Order unarchived")).toBeVisible();
  await expect(page.getByText("Archived", { exact: true })).toHaveCount(0);

  // ── packing slip opens in a new tab: addresses and quantities, no prices ──
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  const [slip] = await Promise.all([page.waitForEvent("popup"), page.getByRole("menuitem", { name: "Print packing slip" }).click()]);
  await expect(slip).toHaveURL(new RegExp(`${orderUrl}/packing-slip$`));
  const sheet = slip.getByRole("article", { name: `Packing slip for order ${order.name}` });
  await expect(sheet).toContainText(`Order ${order.name}`);
  await expect(sheet.getByLabel("Ship to")).toContainText("1 Main St");
  const items = sheet.getByRole("table", { name: "Items" });
  await expect(items.getByRole("row")).toHaveCount(4); // header, 2 lines, total
  await expect(items).toContainText("Total items");
  await expect(items.getByRole("row").last()).toContainText("4");
  await expect(sheet).not.toContainText("$");
  await expect(sheet).toContainText(note);
  await expect(slip.getByRole("button", { name: "Print" })).toBeVisible();
  await slip.close();
});

test("cancel order with restock; a stale page gets the service error", async ({ page, context }) => {
  test.setTimeout(180_000);
  const order = createOrder({ payment: "manual", lines: 2, quantity: 1 });
  const orderUrl = `/store/demo/orders/${order.orderId}`;

  await login(page);
  await page.goto(orderUrl);
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible();
  // a second tab that will still think the order is open
  const stale = await context.newPage();
  await stale.goto(orderUrl);
  await expect(stale.getByRole("heading", { level: 1, name: order.name })).toBeVisible();

  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Cancel order" }).click();
  const dialog = page.getByRole("dialog", { name: `Cancel order ${order.name}?` });
  await expect(dialog.getByRole("checkbox", { name: "Refund payment" })).toBeDisabled(); // nothing was paid
  await expect(dialog.getByRole("checkbox", { name: "Restock items" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Send a notification to the customer" })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "Send a notification to the customer" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Send a notification to the customer" })).not.toBeChecked();
  await dialog.getByLabel("Reason for cancellation").selectOption({ label: "Items unavailable" });
  await dialog.getByLabel("Staff note").fill("Supplier is out of stock");
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(toast(page, "Order cancelled")).toBeVisible();
  await expect(dialog).toBeHidden();

  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Order cancelled on /)).toBeVisible();
  await expect(page.getByText("Reason: Items unavailable")).toBeVisible();
  const timeline = page.getByRole("list", { name: "Timeline events" });
  await expect(timeline).toContainText("Order was cancelled: items unavailable. Items were restocked");
  // the units left the order and show struck through
  await expect(page.getByRole("region", { name: "Removed (2)" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("region", { name: /^Unfulfilled/ })).toHaveCount(0);

  // error path: the stale tab tries to cancel again and gets the service error in a toast
  await stale.getByRole("button", { name: "More actions", exact: true }).click();
  await stale.getByRole("menuitem", { name: "Cancel order" }).click();
  const staleDialog = stale.getByRole("dialog", { name: `Cancel order ${order.name}?` });
  await staleDialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(toast(stale, "This order is already cancelled")).toBeVisible();
  await expect(staleDialog).toBeVisible(); // stays open so nothing is lost
  await stale.close();

  // persisted: still cancelled after a reload, and it can't be cancelled twice
  await page.reload();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(timeline).toContainText("Order was cancelled: items unavailable. Items were restocked");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Print packing slip" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Cancel order/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("fulfillment card: tracking validation, delivery status, cancel fulfillment", async ({ page }) => {
  test.setTimeout(180_000);
  const order = createOrder({ payment: "paid", lines: 1, quantity: 2 });
  fulfillEverything(order.orderId);
  const orderUrl = `/store/demo/orders/${order.orderId}`;
  const fulfillmentName = `${order.name}-F1`;
  const tracking = `1ZE2E${Date.now().toString(36).toUpperCase()}`;

  await login(page);
  await page.goto(orderUrl);
  await expect(page.getByRole("heading", { level: 1, name: order.name })).toBeVisible();
  const card = page.getByRole("region", { name: `Fulfilled ${fulfillmentName}` });
  await expect(card).toContainText("No tracking information");
  await expect(card.getByRole("listitem")).toHaveCount(1);

  // fulfilled items block cancelling the order
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Cancel order/ })).toBeDisabled();
  await page.keyboard.press("Escape");

  // error path: an invalid tracking URL is rejected with a field error
  const menu = card.getByRole("button", { name: `More actions for ${fulfillmentName}` });
  await menu.click();
  await page.getByRole("menuitem", { name: "Add tracking" }).click();
  const dialog = page.getByRole("dialog", { name: "Add tracking" });
  await dialog.getByLabel("Tracking number").fill(tracking);
  await dialog.getByLabel("Shipping carrier").fill("UPS");
  await dialog.getByLabel("Tracking URL").fill("not a url");
  await expect(dialog.getByRole("checkbox", { name: "Send a shipping update to the customer" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Enter a valid URL starting with http:// or https://")).toBeVisible();
  await dialog.getByLabel("Tracking URL").fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Tracking updated")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(card.getByRole("link", { name: tracking })).toHaveAttribute("href", `https://www.ups.com/track?tracknum=${tracking}`);

  // delivery status: recording it now asks whether the customer should be told, checked by default
  // on an order that has an email address. Unchecked here, so this spec stays as silent as it was.
  await menu.click();
  await page.getByRole("menuitem", { name: "Mark as delivered" }).click();
  const deliver = page.getByRole("dialog", { name: `Mark ${fulfillmentName} as delivered?` });
  const tell = deliver.getByRole("checkbox", { name: /Send a .Delivered. email to the customer/ });
  await expect(tell).toBeChecked();
  await tell.click();
  await expect(tell).not.toBeChecked();
  await deliver.getByRole("button", { name: "Mark as delivered" }).click();
  await expect(deliver).toBeHidden();
  await expect(toast(page, `${fulfillmentName} marked as delivered`)).toBeVisible();
  await expect(card.getByText("Delivered", { exact: true })).toBeVisible();

  // edit the saved tracking: the dialog starts from what was saved
  await menu.click();
  await page.getByRole("menuitem", { name: "Edit tracking" }).click();
  const edit = page.getByRole("dialog", { name: "Edit tracking" });
  await expect(edit.getByLabel("Tracking number")).toHaveValue(tracking);
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toBeHidden();

  // cancel the fulfillment: the items go back to unfulfilled
  await menu.click();
  await page.getByRole("menuitem", { name: "Cancel fulfillment" }).click();
  const confirm = page.getByRole("alertdialog", { name: `Cancel fulfillment ${fulfillmentName}?` });
  await confirm.getByRole("button", { name: "Cancel fulfillment" }).click();
  await expect(toast(page, "Fulfillment cancelled")).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Unfulfilled (2)" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("region", { name: "Unfulfilled (2)" }).getByRole("link", { name: "Fulfill items" })).toBeVisible();
  const timeline = page.getByRole("list", { name: "Timeline events" });
  await expect(timeline).toContainText(`Fulfillment ${fulfillmentName} was cancelled`);
  await expect(timeline).toContainText(`${fulfillmentName} marked as delivered`);
  await expect(timeline).toContainText(`Tracking updated to ${tracking}`);
});
