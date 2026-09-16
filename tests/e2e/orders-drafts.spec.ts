import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Orders › Drafts ("Create order"): staff build a draft from a catalog product, a custom item, a
 * 10% order discount and a custom shipping rate; the live totals follow the pricing engine, the
 * draft survives a reload, and "Mark as paid" turns it into a paid order while the draft list
 * shows it completed. A second draft is invoiced by email and completed by the buyer from the
 * storefront invoice page. Error paths: completing with a tracked "deny" product out of stock is
 * refused and the draft stays open (then completes with payment pending once fixed), an unknown
 * invoice shows the not-found page, and a used invoice says it has been paid. An existing store
 * customer (made by scripts/create-test-order.ts) can be picked, and an open draft deleted.
 * Uses the seeded demo store, its sample catalog (Wool Beanie keeps selling when out of stock,
 * Beeswax Candle does not) and the seed owner account (local test fixture).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const DRAFTS = "/store/demo/orders/drafts";
const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data", "mail");

type MailFile = { to: string[]; subject: string; html: string };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

/** "$1,234.56" → 123456 */
const minor = (text: string | null) => Math.round(Number((text ?? "").replace(/[^0-9.-]/g, "")) * 100);
const usd = (amount: number) => `$${(amount / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

/** Place an order through the real order writer (scripts/create-test-order.ts); its buyer becomes a store customer. */
function placeFixtureOrder(email: string) {
  const args = JSON.stringify({ handle: "demo", payment: "manual", lines: 1, quantity: 1, email, shipping: false });
  const out = execSync(`pnpm exec tsx --conditions=react-server scripts/create-test-order.ts '${args}'`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as { orderId: string; name: string };
}

const visible = (l: Locator) => l.filter({ visible: true });
const summary = (page: Page) => visible(page.getByRole("table", { name: "Payment summary" }));
const summaryRow = (page: Page, label: RegExp) => summary(page).getByRole("row", { name: label });
const itemsTable = (page: Page) => visible(page.getByRole("table", { name: "Order items" }));
const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });

async function addCatalogProduct(page: Page, title: string, quantity: number) {
  await visible(page.getByRole("button", { name: "Browse", exact: true })).click();
  const picker = page.getByRole("dialog", { name: "Select products" });
  await picker.getByLabel("Search products").fill(title);
  await picker.getByRole("checkbox", { name: title, exact: true }).click();
  await picker.getByLabel(`Quantity to add for ${title}`).fill(String(quantity));
  await picker.getByRole("button", { name: "Add", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(itemsTable(page).getByLabel(`Quantity for ${title}`)).toHaveValue(String(quantity));
}

async function addCustomItem(page: Page, item: { title: string; price: string; quantity: number; taxable?: boolean }) {
  await visible(page.getByRole("button", { name: "Add custom item" })).click();
  const dialog = page.getByRole("dialog", { name: "Add custom item" });
  await dialog.getByLabel("Item name").fill(item.title);
  await dialog.getByLabel("Price").fill(item.price);
  await dialog.getByLabel("Quantity").fill(String(item.quantity));
  if (item.taxable === false) await dialog.getByRole("checkbox", { name: "Item is taxable" }).click();
  await dialog.getByRole("button", { name: "Add item" }).click();
  await expect(dialog).toBeHidden();
}

async function setNewCustomerEmail(page: Page, email: string) {
  await visible(page.getByLabel("Search or create a customer")).fill(email);
  await page.getByRole("button", { name: `Create a new customer ${email}` }).click();
  await expect(visible(page.getByText("New customer, created when the order is completed"))).toBeVisible();
}

/** Line total of an item as the editor shows it (last money cell of its row). */
async function lineTotal(page: Page, title: string) {
  const row = itemsTable(page).getByRole("row").filter({ hasText: title });
  return minor(await row.getByRole("cell").nth(2).textContent());
}

/** The editor's estimated tax, and whether it is already included in prices. */
async function estimatedTax(page: Page) {
  const row = summaryRow(page, /^Estimated tax/);
  return { amount: minor(await row.getByRole("cell").last().textContent()), included: (await row.textContent())!.includes("(included)") };
}

async function collect(page: Page, choice: "Mark as paid" | "Payment pending") {
  await visible(page.getByRole("button", { name: "Collect payment" })).click();
  await page.getByRole("menuitem", { name: choice }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(choice === "Mark as paid" ? "Mark as paid?" : "payment pending");
  await confirm.getByRole("button", { name: "Create order" }).click();
}

function invoiceEmails(subject: string): MailFile[] {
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
        return null;
      }
    })
    .filter((m): m is MailFile => m !== null && m.subject === subject);
}

test("draft order with a product, a custom item, a discount and custom shipping is saved and marked as paid", async ({ page }) => {
  const run = Date.now();
  const customTitle = `Gift wrapping ${run}`;
  const email = `draft-${run}@example.com`;
  await login(page);
  await page.goto(`${DRAFTS}/new`);
  await expect(page.getByRole("heading", { name: "Create order" })).toBeVisible();

  await addCatalogProduct(page, "Wool Beanie", 2);
  await addCustomItem(page, { title: customTitle, price: "4.50", quantity: 1 });

  await visible(page.getByRole("button", { name: "Add discount" })).click();
  const discountDialog = page.getByRole("dialog", { name: "Add discount" });
  await discountDialog.getByLabel("Discount type").selectOption("PERCENTAGE");
  await discountDialog.getByLabel("Value").fill("10");
  await discountDialog.getByLabel("Reason for discount").fill("Loyal customer");
  await discountDialog.getByRole("button", { name: "Apply" }).click();

  await visible(page.getByRole("button", { name: "Add shipping" })).click();
  const shippingDialog = page.getByRole("dialog", { name: "Add shipping" });
  await shippingDialog.getByRole("radio", { name: "Custom" }).check();
  await shippingDialog.getByLabel("Rate name").fill("Courier");
  await shippingDialog.getByLabel("Price").fill("7.00");
  await shippingDialog.getByRole("button", { name: "Done" }).click();

  await setNewCustomerEmail(page, email);
  await visible(page.getByRole("button", { name: "Add shipping address" })).click();
  const addressDialog = page.getByRole("dialog", { name: "Add shipping address" });
  await addressDialog.getByLabel("Country/region").selectOption("US");
  await addressDialog.getByLabel("First name").fill("Ada");
  await addressDialog.getByLabel("Last name").fill("Lovelace");
  await addressDialog.getByLabel("Address", { exact: true }).fill("12 Market St");
  await addressDialog.getByLabel("City").fill("Springfield");
  await addressDialog.getByLabel("State/province code").fill("IL");
  await addressDialog.getByLabel("ZIP/postal code").fill("62701");
  await addressDialog.getByRole("button", { name: "Done" }).click();
  await visible(page.getByLabel("Notes")).fill("Phone order, call before delivery");
  const tags = visible(page.getByLabel("Tags"));
  await tags.fill("phone-order");
  await tags.press("Enter");

  // totals follow the pricing engine: 10% of the items, shipping as entered, tax as estimated
  const beanie = await lineTotal(page, "Wool Beanie");
  expect(beanie).toBeGreaterThan(0);
  const items = beanie + 450;
  const discount = Math.round(items * 0.1);
  const expectTotals = async () => {
    await expect(summaryRow(page, /^Subtotal/)).toContainText("3 items");
    await expect(summaryRow(page, /^Subtotal/)).toContainText(usd(items));
    await expect(summaryRow(page, /^Discount/)).toContainText("Loyal customer (10%)");
    await expect(summaryRow(page, /^Discount/)).toContainText(`-${usd(discount)}`);
    await expect(summaryRow(page, /^Shipping/)).toContainText("Courier");
    await expect(summaryRow(page, /^Shipping/)).toContainText("$7.00");
    const tax = await estimatedTax(page);
    const total = items - discount + 700 + (tax.included ? 0 : tax.amount);
    await expect(summaryRow(page, /^Total/)).toContainText(usd(total));
    return total;
  };
  const total = await expectTotals();

  // save: the draft gets its #D number and everything survives a reload
  await saveBar(page).getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/store\/demo\/orders\/drafts\/[0-9a-f-]{36}$/);
  const heading = page.getByRole("heading", { name: /^#D\d+$/ });
  await expect(heading).toBeVisible();
  const draftName = (await heading.textContent())!.trim();
  await page.reload();
  await expect(page.getByRole("heading", { name: draftName })).toBeVisible();
  await expect(itemsTable(page).getByLabel("Quantity for Wool Beanie")).toHaveValue("2");
  await expect(itemsTable(page).getByLabel(`Quantity for ${customTitle}`)).toHaveValue("1");
  expect(await expectTotals()).toBe(total);
  await expect(visible(page.getByText(email, { exact: true }))).toBeVisible();
  await expect(visible(page.getByLabel("Shipping address"))).toContainText("12 Market St");
  await expect(visible(page.getByLabel("Notes"))).toHaveValue("Phone order, call before delivery");
  await expect(visible(page.getByText("phone-order", { exact: true }))).toBeVisible();

  // mark as paid: the draft becomes a paid order and the admin opens it
  await collect(page, "Mark as paid");
  await expect(page).toHaveURL(/\/store\/demo\/orders\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const orderId = page.url().split("/").pop()!;
  await expect(visible(page.getByText("Paid", { exact: true })).first()).toBeVisible();

  // the order is persisted with the draft's totals, discount, shipping and paid status
  const [status, source, orderTotal, discounts, shipping, orderEmail] = sql(
    `select "financialStatus", "sourceName", "totalPrice", "totalDiscounts", "totalShippingPrice", email from "Order" where id = '${orderId}'`,
  ).split("|");
  expect([status, source, Number(orderTotal), Number(discounts), Number(shipping), orderEmail]).toEqual(["PAID", "draft_order", total, discount, 700, email]);
  expect(sql(`select type || ':' || "discountClass" || ':' || "totalAllocated" from "DiscountApplication" where "orderId" = '${orderId}'`)).toBe(`MANUAL:ORDER:${discount}`);
  expect(sql(`select title || ':' || code || ':' || custom from "ShippingLine" where "orderId" = '${orderId}'`)).toBe("Courier:custom:true");

  // the draft list shows it completed
  await page.goto(DRAFTS);
  const row = visible(page.getByRole("row").filter({ has: page.getByRole("link", { name: draftName, exact: true }) }));
  await expect(row).toContainText("Completed");
  await expect(row).toContainText(usd(total));
});

test("an invoiced draft is completed by the buyer from the storefront invoice page", async ({ page }) => {
  const run = Date.now();
  const itemTitle = `Consultation ${run}`;
  const email = `invoice-${run}@example.com`;
  const subject = `Your invoice ${run}`;
  await login(page);
  await page.goto(`${DRAFTS}/new`);
  await addCustomItem(page, { title: itemTitle, price: "12.00", quantity: 2, taxable: false });
  await setNewCustomerEmail(page, email);
  await expect(summaryRow(page, /^Total/)).toContainText("$24.00");

  // sending the invoice saves the draft first, then emails the invoice link
  await visible(page.getByRole("button", { name: "Send invoice" })).click();
  const invoiceDialog = page.getByRole("dialog", { name: "Send invoice" });
  await expect(invoiceDialog.getByLabel("To", { exact: true })).toHaveValue(email);
  await invoiceDialog.getByLabel("Subject").fill(subject);
  await invoiceDialog.getByLabel("Custom message (optional)").fill("Thanks for your call!");
  await invoiceDialog.getByRole("button", { name: "Send invoice" }).click();
  await expect(page).toHaveURL(/\/store\/demo\/orders\/drafts\/[0-9a-f-]{36}$/);
  await expect(visible(page.getByText("Invoice sent", { exact: true })).first()).toBeVisible();
  const draftName = (await page.getByRole("heading", { name: /^#D\d+$/ }).textContent())!.trim();
  const invoiceHref = await visible(page.getByRole("link", { name: "View invoice" })).getAttribute("href");
  const token = invoiceHref!.split("/invoices/")[1];
  expect(token).toMatch(/^[0-9a-f-]{36}$/);

  await expect.poll(() => invoiceEmails(subject).length, { timeout: 30_000 }).toBe(1);
  const mail = invoiceEmails(subject)[0];
  expect(mail.to).toEqual([email]);
  expect(mail.html).toContain(`/invoices/${token}`);
  expect(mail.html).toContain("Thanks for your call!");

  // the buyer reviews and completes the invoice on the storefront
  await page.goto(`${STOREFRONT}/invoices/${token}`);
  await expect(page.getByRole("heading", { name: /^Your order from / })).toBeVisible();
  const invoiceSummary = page.getByRole("complementary", { name: "Invoice summary" });
  await expect(invoiceSummary).toContainText(itemTitle);
  await expect(invoiceSummary).toContainText("$24.00");
  await page.getByRole("button", { name: /^Complete order/ }).click();
  await expect(page).toHaveURL(new RegExp(`^${STOREFRONT.replace(/[.]/g, "\\.")}/orders/[0-9a-f-]{36}$`), { timeout: 30_000 });
  const orderName = sql(`select o.name from "Order" o join "DraftOrder" d on d.id = o."draftOrderId" where d."invoiceToken" = '${token}'`);
  expect(orderName).toMatch(/^#?\S+$/);
  await expect(page.getByText(`Order ${orderName}`, { exact: true })).toBeVisible();
  expect(sql(`select "financialStatus" || ':' || "sourceName" || ':' || "totalPrice" from "Order" where name = '${orderName}' and "draftOrderId" is not null`)).toBe("PENDING:draft_order:2400");

  // the invoice can't be used twice, and the admin shows the draft completed
  await page.goto(`${STOREFRONT}/invoices/${token}`);
  await expect(page.getByRole("heading", { name: "Your order has been placed" })).toBeVisible();
  await page.goto(DRAFTS);
  const row = visible(page.getByRole("row").filter({ has: page.getByRole("link", { name: draftName, exact: true }) }));
  await expect(row).toContainText("Completed");
  await expect(row).toContainText(orderName);
});

test("completing a draft with out-of-stock items is refused; once fixed it is created with payment pending", async ({ page }) => {
  const run = Date.now();
  await login(page);
  await page.goto(`${DRAFTS}/new`);
  await addCatalogProduct(page, "Beeswax Candle", 5000);
  await expect(itemsTable(page)).toContainText(/Only \d+ available/);

  await collect(page, "Mark as paid");
  await expect(page.getByText("Beeswax Candle is no longer available in the quantity you selected")).toBeVisible();
  // the draft was saved before completing, so staff can fix it and try again
  await expect(page).toHaveURL(/\/store\/demo\/orders\/drafts\/[0-9a-f-]{36}$/);
  const draftId = page.url().split("/").pop()!;
  await expect(visible(page.getByText("Open", { exact: true })).first()).toBeVisible();
  expect(sql(`select status || ':' || coalesce("completedAt"::text, 'none') from "DraftOrder" where id = '${draftId}'`)).toBe("OPEN:none");
  expect(sql(`select count(*) from "Order" where "draftOrderId" = '${draftId}'`)).toBe("0");

  // replace the unavailable item and create the order with the payment still to collect
  await visible(page.getByRole("button", { name: "Remove Beeswax Candle" })).click();
  await addCustomItem(page, { title: `Rush fee ${run}`, price: "3.00", quantity: 1, taxable: false });
  await collect(page, "Payment pending");
  await expect(page).toHaveURL(/\/store\/demo\/orders\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const orderId = page.url().split("/").pop()!;
  expect(sql(`select "financialStatus" || ':' || "totalPrice" || ':' || "draftOrderId" from "Order" where id = '${orderId}'`)).toBe(`PENDING:300:${draftId}`);
  expect(sql(`select status || ':' || "formattedGateway" from "OrderTransaction" where "orderId" = '${orderId}'`)).toBe("PENDING:Payment pending");
  expect(sql(`select status from "DraftOrder" where id = '${draftId}'`)).toBe("COMPLETED");
});

test("an existing customer can be picked, the draft deleted, and unknown invoices show the not-found page", async ({ page }) => {
  const run = Date.now();
  const email = `picked-${run}@example.com`;
  placeFixtureOrder(email); // creates the store customer "Test Buyer" with one order
  await login(page);
  await page.goto(`${DRAFTS}/new`);
  await addCustomItem(page, { title: `Throwaway ${run}`, price: "1.00", quantity: 1 });
  await visible(page.getByLabel("Search or create a customer")).fill(`picked-${run}`);
  await page.getByRole("button", { name: `Test Buyer ${email}` }).click();
  const customer = visible(page.locator("section").filter({ has: page.getByRole("heading", { name: "Customer", exact: true }) }));
  await expect(customer).toContainText(email);
  await expect(customer).toContainText("1 order");

  await saveBar(page).getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/store\/demo\/orders\/drafts\/[0-9a-f-]{36}$/);
  const draftId = page.url().split("/").pop()!;
  await page.reload();
  await expect(customer).toContainText("Test Buyer");
  await expect(customer).toContainText(email);
  expect(sql(`select c.email from "DraftOrder" d join "Customer" c on c.id = d."customerId" where d.id = '${draftId}'`)).toBe(email);

  await visible(page.getByRole("button", { name: "Delete draft order" })).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${DRAFTS}$`));
  expect(sql(`select count(*) from "DraftOrder" where id = '${draftId}'`)).toBe("0");

  // the page streams, so a missing invoice renders the storefront's not-found page (status already sent)
  await page.goto(`${STOREFRONT}/invoices/00000000-0000-7000-8000-000000000000`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
