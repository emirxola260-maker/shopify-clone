import { expect, test, type Locator, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { storefrontUrl } from "./urls";

/**
 * Checkout details around the Cash on Delivery flow: states chosen from a list (with every missing
 * address field flagged at once), marketing consent that follows the checkbox, a checkout that
 * shows the cart as it is now after a client-side round trip through /cart, the card-payment
 * return page when a payment can't be confirmed, a change that can't reach the server, and an
 * order status page whose totals add up the way checkout shows them.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });
const STOREFRONT = storefrontUrl("demo");

type Fixture = { storeId: string; productHandle: string; unitPrice: number; code: string };

function fixture(): Fixture {
  const out = execSync("pnpm exec tsx --conditions=react-server tests/support/checkout-fixture.ts", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return JSON.parse(out.trim().split("\n").pop()!);
}

function sql(query: string) {
  const url = process.env.DATABASE_URL!;
  return execSync(`psql "${url}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

const randomCode = () => `E2E${Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("")}`;

/** A free-shipping code (through the discounts service), and lets `productCode` combine with it. */
function freeShippingCode(storeId: string, productCode: string) {
  const code = randomCode();
  const script = [
    `require("dotenv").config({ path: [".env.local", ".env"], quiet: true });`,
    `(async () => {`,
    `  const { saveDiscount } = await import("./src/server/modules/discounts");`,
    `  const { db } = await import("./src/server/db");`,
    `  await saveDiscount(${JSON.stringify(storeId)}, null, { kind: "FREE_SHIPPING", method: "CODE", code: ${JSON.stringify(code)}, combinesWithProductDiscounts: true, startsAt: new Date(Date.now() - 60000) });`,
    `  await db.discount.updateMany({ where: { storeId: ${JSON.stringify(storeId)}, codes: { some: { code: ${JSON.stringify(productCode)} } } }, data: { combinesWithShippingDiscounts: true } });`,
    `  await db.$disconnect();`,
    `})().catch((e) => { console.error(e); process.exit(1); });`,
  ].join("\n");
  execSync(`pnpm exec tsx --conditions=react-server -e '${script}'`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return code;
}

// discount codes only exist for these tests; remove them even when a test fails
const createdCodes: string[] = [];
test.afterEach(() => {
  for (const code of createdCodes.splice(0)) {
    if (/^E2E[A-Z0-9]{6}$/.test(code)) sql(`delete from "Discount" d using "DiscountRedeemCode" c where c."discountId" = d.id and c.code = '${code}'`);
  }
});

test.describe.configure({ timeout: 120_000 });

const usd = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);
/** The value cell of a totals row ("Subtotal", "Total") in an order summary. */
const row = (summary: Locator, label: string) => summary.locator("dl > div").filter({ has: summary.page().locator("dt").filter({ hasText: new RegExp(`^${label}$`) }) }).locator("dd");
/** A row's amount in minor units; 0 when the row isn't shown. */
async function amount(summary: Locator, label: string) {
  const cell = row(summary, label);
  return (await cell.count()) ? Number(((await cell.textContent()) ?? "").replace(/[^0-9]/g, "")) : 0;
}

async function startCheckout(page: Page, fx: Fixture) {
  await page.goto(`${STOREFRONT}/products/${fx.productHandle}`);
  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(page.getByRole("button", { name: "Add to cart" }).first()).toBeEnabled();
  await page.goto(`${STOREFRONT}/checkout`);
  await expect(page.getByRole("complementary", { name: "Order summary" })).toBeVisible();
}

/** Types the email and waits until the cart has it (the page is hydrated and saving). */
async function enterEmail(page: Page, fx: Fixture, email: string) {
  const input = page.getByRole("textbox", { name: "Email" });
  await expect(async () => {
    await input.fill("");
    await input.fill(email);
    await input.blur();
    expect(sql(`select count(*) from "Cart" where "storeId"='${fx.storeId}' and email='${email}'`)).toBe("1");
  }).toPass({ timeout: 20_000 });
}

async function enterIllinoisAddress(page: Page) {
  await page.getByLabel("Country/Region").selectOption("US");
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Last name").fill("Lovelace");
  await page.getByLabel("Address", { exact: true }).fill("12 Market St");
  await page.getByLabel("City").fill("Springfield");
  await page.getByLabel("Postal code").fill("62701");
  await page.getByLabel("State", { exact: true }).selectOption("IL");
  // fields the store's checkout settings may show or require
  for (const [label, value] of [["Company", "Analytical Engines Ltd"], ["Apartment, suite, etc.", "Unit 2"], ["Phone", "+1 217 555 0100"]] as const) {
    const input = page.getByLabel(label, { exact: true });
    if (await input.isVisible()) await input.fill(value);
  }
  await page.getByRole("button", { name: "Continue to shipping" }).click();
  await expect(page.getByRole("radiogroup", { name: "Shipping method" }).getByRole("radio").first()).toBeChecked();
}

async function completeWithCashOnDelivery(page: Page) {
  await page.getByText("Cash on Delivery (COD)").click();
  await page.getByRole("button", { name: "Complete order" }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]+$/);
  return (await page.getByText(/^Order #\d+/).textContent())!.replace("Order ", "").trim();
}

test("US buyers pick their state from a list and the order stores its code", async ({ page }) => {
  const fx = fixture();
  createdCodes.push(fx.code);
  await startCheckout(page, fx);
  await enterEmail(page, fx, `state-${Date.now()}@example.com`);

  const country = page.getByLabel("Country/Region");
  await country.selectOption("US");
  const state = page.getByLabel("State", { exact: true });
  await expect(state).toHaveJSProperty("tagName", "SELECT");
  await expect(state.locator("option", { hasText: "Illinois" })).toHaveAttribute("value", "IL");

  // every missing field is flagged in one go, and the first of them takes the focus
  await page.getByRole("button", { name: "Continue to shipping" }).click();
  for (const message of ["Enter a last name", "Enter an address", "Enter a city", "Select a state"]) await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(page.locator(":focus")).toHaveAttribute("aria-invalid", "true");

  // a country without a list gets a free-text region instead; the state's message goes with the state
  const other = await country.locator("option").evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).find((v) => !["US", "CA", "AU"].includes(v)));
  if (other) {
    await country.selectOption(other);
    await expect(page.getByLabel("Region", { exact: true })).toHaveJSProperty("tagName", "INPUT");
    await expect(state).toHaveCount(0);
    await country.selectOption("CA");
    await expect(page.getByLabel("Province", { exact: true }).locator("option", { hasText: "Ontario" })).toHaveAttribute("value", "ON");
    await expect(page.getByText(/^Select a /)).toHaveCount(0);
    await country.selectOption("US");
  }

  // the state is required (Enter in a field submits the address)
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Last name").fill("Lovelace");
  await page.getByLabel("Address", { exact: true }).fill("12 Market St");
  await page.getByLabel("City").fill("Springfield");
  await page.getByLabel("Postal code").fill("62701");
  await page.getByLabel("Postal code").press("Enter");
  await expect(page.getByText("Select a state")).toBeVisible();
  await expect(state).toBeFocused();

  await enterIllinoisAddress(page);
  const orderName = await completeWithCashOnDelivery(page);
  expect(sql(`select a."provinceCode" || '|' || a.province || '|' || a."countryCode" from "Order" o join "MailingAddress" a on a.id = o."shippingAddressId" where o."storeId"='${fx.storeId}' and o.name='${orderName}'`)).toBe("IL|Illinois|US");
  await expect(page.getByText("Springfield IL 62701")).toBeVisible();
});

test("marketing consent is saved when the checkbox changes after the email", async ({ page }) => {
  const fx = fixture();
  createdCodes.push(fx.code);
  const email = `consent-${Date.now()}@example.com`;
  await startCheckout(page, fx);
  await enterEmail(page, fx, email);

  const consent = page.getByRole("checkbox", { name: "Email me with news and offers" });
  const saved = () => sql(`select "acceptsMarketing" from "Cart" where "storeId"='${fx.storeId}' and email='${email}'`);
  await expect(consent).not.toBeChecked();
  await consent.check();
  await expect.poll(saved).toBe("t");
  await consent.uncheck();
  await expect.poll(saved).toBe("f");

  await enterIllinoisAddress(page);
  const orderName = await completeWithCashOnDelivery(page);
  expect(sql(`select "customerAcceptsMarketing" from "Order" where "storeId"='${fx.storeId}' and name='${orderName}'`)).toBe("f");
});

test("returning to checkout after changing the cart shows the new quantity and total", async ({ page }) => {
  const fx = fixture();
  createdCodes.push(fx.code);
  await startCheckout(page, fx);
  await enterEmail(page, fx, `revisit-${Date.now()}@example.com`);
  const summary = page.getByRole("complementary", { name: "Order summary" });
  await expect(summary.getByRole("listitem").first()).toContainText("Quantity: 1");
  await expect(row(summary, "Subtotal")).toHaveText(usd(fx.unitPrice));
  const firstTotal = await row(summary, "Total").textContent();

  // client-side navigations (no reload): Next keeps the checkout page mounted while on /cart
  await page.evaluate(() => Object.assign(window, { __sameDocument: true }));
  await page.getByRole("link", { name: "Cart", exact: true }).click();
  await page.waitForURL(/\/cart$/);
  await page.getByRole("button", { name: /^Increase quantity of / }).first().click();
  await expect(page.getByText(usd(2 * fx.unitPrice)).first()).toBeVisible();
  await page.getByRole("link", { name: "Check out" }).click();
  await page.waitForURL(/\/checkout$/);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);

  await expect(summary.getByRole("listitem").first()).toContainText("Quantity: 2");
  await expect(row(summary, "Subtotal")).toHaveText(usd(2 * fx.unitPrice));
  await expect(row(summary, "Total")).not.toHaveText(firstTotal!);
  // no address yet: the total is the items less discounts plus estimated taxes
  const expected = 2 * fx.unitPrice - (await amount(summary, "Discounts")) + (await amount(summary, "Estimated taxes"));
  await expect(row(summary, "Total")).toContainText(usd(expected));
});

test("the card payment return page explains a payment it can't confirm", async ({ page, browser }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  const fx = fixture();
  createdCodes.push(fx.code);
  await startCheckout(page, fx);

  // Stripe isn't configured locally, so the payment can't be confirmed: a message, not an error page
  await page.goto(`${STOREFRONT}/checkout/processing?payment_intent=pi_e2e_unknown_payment&redirect_status=succeeded`);
  await expect(page.getByRole("heading", { name: "Your payment didn't go through" })).toBeVisible();
  await expect(page.locator("h1 + p")).not.toBeEmpty();
  await page.getByRole("link", { name: "Return to checkout" }).click();
  await page.waitForURL(/\/checkout$/);
  await expect(page.getByRole("complementary", { name: "Order summary" })).toBeVisible();

  // without an intent there is nothing to confirm
  await page.goto(`${STOREFRONT}/checkout/processing`);
  await expect(page.getByRole("heading", { name: "We couldn't find your payment" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Return to checkout" })).toBeVisible();
  expect(pageErrors).toEqual([]);

  // a browser without the store's checkout (a bank app can open another one) is never told it failed
  const elsewhere = await browser.newContext();
  try {
    const other = await elsewhere.newPage();
    await other.goto(`${STOREFRONT}/checkout/processing?payment_intent=pi_e2e_unknown_payment&redirect_status=succeeded`);
    await expect(other.getByRole("heading", { name: "We can't show this payment here" })).toBeVisible();
    await expect(other.getByText("didn't go through")).toHaveCount(0);
  } finally {
    await elsewhere.close();
  }
});

test("a checkout change that can't reach the store shows a message instead of an error page", async ({ page }) => {
  const fx = fixture();
  createdCodes.push(fx.code);
  await startCheckout(page, fx);
  await enterEmail(page, fx, `offline-${Date.now()}@example.com`);

  // server actions are POSTs to the page: drop them as a lost connection would
  await page.route(/\/checkout$/, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
  await page.getByLabel("Discount code").fill(fx.code);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("We couldn't reach the store. Check your connection and try again.")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Order summary" })).toBeVisible();

  // back online, the same click works
  await page.unroute(/\/checkout$/);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("button", { name: `Remove ${fx.code}` })).toBeVisible();
  await expect(page.getByText("We couldn't reach the store.")).toHaveCount(0);
});

test("the order status page shows discounts once and the order total", async ({ page }) => {
  const fx = fixture();
  createdCodes.push(fx.code);
  const shippingCode = freeShippingCode(fx.storeId, fx.code);
  createdCodes.push(shippingCode);
  await startCheckout(page, fx);
  await enterEmail(page, fx, `totals-${Date.now()}@example.com`);
  await enterIllinoisAddress(page);

  for (const code of [fx.code, shippingCode]) {
    await page.getByLabel("Discount code").fill(code);
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("button", { name: `Remove ${code}` })).toBeVisible();
  }
  const orderName = await completeWithCashOnDelivery(page);

  const [totalPrice, totalDiscounts, lineItems, shippingOriginal, shippingCharged, tax, taxesIncluded] = sql(
    `select o."totalPrice", o."totalDiscounts", o."totalLineItemsPrice", sum(s."originalPrice"), sum(s."discountedPrice"), o."totalTax", o."taxesIncluded" from "Order" o join "ShippingLine" s on s."orderId" = o.id where o."storeId"='${fx.storeId}' and o.name='${orderName}' group by o.id`,
  ).split("|");
  // both codes applied: 10% off the item and the shipping for free
  const itemDiscount = Math.round(fx.unitPrice * 0.1);
  expect(Number(shippingOriginal)).toBeGreaterThan(0);
  expect(Number(shippingCharged)).toBe(0);
  expect(Number(totalDiscounts)).toBe(itemDiscount + Number(shippingOriginal));
  expect(Number(totalPrice)).toBe(Number(lineItems) - itemDiscount + (taxesIncluded === "t" ? 0 : Number(tax)));

  const summary = page.getByRole("complementary", { name: "Order summary" });
  await expect(row(summary, "Subtotal")).toHaveText(usd(Number(lineItems)));
  await expect(row(summary, "Discounts")).toHaveText(`-${usd(itemDiscount)}`);
  await expect(row(summary, "Shipping")).toContainText("Free");
  await expect(row(summary, "Total")).toContainText(usd(Number(totalPrice)));
  await expect(row(summary, "Refunded")).toHaveCount(0);
});
