import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Settings › Markets, end to end: a market that re-prices Iceland and shows it euros.
 *
 * It runs against a store of its own, and has to — a market changes what every buyer in a country
 * is charged, which is not something to do to the shared demo store the buying suites price against.
 *
 * What it proves, in one run: the same product page answers €59.68 EUR with an "approximate,
 * charged in USD" line to a request carrying `x-vercel-ip-country: IS` and $50.00 to one without;
 * an order bought from that market is stored in USD with the market, its adjustment and the
 * presentment pair recorded; and deleting the market puts the storefront back without touching the
 * order that was already placed.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const EMAIL = `e2e-markets-${run}@example.com`;
const PASSWORD = `pw-${run}-Aa1!`;
const STORE = { name: `Markets ${run}`, handle: `markets-${run}` };
const STOREFRONT = storefrontUrl(STORE.handle);
const PRODUCT = `E2E Market Tee ${run}`;
const MARKET = "E2E Iceland";
const TWIN = "E2E Twin Market";
const PAYMENT = "E2E Cash";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = '${STORE.handle}'`);

test.afterAll(() => {
  const id = storeId();
  if (id) {
    // fulfillment orders hold the location with ON DELETE RESTRICT, so orders go first
    sql(`delete from "Order" where "storeId" = '${id}'`);
    sql(`delete from organization where slug = '${STORE.handle}'`);
  }
  sql(`delete from "user" where email = '${EMAIL}'`);
});

const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
const cardNamed = (page: Page, title: string) => page.locator("section.p-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

test("a market prices Iceland at +10% and shows it euros, then gives the storefront back", async ({ page, browser }) => {
  test.setTimeout(600_000);

  // ── a store of its own ──────────────────────────────────────────────────────
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Markets Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  // the store seed gives every new store its catch-all market
  expect(sql(`select "isPrimary" || ':' || status from "Market" where "storeId" = '${storeId()}'`)).toBe("true:ACTIVE");

  // ── something to sell, and a way to pay for it ──────────────────────────────
  await page.goto(`/store/${STORE.handle}/products/new`);
  await page.getByLabel("Title", { exact: true }).fill(PRODUCT);
  await page.getByLabel("Price", { exact: true }).fill("50.00");
  await page.getByLabel("Available at Shop location").fill("10");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product created")).toBeVisible({ timeout: 60_000 });
  const productHandle = sql(`select handle from "Product" where "storeId" = '${storeId()}'`);
  expect(productHandle).not.toBe("");

  await page.goto(`/store/${STORE.handle}/settings/payments`);
  await page.getByRole("button", { name: "Add manual method" }).click();
  await page.getByRole("menuitem", { name: "Create custom payment method" }).click();
  const payment = page.getByRole("dialog", { name: "Create custom payment method" });
  await payment.getByLabel("Name", { exact: true }).fill(PAYMENT);
  await payment.getByRole("button", { name: "Save", exact: true }).click();
  await expect(payment).toBeHidden();

  // ── Settings › Markets ──────────────────────────────────────────────────────
  await page.goto(`/store/${STORE.handle}/settings/markets`);
  await expect(page.getByRole("heading", { name: "Markets", level: 1 })).toBeVisible({ timeout: 60_000 });

  // the primary market is the catch-all: nothing about it can be turned off or removed
  const primary = cardNamed(page, "Primary market");
  await expect(primary).toContainText("Rest of world");
  await expect(primary.getByRole("button")).toHaveCount(0);
  await expect(page.getByText("No other markets yet")).toBeVisible();

  // ── a market for Iceland, and the two refusals a merchant meets on the way ──
  // tab 1 starts one while tab 2 finishes another: the server, not the picker, has to answer
  await page.getByRole("button", { name: "Add market", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add market" });
  await dialog.getByLabel("Name", { exact: true }).fill(TWIN);
  await dialog.getByLabel("Search countries").fill("Iceland");
  await dialog.getByRole("checkbox", { name: "Iceland", exact: true }).check();

  const other = await page.context().newPage();
  await other.goto(`/store/${STORE.handle}/settings/markets`);
  await other.getByRole("button", { name: "Add market", exact: true }).first().click();
  const otherDialog = other.getByRole("dialog", { name: "Add market" });
  await otherDialog.getByLabel("Name", { exact: true }).fill(MARKET);
  await otherDialog.getByLabel("Search countries").fill("Iceland");
  await otherDialog.getByRole("checkbox", { name: "Iceland", exact: true }).check();
  await otherDialog.getByLabel("Price adjustment").fill("10");
  await expect(otherDialog.getByText("$50.00 → $55.00")).toBeVisible();
  // a display currency is unusable without a rate, and the field says so
  await otherDialog.getByLabel("Display currency").selectOption("EUR");
  await otherDialog.getByRole("button", { name: "Add market", exact: true }).click();
  await expect(otherDialog.getByText("Set an exchange rate for EUR")).toBeVisible();
  await otherDialog.getByLabel(/Exchange rate/).fill("1.085");
  await otherDialog.getByRole("button", { name: "Add market", exact: true }).click();
  await expect(otherDialog).toBeHidden();
  await expect(toast(other, `${MARKET} added`)).toBeVisible();
  await other.close();

  // back in the first tab: a country belongs to one market, and the refusal names the other one
  await dialog.getByRole("button", { name: "Add market", exact: true }).click();
  await expect(dialog.getByText(`Iceland is already in the ${MARKET} market`)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  const row = cardNamed(page, "Other markets").getByRole("listitem").filter({ hasText: MARKET });
  await expect(row).toContainText("Active");
  await expect(row).toContainText("+10%");
  await expect(row).toContainText("EUR, 1 USD = 1.085");
  await expect(row).toContainText("1 country: Iceland");
  // and the picker says so before the merchant can trip over it again
  await page.getByRole("button", { name: "Add market", exact: true }).first().click();
  await dialog.getByLabel("Search countries").fill("Iceland");
  await expect(dialog.getByRole("checkbox", { name: "Iceland", exact: true })).toBeDisabled();
  await expect(dialog.getByText(`— in ${MARKET}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  // ── the storefront, from Iceland ────────────────────────────────────────────
  const iceland = await browser.newContext({ extraHTTPHeaders: { "x-vercel-ip-country": "IS" } });
  const shopper = await iceland.newPage();
  await shopper.goto(`${STOREFRONT}/products/${productHandle}`);
  await expect(shopper.getByRole("heading", { name: PRODUCT })).toBeVisible({ timeout: 60_000 });
  await expect(shopper.getByText("€59.68 EUR")).toBeVisible();
  await expect(shopper.getByText(/charged \$55\.00 USD at checkout/)).toBeVisible();

  // the header's search dropdown is answered by /api, which sits outside the storefront proxy and
  // has to resolve the market on its own — or the same shirt reads €54.25 here and €59.68 behind it
  await shopper.getByRole("button", { name: "Search", exact: true }).click();
  const search = shopper.getByRole("dialog", { name: "Search" });
  await search.getByPlaceholder("Search").fill(PRODUCT);
  // this is usually the run's first hit on the suggest route, so the wait covers a cold compile of it:
  // on a cleared dev cache that alone has taken longer than the 30 s this used to allow
  await expect(search.getByText("€59.68 EUR")).toBeVisible({ timeout: 90_000 });
  await search.getByRole("button", { name: "Close search" }).click();
  await expect(search).toBeHidden();

  // ── and the same page from anywhere else ────────────────────────────────────
  const anywhere = await browser.newContext();
  const visitor = await anywhere.newPage();
  await visitor.goto(`${STOREFRONT}/products/${productHandle}`);
  await expect(visitor.getByRole("heading", { name: PRODUCT })).toBeVisible({ timeout: 60_000 });
  await expect(visitor.getByText("$50.00").first()).toBeVisible();
  await expect(visitor.getByText(/charged .* at checkout/)).toHaveCount(0);

  // ── buying from Iceland ─────────────────────────────────────────────────────
  await shopper.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(shopper.getByRole("button", { name: "Add to cart" }).first()).toBeEnabled();
  await shopper.goto(`${STOREFRONT}/cart`);
  await expect(shopper.getByText("€59.68 EUR").first()).toBeVisible();
  await expect(shopper.getByText(/charged \$55\.00 USD at checkout/)).toBeVisible();

  await shopper.goto(`${STOREFRONT}/checkout`);
  // the checkout never converts: one number, and it says which currency it is
  await expect(shopper.getByText("Prices at checkout are in USD.")).toBeVisible({ timeout: 60_000 });
  await expect(shopper.getByText("€")).toHaveCount(0);
  await shopper.getByRole("textbox", { name: "Email" }).fill(`buyer-${run}@example.com`);
  await shopper.getByLabel("Country/Region").selectOption("IS");
  await shopper.getByLabel("First name").fill("Ada");
  await shopper.getByLabel("Last name").fill("Lovelace");
  await shopper.getByLabel("Address", { exact: true }).fill("12 Laugavegur");
  await shopper.getByLabel("City").fill("Reykjavik");
  await shopper.getByLabel("Postal code").fill("101");
  for (const [label, value] of [
    ["Company", "Analytical Engines"],
    ["Apartment, suite, etc.", "Unit 2"],
    ["Phone", "+354 555 0100"],
  ] as const) {
    const input = shopper.getByLabel(label, { exact: true });
    if (await input.isVisible()) await input.fill(value);
  }
  await shopper.getByRole("button", { name: "Continue to shipping" }).click();
  await expect(shopper.getByRole("radiogroup", { name: "Shipping method" })).toBeVisible();
  await shopper.getByText(PAYMENT).first().click();
  await shopper.getByRole("button", { name: "Complete order" }).click();
  await shopper.waitForURL(/\/orders\/[0-9a-f-]+$/, { timeout: 90_000 });
  await expect(shopper.getByRole("heading", { name: "Thank you, Ada!" })).toBeVisible();

  // ── the order records what the buyer was shown, and is charged in the store's currency ──
  const marketId = sql(`select id from "Market" where "storeId" = '${storeId()}' and name = '${MARKET}'`);
  const stored = sql(
    `select "currencyCode", "marketId", "marketPriceAdjustmentBps", "presentmentCurrencyCode", "presentmentExchangeRate", "totalLineItemsPrice" from "Order" where "storeId" = '${storeId()}'`,
  ).split("|");
  expect(stored).toEqual(["USD", marketId, "1000", "EUR", "1.085000", "5500"]);
  const orderId = sql(`select id from "Order" where "storeId" = '${storeId()}'`);
  expect(sql(`select "originalUnitPrice" || ':' || "originalTotal" from "LineItem" where "orderId" = '${orderId}'`)).toBe("5500:5500");
  // what was charged equals what the order says it is
  expect(sql(`select (t.amount = o."totalPrice")::text from "OrderTransaction" t join "Order" o on o.id = t."orderId" where t."orderId" = '${orderId}'`)).toBe("true");
  const totalBefore = sql(`select "totalPrice" from "Order" where id = '${orderId}'`);

  // ── removing the market puts the storefront back and leaves the order alone ──
  await page.reload();
  await row.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete ${MARKET}?` });
  await expect(confirm).toContainText("Iceland");
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(toast(page, `${MARKET} removed`)).toBeVisible();

  await shopper.goto(`${STOREFRONT}/products/${productHandle}`);
  await expect(shopper.getByText("$50.00").first()).toBeVisible();
  await expect(shopper.getByText(/charged .* at checkout/)).toHaveCount(0);
  await visitor.goto(`${STOREFRONT}/products/${productHandle}`);
  await expect(visitor.getByText("$50.00").first()).toBeVisible();

  // the market is gone from the order's link, and everything it explained itself with is still there
  expect(
    sql(`select "marketId" is null, "marketPriceAdjustmentBps", "presentmentCurrencyCode", "presentmentExchangeRate", "totalPrice" from "Order" where id = '${orderId}'`),
  ).toBe(`t|1000|EUR|1.085000|${totalBefore}`);

  await iceland.close();
  await anywhere.close();
});
