import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money";
import { APP_URL } from "./urls";

/**
 * Customers admin: create (with a duplicate-email failure), edit, addresses (with a validation
 * failure), tags on the profile and in bulk, the segment query editor (with an inline parse error),
 * saving and deleting a segment, the segments page, CSV export of the current filter, a paid order
 * showing up on the profile, and deleting (refused for a customer with orders, allowed without).
 *
 * Uses the seeded demo store and its owner account (local test fixture). Everything this test
 * creates carries its run id and is removed afterwards, also when it fails: the fixture order is
 * cancelled with restock through the orders service and deleted, then the customers and segments.
 */

const ROOT = process.cwd();
const HANDLE = "demo";
const OWNER = { email: "owner@example.com", password: "password123" };
const CUSTOMERS = `${APP_URL}/store/${HANDLE}/customers`;

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };

let run = "";
const emailFor = (suffix: string) => `customers-e2e-${run}${suffix}@example.com`;

function sql(query: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL ?? "", "-At", "-c", query], { encoding: "utf8" }).trim();
}

// The test deletes what it creates on its way out, but a run whose process was killed mid-way (a
// closed session, not a failed assertion) never gets there — and the phone number every run gives its
// customer is unique per store, so one leftover blocks every run after it. Sweep earlier runs first.
test.beforeAll(() => {
  sql(`with gone as (
         delete from "Customer" c using organization o
         where o.id = c."storeId" and o.slug = '${HANDLE}'
           and (c.email like 'customers-e2e-%@example.com' or c.phone in ('+15550102030', '+15550109999'))
         returning c.id)
       delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from gone)`);
});

/** Run a TypeScript snippet with the app's modules (react-server condition), passing JSON args in the environment. */
function runTs(code: string, args: object): string {
  return execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, E2E_ARGS: JSON.stringify(args) },
  });
}

function placeOrder(email: string): PlacedOrder {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: HANDLE, payment: "paid", email, lines: 1, quantity: 1 })], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1)!) as PlacedOrder;
}

/** Cancel (restocking) and delete this run's orders, then delete its customers and segments. */
const CLEANUP = `
import("dotenv").then(async (dotenv) => {
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const { run, handle } = JSON.parse(process.env.E2E_ARGS);
  const { db } = await import("./src/server/db");
  const { cancelOrder } = await import("./src/server/modules/orders/operations");
  const org = await db.organization.findUniqueOrThrow({ where: { slug: handle }, select: { id: true } });
  const storeId = org.id;
  const emails = { startsWith: "customers-e2e-" + run, mode: "insensitive" };
  const orders = await db.order.findMany({ where: { storeId, email: emails }, select: { id: true, cancelledAt: true, billingAddressId: true, shippingAddressId: true } });
  for (const o of orders) {
    // releases the committed stock; the rows are deleted even if cancelling fails
    if (!o.cancelledAt) await cancelOrder(storeId, o.id, { reason: "OTHER", refund: false, restock: true, notifyCustomer: false }, null).catch((e) => console.error("cancel failed:", e && e.message));
    await db.job.deleteMany({ where: { OR: [{ uniqueKey: { in: ["order-confirmation:" + o.id, "staff-new-order:" + o.id] } }, { payload: { path: ["orderId"], equals: o.id } }] } });
    await db.event.deleteMany({ where: { storeId, subjectType: "ORDER", subjectId: o.id } });
    await db.order.delete({ where: { id: o.id } });
    await db.mailingAddress.deleteMany({ where: { id: { in: [o.billingAddressId, o.shippingAddressId].filter(Boolean) } } });
  }
  const customers = await db.customer.findMany({ where: { storeId, email: emails }, select: { id: true } });
  const ids = customers.map((c) => c.id);
  await db.event.deleteMany({ where: { storeId, subjectType: "CUSTOMER", subjectId: { in: ids } } });
  await db.customer.updateMany({ where: { id: { in: ids } }, data: { defaultAddressId: null } });
  await db.customer.deleteMany({ where: { id: { in: ids } } });
  const segments = await db.customerSegment.deleteMany({ where: { storeId, name: { contains: run, mode: "insensitive" } } });
  process.stdout.write(JSON.stringify({ orders: orders.length, customers: ids.length, segments: segments.count }) + "\\n");
  await db.$disconnect();
});
`;

test.beforeEach(() => {
  run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
});

test.afterEach(() => {
  // never match more than this run's rows: an empty id would match every e2e customer
  if (!/^[0-9a-z]{10,}$/.test(run)) throw new Error(`Refusing to clean up with run id "${run}"`);
  runTs(CLEANUP, { run, handle: HANDLE });
});

// ── page helpers ──

/** Log in; retries when the click lands before the login form has hydrated (busy dev server). */
async function login(page: Page) {
  for (let attempt = 1; ; attempt++) {
    await page.goto(`${APP_URL}/login`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Log in" }).click();
    try {
      await expect(page).toHaveURL(/\/stores$/, { timeout: 20_000 });
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

const visible = (page: Page, text: string | RegExp, exact = false) => page.getByText(text, { exact }).filter({ visible: true }).first();
const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true }).filter({ visible: true });
const customerRow = (page: Page, name: string) => page.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
const queryEditor = (page: Page) => page.getByRole("textbox", { name: "Segment query" }).filter({ visible: true });
const customerIdFrom = (url: string) => new URL(url).pathname.split("/").at(-1)!;

async function createCustomer(page: Page, c: { first: string; last: string; email: string; phone?: string; marketing?: boolean; note?: string }) {
  await page.goto(`${CUSTOMERS}/new`);
  await expect(heading(page, "New customer")).toBeVisible();
  await page.locator("#customer-firstName").fill(c.first);
  await page.locator("#customer-lastName").fill(c.last);
  await page.locator("#customer-email").fill(c.email);
  if (c.phone) await page.locator("#customer-phone").fill(c.phone);
  if (c.marketing) await page.getByRole("checkbox", { name: /Customer agreed to receive marketing emails/ }).check();
  if (c.note) await page.locator("#customer-note").fill(c.note);
  await page.getByRole("button", { name: "Save customer" }).click();
}

test("customers admin: create, edit, addresses, tags, segments, export, orders and delete", async ({ page, request }) => {
  test.setTimeout(300_000);
  const main = { first: "Casey", last: `E2E ${run}`, email: emailFor(""), phone: "+1 (555) 010-2030" };
  const mainName = `${main.first} ${main.last}`;
  const other = { first: "Robin", last: `E2E ${run}`, email: emailFor("-b") };
  const otherName = `${other.first} ${other.last}`;
  const tag = `e2e-${run}`;

  await login(page);
  await page.goto(CUSTOMERS);
  await expect(heading(page, "Customers")).toBeVisible();
  await expect(page.getByRole("link", { name: "Add customer" })).toHaveAttribute("href", `/store/${HANDLE}/customers/new`);

  // ── create ──
  await createCustomer(page, { ...main, marketing: true, note: "Prefers email" });
  await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}$/);
  const mainId = customerIdFrom(page.url());
  await expect(heading(page, mainName)).toBeVisible();
  await expect(toast(page, "Customer created")).toBeVisible();
  const contact = page.getByTestId("customer-contact");
  await expect(contact).toContainText(main.email);
  await expect(contact).toContainText("+15550102030");
  await expect(page.getByTestId("customer-marketing")).toContainText("Subscribed");
  await expect(page.getByTestId("customer-marketing")).toContainText("Single opt-in");
  await expect(page.getByTestId("customer-note")).toHaveText("Prefers email");
  await expect(page.getByTestId("customer-orders-count")).toHaveText("0");
  await expect(page.getByTestId("customer-amount-spent")).toHaveText(formatMoney(0, "USD"));
  const timeline = page.getByRole("list", { name: "Timeline events" });
  await expect(timeline).toContainText("Customer was created");
  await expect(timeline).toContainText("Email marketing status set to Subscribed (single opt-in)");

  // ── failure: the email is taken (case-insensitive), the form keeps the input and says why ──
  await createCustomer(page, { ...other, email: main.email.toUpperCase() });
  const emailField = page.locator("#customer-email");
  await expect(visible(page, "A customer with this email already exists", true)).toBeVisible();
  await expect(emailField).toHaveAttribute("aria-invalid", "true");
  await expect(page).toHaveURL(/\/customers\/new$/);
  await emailField.fill(other.email);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(heading(page, otherName)).toBeVisible();
  const otherId = customerIdFrom(page.url());
  expect(otherId).not.toBe(mainId);

  // ── edit contact details ──
  await page.goto(`${CUSTOMERS}/${mainId}`);
  await expect(heading(page, mainName)).toBeVisible();
  await page.getByRole("button", { name: "Edit contact information" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit customer" });
  await expect(editDialog.locator("#contact-firstName")).toHaveValue(main.first);
  // failure: another customer's email
  await editDialog.locator("#contact-email").fill(other.email);
  await editDialog.getByRole("button", { name: "Save" }).click();
  await expect(editDialog.getByText("A customer with this email already exists")).toBeVisible();
  await editDialog.locator("#contact-email").fill(main.email);
  await editDialog.locator("#contact-firstName").fill("Cassidy");
  await editDialog.locator("#contact-phone").fill("+1 555 010 9999");
  await editDialog.getByRole("button", { name: "Save" }).click();
  await expect(editDialog).toBeHidden();
  const editedName = `Cassidy ${main.last}`;
  await expect(heading(page, editedName)).toBeVisible();
  await expect(contact).toContainText("+15550109999");
  await expect(timeline).toContainText("Edited the first name and phone number");

  // ── addresses: validation failure, then add ──
  await page.getByRole("button", { name: "Add address" }).click();
  const addressDialog = page.getByRole("dialog", { name: "Add address" });
  await addressDialog.locator("#customer-address-countryCode").selectOption("US");
  await addressDialog.locator("#customer-address-lastName").fill(main.last);
  await addressDialog.locator("#customer-address-address1").fill("42 Galaxy Way");
  await addressDialog.getByRole("button", { name: "Save" }).click();
  await expect(addressDialog.getByText("Enter a city")).toBeVisible();
  await expect(addressDialog.getByText("Choose a state")).toBeVisible();
  await addressDialog.locator("#customer-address-city").fill("Springfield");
  await addressDialog.locator("#customer-address-provinceCode").selectOption("IL");
  await addressDialog.locator("#customer-address-zip").fill("62701");
  await addressDialog.getByRole("button", { name: "Save" }).click();
  await expect(addressDialog).toBeHidden();
  await expect(toast(page, "Address added")).toBeVisible();
  const defaultAddress = page.getByRole("group", { name: "Default address" }).or(page.locator('address[aria-label="Default address"]'));
  await expect(defaultAddress).toContainText("42 Galaxy Way");
  await expect(defaultAddress).toContainText("Springfield IL 62701");
  await expect(defaultAddress).toContainText("United States");
  await expect(timeline).toContainText("Added an address in Springfield IL, United States as the default address");
  await expect(page.getByText(`Springfield IL, United States • Customer since today`)).toBeVisible();

  // a second address: not the default until chosen; deleting the default promotes the other one
  await page.getByRole("button", { name: "Add address" }).click();
  const secondDialog = page.getByRole("dialog", { name: "Add address" });
  await secondDialog.locator("#customer-address-countryCode").selectOption("CA");
  await secondDialog.locator("#customer-address-lastName").fill(main.last);
  await secondDialog.locator("#customer-address-address1").fill("10 Front St W");
  await secondDialog.locator("#customer-address-city").fill("Toronto");
  await secondDialog.locator("#customer-address-provinceCode").selectOption("ON");
  await expect(secondDialog.getByRole("checkbox", { name: "Set as default address" })).not.toBeChecked();
  await secondDialog.getByRole("button", { name: "Save" }).click();
  await expect(secondDialog).toBeHidden();
  const addresses = page.getByTestId("customer-address");
  await expect(addresses).toHaveCount(2);
  await expect(defaultAddress).toContainText("42 Galaxy Way");
  await page.getByRole("button", { name: "More actions for the address in Toronto ON, Canada" }).click();
  await page.getByRole("menuitem", { name: "Set as default" }).click();
  await expect(toast(page, "Default address changed")).toBeVisible();
  await expect(defaultAddress).toContainText("10 Front St W");
  await expect(timeline).toContainText("Changed the default address to Toronto ON, Canada");
  await page.getByRole("button", { name: "More actions for the address in Toronto ON, Canada" }).click();
  await page.getByRole("menuitem", { name: "Delete address" }).click();
  const deleteAddress = page.getByRole("alertdialog", { name: "Delete this address?" });
  await expect(deleteAddress).toContainText("Another address becomes the default.");
  await deleteAddress.getByRole("button", { name: "Delete address" }).click();
  await expect(toast(page, "Address deleted")).toBeVisible();
  await expect(addresses).toHaveCount(1);
  await expect(defaultAddress).toContainText("42 Galaxy Way");

  // ── email marketing consent: unsubscribe, then confirmed opt-in ──
  const marketing = page.getByTestId("customer-marketing");
  const editConsent = async (state: string, level: string) => {
    await page.getByRole("button", { name: "Edit marketing settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit marketing settings" });
    await dialog.getByLabel("Email subscription status").selectOption(state);
    await dialog.getByLabel("Opt-in level").selectOption(level);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
  };
  await editConsent("UNSUBSCRIBED", "SINGLE_OPT_IN");
  await expect(marketing).toContainText("Unsubscribed");
  await expect(timeline).toContainText("Email marketing status changed from Subscribed (single opt-in) to Unsubscribed");
  await editConsent("SUBSCRIBED", "CONFIRMED_OPT_IN");
  await expect(marketing).toContainText("Confirmed opt-in");
  await expect(timeline).toContainText("Email marketing status changed from Unsubscribed to Subscribed (confirmed opt-in)");
  await expect(marketing).toContainText(/Consent updated \w+ \d{1,2}, \d{4} at/);

  // ── tax exemption and notes ──
  await page.getByRole("switch", { name: "Tax exempt" }).click();
  await expect(toast(page, "Customer is now tax exempt")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Tax exempt" })).toBeChecked();
  await expect(timeline).toContainText("Marked as tax exempt");
  await page.getByRole("button", { name: "Edit notes" }).click();
  const noteDialog = page.getByRole("dialog", { name: "Edit note" });
  await noteDialog.getByLabel("Note").fill("Prefers email. Wholesale account.");
  await noteDialog.getByRole("button", { name: "Save" }).click();
  await expect(noteDialog).toBeHidden();
  await expect(page.getByTestId("customer-note")).toHaveText("Prefers email. Wholesale account.");
  await expect(timeline).toContainText("Edited the note");

  // ── tags on the profile ──
  const tagsInput = page.getByRole("combobox", { name: "Customer tags" }).or(page.getByRole("textbox", { name: "Customer tags" }));
  await tagsInput.fill(tag);
  await tagsInput.press("Enter");
  await expect(toast(page, "Tags saved")).toBeVisible();
  await expect(timeline).toContainText(`Added tag “${tag}”`);

  // ── comment on the timeline ──
  await page.getByRole("textbox", { name: "Comment" }).fill(`Called about order ${run}`);
  await page.getByRole("button", { name: "Post" }).click();
  await expect(timeline).toContainText(`Called about order ${run}`);

  // ── index: search, bulk add and remove tags ──
  await page.goto(CUSTOMERS);
  const search = page.getByRole("textbox", { name: "Search customers" });
  await search.fill(`E2E ${run}`);
  await search.press("Enter");
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(customerRow(page, editedName)).toBeVisible();
  await expect(customerRow(page, otherName)).toBeVisible();
  await expect(customerRow(page, editedName)).toContainText("Subscribed");
  await expect(customerRow(page, editedName)).toContainText("Springfield IL, United States");
  await expect(customerRow(page, editedName)).toContainText("0 orders");
  await expect(customerRow(page, otherName)).toContainText("Not subscribed");

  await page.getByRole("checkbox", { name: `Select ${otherName}` }).click();
  await expect(visible(page, "1 selected", true)).toBeVisible();
  await page.getByRole("button", { name: "Add tags", exact: true }).click();
  const bulkDialog = page.getByRole("dialog", { name: "Add tags to 1 customer" });
  const bulkInput = bulkDialog.getByRole("combobox", { name: "Tags to change" }).or(bulkDialog.getByRole("textbox", { name: "Tags to change" }));
  await bulkInput.fill(tag.toUpperCase());
  await bulkInput.press("Enter");
  await bulkDialog.getByRole("button", { name: "Add tags" }).click();
  await expect(toast(page, "Added tag to 1 customer")).toBeVisible();

  // ── segment query: an inline parse error, then a query matching both tagged customers ──
  await search.fill("");
  await search.press("Enter");
  await expect(page).not.toHaveURL(/[?&]q=/);
  const editor = queryEditor(page);
  await editor.fill(`customer_tags CONTAINS '${tag}`);
  const queryError = page.getByRole("alert").filter({ hasText: "This text value is missing its closing quote" });
  await expect(queryError).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await editor.fill(`customer_tags CONTAINS '${tag}' AND number_of_orders = 0`);
  await expect(queryError).toBeHidden();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/[?&]query=/);
  // tags match case-insensitively: the bulk-added upper-case spelling counts too
  await expect(page.getByTestId("customers-count")).toHaveText("2 customers");
  await expect(customerRow(page, editedName)).toBeVisible();
  await expect(customerRow(page, otherName)).toBeVisible();

  // bulk remove the tag from the second customer (any capitalization)
  await page.getByRole("checkbox", { name: `Select ${otherName}` }).click();
  await page.getByRole("button", { name: "Remove tags", exact: true }).click();
  const removeDialog = page.getByRole("dialog", { name: "Remove tags from 1 customer" });
  const removeInput = removeDialog.getByRole("combobox", { name: "Tags to change" }).or(removeDialog.getByRole("textbox", { name: "Tags to change" }));
  await removeInput.fill(tag);
  await removeInput.press("Enter");
  await removeDialog.getByRole("button", { name: "Remove tags" }).click();
  await expect(toast(page, "Removed tag from 1 customer")).toBeVisible();
  await expect(page.getByTestId("customers-count")).toHaveText("1 customer");
  await expect(customerRow(page, otherName)).toHaveCount(0);

  // a server-side error for a query in the URL (too many decimals for USD) is shown inline too
  await page.goto(`${CUSTOMERS}?query=${encodeURIComponent("amount_spent >= 1.005")}`);
  await expect(page.getByRole("alert").filter({ hasText: "amount_spent can have at most 2 decimals in USD" })).toBeVisible();
  await expect(page.getByTestId("customers-count")).toHaveText("Fix the segment query to see customers");

  // ── save as segment ──
  const segmentName = `E2E segment ${run}`;
  const segmentQuery = `customer_tags CONTAINS '${tag}'`;
  await page.goto(`${CUSTOMERS}?query=${encodeURIComponent(segmentQuery)}`);
  await expect(page.getByTestId("customers-count")).toHaveText("1 customer");
  await page.getByRole("button", { name: "Save as segment" }).click();
  const saveDialog = page.getByRole("dialog", { name: "Save as segment" });
  await saveDialog.getByLabel("Segment name").fill(segmentName);
  await saveDialog.getByRole("button", { name: "Save segment" }).click();
  await expect(toast(page, `Segment “${segmentName}” saved`)).toBeVisible();
  await expect(page).toHaveURL(/[?&]segment=/);
  await expect(page).not.toHaveURL(/[?&]query=/);
  await expect(page.getByRole("tab", { name: segmentName })).toHaveAttribute("aria-selected", "true");
  await expect(queryEditor(page)).toHaveValue(segmentQuery);
  await expect(customerRow(page, editedName)).toBeVisible();

  // edit the saved segment's query: unsaved until "Update segment"
  const updatedQuery = `${segmentQuery} AND tax_exempt = true`;
  await queryEditor(page).fill(updatedQuery);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/[?&]query=/);
  await expect(visible(page, `Unsaved changes to “${segmentName}”`, true)).toBeVisible();
  await page.getByRole("button", { name: "Update segment" }).click();
  await expect(toast(page, `Segment “${segmentName}” updated`)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]query=/);
  await expect(page.getByRole("tab", { name: segmentName })).toHaveAttribute("aria-selected", "true");
  await expect(queryEditor(page)).toHaveValue(updatedQuery);
  await expect(page.getByRole("button", { name: "Update segment" })).toHaveCount(0);
  await expect(customerRow(page, editedName)).toBeVisible();

  // failure: the same name again (case-insensitive) is refused in the dialog
  await page.goto(`${CUSTOMERS}?query=${encodeURIComponent(`${segmentQuery} AND tax_exempt = false`)}`);
  await page.getByRole("button", { name: "Save as segment" }).click();
  const dupDialog = page.getByRole("dialog", { name: "Save as segment" });
  await dupDialog.getByLabel("Segment name").fill(segmentName.toUpperCase());
  await dupDialog.getByRole("button", { name: "Save segment" }).click();
  await expect(dupDialog.getByText("A segment with this name already exists")).toBeVisible();
  await dupDialog.getByRole("button", { name: "Cancel" }).click();

  // the segments page lists it with its count
  await page.goto(`${CUSTOMERS}/segments`);
  await expect(heading(page, "Segments")).toBeVisible();
  const segmentRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: segmentName, exact: true }) });
  await expect(segmentRow).toContainText(updatedQuery);
  await expect(segmentRow.getByRole("cell").nth(2)).toHaveText("1");
  await segmentRow.getByRole("link", { name: segmentName }).click();
  await expect(page.getByRole("tab", { name: segmentName })).toHaveAttribute("aria-selected", "true");
  await expect(customerRow(page, editedName)).toBeVisible();

  // ── export CSV of the current filter ──
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^customers_export_\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await download.path())!, "utf8").replace(/^\uFEFF/, "");
  const lines = csv.trim().split("\r\n");
  expect(lines[0]).toBe(
    "Customer ID,First Name,Last Name,Email,Accepts Email Marketing,Email Marketing Status,Default Address Company,Default Address Address1,Default Address Address2,Default Address City,Default Address Province Code,Default Address Country Code,Default Address Zip,Default Address Phone,Phone,Total Spent,Total Orders,Note,Tax Exempt,Tags,Created At",
  );
  const row = lines.find((l) => l.includes(main.email));
  expect(row, "the exported file has the customer's row").toBeTruthy();
  expect(row).toContain(`${mainId},Cassidy,${main.last},${main.email},yes,SUBSCRIBED,,42 Galaxy Way,,Springfield,IL,US,62701,,+15550109999,0.00,0,Prefers email. Wholesale account.,yes,${tag},`);
  expect(csv).not.toContain(other.email);

  // export needs a session (the request fixture has no cookies)
  const anonymous = await request.get(`${CUSTOMERS}/export`, { maxRedirects: 0 });
  expect(anonymous.status()).toBe(401);

  // ── a paid order for the customer's email shows up on the profile ──
  const order = placeOrder(main.email);
  await page.goto(`${CUSTOMERS}/${mainId}`);
  await expect(heading(page, editedName)).toBeVisible();
  await expect(page.getByTestId("customer-amount-spent")).toHaveText(formatMoney(order.totalPrice, "USD"));
  await expect(page.getByTestId("customer-orders-count")).toHaveText("1");
  const lastOrder = page.getByTestId("customer-last-order");
  await expect(lastOrder.getByRole("link", { name: order.name })).toHaveAttribute("href", `/store/${HANDLE}/orders/${order.orderId}`);
  await expect(lastOrder).toContainText("Paid");
  await expect(lastOrder).toContainText(formatMoney(order.totalPrice, "USD"));
  await expect(page.getByRole("table", { name: "Customer orders" }).getByRole("link", { name: order.name })).toBeVisible();
  await expect(timeline.getByRole("link", { name: `Placed order ${order.name}` })).toHaveAttribute("href", `/store/${HANDLE}/orders/${order.orderId}`);

  // the index and a spend filter agree
  await page.goto(`${CUSTOMERS}?q=${encodeURIComponent(main.email)}&query=${encodeURIComponent(`amount_spent >= ${(order.totalPrice / 100).toFixed(2)} AND number_of_orders = 1`)}`);
  await expect(customerRow(page, editedName)).toContainText("1 order");
  await expect(customerRow(page, editedName)).toContainText(formatMoney(order.totalPrice, "USD"));

  // ── failure: a customer with orders can't be deleted ──
  await page.goto(`${CUSTOMERS}/${mainId}`);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete customer" }).click();
  const refuseDialog = page.getByRole("alertdialog", { name: `Delete ${editedName}?` });
  await expect(refuseDialog).toContainText("This customer has 1 order");
  await refuseDialog.getByRole("button", { name: "Delete customer" }).click();
  await expect(toast(page, `${editedName} has 1 order and can't be deleted`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/customers/${mainId}$`));
  await expect(heading(page, editedName)).toBeVisible();

  // ── delete a customer without orders ──
  await page.goto(`${CUSTOMERS}/${otherId}`);
  await expect(heading(page, otherName)).toBeVisible();
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete customer" }).click();
  const deleteDialog = page.getByRole("alertdialog", { name: `Delete ${otherName}?` });
  await deleteDialog.getByRole("button", { name: "Delete customer" }).click();
  await expect(toast(page, `${otherName} was deleted`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/store/${HANDLE}/customers$`));
  await page.goto(`${CUSTOMERS}?q=${encodeURIComponent(other.email)}`);
  await expect(visible(page, "No customers found", true)).toBeVisible();
  await page.goto(`${CUSTOMERS}/${otherId}`);
  await expect(visible(page, "This page could not be found.", true)).toBeVisible();

  // ── delete the segment from the index ──
  await page.goto(CUSTOMERS);
  await page.getByRole("tab", { name: segmentName }).click();
  await expect(page).toHaveURL(/[?&]segment=/);
  await page.getByRole("button", { name: "Delete segment" }).click();
  await page.getByRole("alertdialog", { name: `Delete ${segmentName}?` }).getByRole("button", { name: "Delete segment" }).click();
  await expect(toast(page, `Segment “${segmentName}” deleted`)).toBeVisible();
  await expect(page.getByRole("tab", { name: segmentName })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "All customers" })).toHaveAttribute("aria-selected", "true");
});
