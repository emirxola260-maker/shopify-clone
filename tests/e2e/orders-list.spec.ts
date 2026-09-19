import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money";
import { sweepDevMail } from "../support/dev-mail";
import { APP_URL, storefrontUrl } from "./urls";

/**
 * Orders › index and Abandoned checkouts.
 *
 * Orders are placed through the real order writer (scripts/create-test-order.ts) with an email
 * unique to this run, so searching for it isolates them from everything else in the demo store.
 * Abandoned checkouts come from tests/support/abandoned-cart-fixture.ts. Uses the seeded demo
 * store and its seed owner account (local test fixture).
 */

const ROOT = process.cwd();
const HANDLE = "demo";
const OWNER = { email: "owner@example.com", password: "password123" };
const MAIL_DIR = path.join(ROOT, ".data", "mail");

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type AbandonedCart = { cartId: string; recoveryToken: string; email: string; productTitle: string; variantTitle: string; unitPrice: number; quantity: number; shipping: number; totalAmount: number; currency: string };
type CartState = { status: string; recoveryEmailState: string; recoveryEmailSentAt: string | null; emailJobs: number };
type MailFile = { to: string[]; subject: string; html: string };

/** Read before the first order is placed, so the sweep below never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/**
 * The three address families this file invents, each with its own per-run suffix: the buyer of its
 * two orders, the shopper who abandoned a checkout, and the `stale-` copy of that one. Nothing else
 * prunes `.data/mail`, and the predicate is on the recipient rather than the timestamp because the
 * dev server and the other Playwright worker write into the same directory in the same window.
 */
const OURS = /^(orders-list|abandoned|stale-abandoned)-[0-9a-z]+@example\.com$/;

test.afterAll(() => {
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.test(address)));
});

/** Run a tsx helper script and parse the JSON line it prints last (pg warnings go to stderr). */
function runScript<T>(script: string, arg: object): T {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", script, JSON.stringify(arg)], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as T;
}

const createOrder = (opts: { email: string; payment: "manual" | "paid"; lines: number; quantity: number }) =>
  runScript<PlacedOrder>("scripts/create-test-order.ts", { handle: HANDLE, ...opts });
const createAbandonedCart = (email: string) => runScript<AbandonedCart>("tests/support/abandoned-cart-fixture.ts", { handle: HANDLE, email, quantity: 2 });
const inspectCart = (cartId: string) => runScript<CartState>("tests/support/abandoned-cart-fixture.ts", { inspect: cartId });
const expireCart = (cartId: string) => runScript<{ status: string }>("tests/support/abandoned-cart-fixture.ts", { expire: cartId });

/** Recovery emails written by the dev mail transport to .data/mail for this recipient. */
function recoveryEmailsTo(email: string, token: string): MailFile[] {
  let files: string[] = [];
  try {
    files = readdirSync(MAIL_DIR).filter((f) => f.endsWith(".json"));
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
    .filter((m): m is MailFile => Boolean(m && m.to.includes(email) && m.html.includes(`/checkouts/recover/${token}`)));
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const visibleText = (page: Page, text: string | RegExp, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();
const orderRow = (page: Page, name: string) => page.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
const checkoutRef = (cartId: string) => `#${cartId.replace(/-/g, "").slice(-8).toUpperCase()}`;
const usd = (minor: number, currency = "USD") => formatMoney(minor, currency);

test("orders index: tabs, search, status filters, pagination, archive and unarchive", async ({ page }) => {
  test.setTimeout(180_000);
  const email = `orders-list-${Date.now().toString(36)}@example.com`;
  const pending = createOrder({ email, payment: "manual", lines: 1, quantity: 3 });
  const paid = createOrder({ email, payment: "paid", lines: 1, quantity: 1 });

  await login(page);
  await page.goto(`/store/${HANDLE}/orders`);
  await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create order" })).toHaveAttribute("href", `/store/${HANDLE}/orders/drafts/new`);
  for (const tab of ["All", "Unfulfilled", "Unpaid", "Open", "Archived"]) await expect(page.getByRole("tab", { name: tab, exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
  // newest orders first, both of ours are on the first page
  await expect(orderRow(page, paid.name)).toBeVisible();
  await expect(orderRow(page, pending.name)).toBeVisible();

  // search by email → only this run's two orders
  const search = page.getByRole("textbox", { name: "Search orders" });
  await search.fill(email);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(email).replace(/\./g, "\\.")}`));
  const rows = page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: /^Select order / }) });
  await expect(rows).toHaveCount(2);
  await expect(visibleText(page, "1–2 of 2 orders", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();

  // columns
  const pendingRow = orderRow(page, pending.name);
  const paidRow = orderRow(page, paid.name);
  await expect(pendingRow.getByRole("cell").nth(2)).toHaveText(/^(Today|Yesterday) at \d{1,2}:\d{2} (am|pm)$/);
  await expect(pendingRow.getByRole("cell").nth(3)).toHaveText("Test Buyer");
  await expect(pendingRow.getByRole("cell").nth(4)).toHaveText("Online Store");
  await expect(pendingRow.getByRole("cell").nth(5)).toHaveText(usd(pending.totalPrice));
  await expect(pendingRow.getByRole("cell").nth(6)).toHaveText("Payment pending");
  await expect(pendingRow.getByRole("cell").nth(7)).toHaveText("Unfulfilled");
  await expect(pendingRow.getByRole("cell").nth(8)).toHaveText("3 items");
  await expect(pendingRow.getByRole("cell").nth(9)).toHaveText("Standard");
  await expect(paidRow.getByRole("cell").nth(5)).toHaveText(usd(paid.totalPrice));
  await expect(paidRow.getByRole("cell").nth(6)).toHaveText("Paid");
  await expect(paidRow.getByRole("cell").nth(8)).toHaveText("1 item");

  // search by order number (with and without #)
  for (const term of [pending.name, pending.name.replace("#", "")]) {
    await search.fill(term);
    await search.press("Enter");
    await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(term)}(&|$)`));
    await expect(orderRow(page, pending.name)).toBeVisible();
    await expect(orderRow(page, paid.name)).toHaveCount(0);
  }
  await search.fill(email);
  await search.press("Enter");
  await expect(rows).toHaveCount(2);

  // payment status filter chip
  await page.getByRole("button", { name: "Payment status", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Paid", exact: true }).click();
  await expect(page).toHaveURL(/[?&]payment=paid/);
  await expect(orderRow(page, paid.name)).toBeVisible();
  await expect(orderRow(page, pending.name)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Payment status: Paid" })).toBeVisible();
  await page.reload();
  await expect(orderRow(page, paid.name)).toBeVisible();
  await expect(orderRow(page, pending.name)).toHaveCount(0);
  await page.getByRole("button", { name: "Clear payment status filter" }).click();
  await expect(page).not.toHaveURL(/payment=/);
  await expect(rows).toHaveCount(2);

  // fulfillment status filter chip: nothing of ours is fulfilled yet
  await page.getByRole("button", { name: "Fulfillment status", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Fulfilled", exact: true }).click();
  await expect(page).toHaveURL(/[?&]fulfillment=fulfilled/);
  await expect(visibleText(page, "No orders found", true)).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Fulfillment status: Fulfilled" }).click();
  await page.getByRole("menuitemradio", { name: "Unfulfilled", exact: true }).click();
  await expect(page).toHaveURL(/[?&]fulfillment=unfulfilled/);
  await expect(rows).toHaveCount(2);
  await page.getByRole("button", { name: "Clear fulfillment status filter" }).click();
  await expect(page).not.toHaveURL(/fulfillment=/);

  // tabs keep the search
  await page.getByRole("tab", { name: "Unpaid", exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=unpaid/);
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(orderRow(page, pending.name)).toBeVisible();
  await expect(orderRow(page, paid.name)).toHaveCount(0);
  await page.getByRole("tab", { name: "Unfulfilled", exact: true }).click();
  await expect(rows).toHaveCount(2);

  // pagination: a page past the end offers a way back
  await page.goto(`/store/${HANDLE}/orders?q=${encodeURIComponent(email)}&page=2`);
  await expect(visibleText(page, "0 of 2 orders", true)).toBeVisible();
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(page).not.toHaveURL(/page=/);
  await expect(rows).toHaveCount(2);

  // bulk archive the pending order
  await page.getByRole("checkbox", { name: `Select order ${pending.name}` }).click();
  await expect(visibleText(page, "1 selected", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Unarchive orders", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Archive orders", exact: true }).click();
  await expect(visibleText(page, "Archived 1 order", true)).toBeVisible();
  await expect(orderRow(page, pending.name)).toContainText("Archived");
  await page.reload();
  await expect(orderRow(page, pending.name)).toContainText("Archived");
  await expect(orderRow(page, paid.name)).not.toContainText("Archived");

  await page.getByRole("tab", { name: "Archived", exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=archived/);
  await expect(orderRow(page, pending.name)).toBeVisible();
  await expect(orderRow(page, paid.name)).toHaveCount(0);
  await page.getByRole("tab", { name: "Open", exact: true }).click();
  await expect(orderRow(page, paid.name)).toBeVisible();
  await expect(orderRow(page, pending.name)).toHaveCount(0);

  // unarchive it again from the Archived tab
  await page.goto(`/store/${HANDLE}/orders?tab=archived&q=${encodeURIComponent(email)}`);
  await page.getByRole("checkbox", { name: "Select all orders on this page" }).click();
  await expect(page.getByRole("button", { name: "Archive orders", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Unarchive orders", exact: true }).click();
  await expect(visibleText(page, "Unarchived 1 order", true)).toBeVisible();
  await expect(visibleText(page, "No orders found", true)).toBeVisible();
  await page.reload();
  await expect(visibleText(page, "No orders found", true)).toBeVisible();
  await page.goto(`/store/${HANDLE}/orders?q=${encodeURIComponent(email)}`);
  await expect(rows).toHaveCount(2);
  await expect(orderRow(page, pending.name)).not.toContainText("Archived");

  // search with no match
  await search.fill(`nobody-${Date.now()}@example.com`);
  await search.press("Enter");
  await expect(visibleText(page, "No orders found", true)).toBeVisible();
  await expect(visibleText(page, "Try changing the filters or search term.", true)).toBeVisible();
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${HANDLE}/orders$`));

  // the order name opens the order
  await orderRow(page, pending.name).getByRole("link", { name: pending.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${HANDLE}/orders/${pending.orderId}$`));
});

test("abandoned checkouts: list, detail, recovery link, send recovery email, stale checkout error", async ({ page, context }) => {
  test.setTimeout(180_000);
  const email = `abandoned-${Date.now().toString(36)}@example.com`;
  const cart = createAbandonedCart(email);
  const ref = checkoutRef(cart.cartId);
  const recoveryUrl = `${storefrontUrl(HANDLE)}/checkouts/recover/${cart.recoveryToken}`;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_URL });

  await login(page);
  await page.goto(`/store/${HANDLE}/orders/abandoned`);
  await expect(page.getByRole("heading", { level: 1, name: "Abandoned checkouts" })).toBeVisible();
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: ref, exact: true }) });
  await expect(row).toBeVisible();
  await expect(row).toContainText(email);
  await expect(row).toContainText("Casey Shopper");
  await expect(row).toContainText("Not sent");
  await expect(row).toContainText(usd(cart.totalAmount, cart.currency));
  await expect(row).toContainText(/(Today|Yesterday) at \d{1,2}:\d{2} (am|pm)/);

  // detail
  await row.getByRole("link", { name: ref, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${HANDLE}/orders/abandoned/${cart.cartId}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(ref);
  await expect(page.getByRole("link", { name: cart.productTitle, exact: true })).toBeVisible();
  await expect(visibleText(page, `${usd(cart.unitPrice, cart.currency)} × ${cart.quantity}`, true)).toBeVisible();
  const totals = page.getByRole("group", { name: "Checkout totals" });
  await expect(totals).toContainText(`Subtotal${cart.quantity} items${usd(cart.unitPrice * cart.quantity, cart.currency)}`);
  await expect(totals).toContainText(`ShippingStandard${usd(cart.shipping, cart.currency)}`);
  await expect(totals).toContainText(`Total${usd(cart.totalAmount, cart.currency)}`);
  await expect(page.getByRole("link", { name: email, exact: true })).toHaveAttribute("href", `mailto:${email}`);
  await expect(visibleText(page, "42 Market Street", true)).toBeVisible();
  await expect(visibleText(page, "Same as shipping address", true)).toBeVisible();

  // recovery link + copy
  const link = page.getByRole("textbox", { name: "Recovery link" });
  await expect(link).toHaveValue(recoveryUrl);
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(visibleText(page, "Recovery link copied", true)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(recoveryUrl);

  // send the recovery email
  await expect(page.getByText("Not sent", { exact: true }).filter({ visible: true })).toHaveCount(2); // title + card badge
  await page.getByRole("button", { name: "Send recovery email" }).click();
  await expect(visibleText(page, "Recovery email sent", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend recovery email" })).toBeVisible();
  await expect(visibleText(page, `A recovery email was sent to ${email}`)).toBeVisible();
  await page.reload();
  await expect(page.getByText("Sent", { exact: true }).filter({ visible: true })).toHaveCount(2);
  await expect(visibleText(page, `A recovery email was sent to ${email}`)).toBeVisible();
  const state = inspectCart(cart.cartId);
  expect(state.recoveryEmailState).toBe("SENT");
  expect(state.recoveryEmailSentAt).not.toBeNull();
  expect(state.emailJobs).toBeGreaterThanOrEqual(1);
  // the job runner (kicked after the action) delivered it with the same recovery link
  await expect.poll(() => recoveryEmailsTo(email, cart.recoveryToken).length, { timeout: 60_000, intervals: [1000] }).toBeGreaterThanOrEqual(1);

  await page.getByRole("link", { name: "Back" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${HANDLE}/orders/abandoned$`));
  const listRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: ref, exact: true }) });
  await expect(listRow).toContainText("Sent");
  await expect(listRow).not.toContainText("Not sent");

  // error path: the checkout expires while the page is open → the action refuses
  const stale = createAbandonedCart(`stale-${email}`);
  await page.goto(`/store/${HANDLE}/orders/abandoned/${stale.cartId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(checkoutRef(stale.cartId));
  const send = page.getByRole("button", { name: "Send recovery email" });
  await expect(send).toBeEnabled();
  expect(expireCart(stale.cartId).status).toBe("EXPIRED");
  await send.click();
  await expect(visibleText(page, "This checkout was already completed or has expired", true)).toBeVisible();
  await page.reload();
  await expect(visibleText(page, "This checkout was completed or has expired.", true)).toBeVisible();
  await expect(page.getByRole("button", { name: "Send recovery email" })).toBeDisabled();
  const staleState = inspectCart(stale.cartId);
  expect(staleState.recoveryEmailState).toBe("NOT_SENT");
  expect(staleState.emailJobs).toBe(0);
  // expired checkouts leave the list
  await page.goto(`/store/${HANDLE}/orders/abandoned`);
  await expect(page.getByRole("link", { name: ref, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: checkoutRef(stale.cartId), exact: true })).toHaveCount(0);

  // error path: unknown checkout id
  await page.goto(`/store/${HANDLE}/orders/abandoned/00000000-0000-7000-8000-000000000000`);
  await expect(visibleText(page, /could not be found/i)).toBeVisible();
});
