import { expect, test } from "@playwright/test";
import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { APP_URL, storefrontUrl } from "./urls";

/**
 * Phase 2 "done when" (manual payments): a buyer adds a product, enters contact and address,
 * gets shipping rates, applies a discount code and completes a Cash on Delivery checkout; the
 * order status page shows the order, the order is stored with the discount and a pending
 * payment, and the confirmation email is delivered by the job runner.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });
const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data", "mail");

type Fixture = { storeId: string; productHandle: string; unitPrice: number; code: string };

function fixture(): Fixture {
  const out = execSync("pnpm exec tsx --conditions=react-server tests/support/checkout-fixture.ts", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return JSON.parse(out.trim().split("\n").pop()!);
}

function sql(query: string) {
  const url = process.env.DATABASE_URL!;
  return execSync(`psql "${url}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

// the fixture's discount code only exists for this test; remove it even when the test fails
let createdCode: string | null = null;
test.afterEach(() => {
  if (createdCode && /^E2E[A-Z0-9]{6}$/.test(createdCode)) sql(`delete from "Discount" d using "DiscountRedeemCode" c where c."discountId" = d.id and c.code = '${createdCode}'`);
  createdCode = null;
});

test("buyer completes a Cash on Delivery checkout with a discount code", async ({ page, request }) => {
  const fx = fixture();
  createdCode = fx.code;
  const email = `buyer-${Date.now()}@example.com`;

  await page.goto(`${STOREFRONT}/products/${fx.productHandle}`);
  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(page.getByRole("button", { name: "Add to cart" }).first()).toBeEnabled();
  await page.goto(`${STOREFRONT}/checkout`);

  await page.getByRole("textbox", { name: "Email" }).fill(email);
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

  const methods = page.getByRole("radiogroup", { name: "Shipping method" });
  await expect(methods).toBeVisible();
  await expect(methods.getByRole("radio").first()).toBeChecked();

  // an unknown code is refused with a message; the real one applies
  await page.getByLabel("Discount code").fill("NOPE-NOT-A-CODE");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("Enter a valid discount code")).toBeVisible();
  await page.getByLabel("Discount code").fill(fx.code.toLowerCase());
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("button", { name: `Remove ${fx.code}` })).toBeVisible();
  await expect(page.getByText("Discounts").first()).toBeVisible();

  await page.getByText("Cash on Delivery (COD)").click();
  await page.getByRole("button", { name: "Complete order" }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Thank you, Ada!" })).toBeVisible();
  const orderName = (await page.getByText(/^Order #\d+/).textContent())!.replace("Order ", "").trim();

  // the stored order carries the discount, a pending manual payment and consistent totals
  const [row] = sql(`select id, "financialStatus", "totalLineItemsPrice", "totalDiscounts", "totalShippingPrice", "totalTax", "totalPrice", "subtotalPrice", "taxesIncluded" from "Order" where "storeId"='${fx.storeId}' and name='${orderName}'`).split("\n");
  const [orderId, financialStatus, lineItems, discounts, shipping, tax, total, subtotal, taxesIncluded] = row.split("|");
  expect(financialStatus).toBe("PENDING");
  expect(Number(lineItems)).toBe(fx.unitPrice);
  expect(Number(discounts)).toBe(Math.round(fx.unitPrice * 0.1));
  expect(Number(subtotal)).toBe(fx.unitPrice - Math.round(fx.unitPrice * 0.1));
  expect(Number(total)).toBe(Number(subtotal) + Number(shipping) + (taxesIncluded === "t" ? 0 : Number(tax)));
  expect(sql(`select code from "DiscountApplication" where "orderId"='${orderId}'`)).toBe(fx.code);
  expect(sql(`select kind || ':' || status || ':' || "formattedGateway" from "OrderTransaction" where "orderId"='${orderId}'`)).toBe("SALE:PENDING:Cash on Delivery (COD)");
  expect(sql(`select d."usageCount" from "Discount" d join "DiscountRedeemCode" c on c."discountId"=d.id where c.code='${fx.code}'`)).toBe("1");
  expect(sql(`select status from "Cart" c join "Order" o on o."cartId"=c.id where o.id='${orderId}'`)).toBe("COMPLETED");

  // the cart is empty afterwards and a second visit to checkout shows the empty state
  await page.goto(`${STOREFRONT}/checkout`);
  await expect(page.getByRole("heading", { name: "Your cart is empty" })).toBeVisible();

  // the confirmation email goes out right after the order (job kick) or on the next cron run
  const res = await request.get(`${APP_URL}/api/cron/jobs`, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  expect(res.ok()).toBeTruthy();
  await expect
    .poll(() =>
      readdirSync(MAIL_DIR)
        .map((f) => JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as { to: string[]; subject: string })
        .some((m) => m.to.includes(email) && m.subject.includes(orderName)),
    )
    .toBeTruthy();
});
