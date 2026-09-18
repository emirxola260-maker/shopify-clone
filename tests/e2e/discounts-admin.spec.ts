import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { APP_URL } from "./urls";

/**
 * Discounts admin: list, type chooser, the shared create/edit form (validation, pickers,
 * summary), persistence after reload, failed saves, bulk activate/deactivate/delete and delete
 * from the editor. Uses the seeded demo store and its owner account (local test fixture).
 *
 * Other suites check out against the same demo store, so the automatic discounts created here
 * can't apply to their carts (a 500-item minimum, or a start date years ahead), and everything a
 * test creates carries its run id and is removed after the test, also when it fails.
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const DISCOUNTS = `${APP_URL}/store/demo/discounts`;
const DEMO_STORE_ID = `(select id from organization where slug = 'demo')`;

// ── test data setup / cleanup ──

async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

const customerEmail = (run: string) => `discount-eligible-${run.toLowerCase()}@example.com`;

/** A customer for the "Specific customers" picker (the seed has none). Returns the name the picker shows. */
async function createCustomer(run: string) {
  const [first, last] = ["E2E", `Eligible ${run}`];
  await sql(`insert into "Customer" (id, "storeId", email, "firstName", "lastName", "updatedAt") values (gen_random_uuid()::text, ${DEMO_STORE_ID}, $1, $2, $3, now())`, [customerEmail(run), first, last]);
  return `${first} ${last}`;
}

let run = "";
test.beforeEach(() => {
  run = Date.now().toString(36).toUpperCase();
});
// every discount title (and code, which is the title of a code discount) carries the run id
test.afterEach(async () => {
  // never match more than this run's rows: an empty id would match every discount in the store
  if (!/^[0-9A-Z]{8,}$/.test(run)) throw new Error(`Refusing to clean up with run id "${run}"`);
  await sql(`delete from "Discount" where "storeId" = ${DEMO_STORE_ID} and title ilike $1`, [`%${run}%`]);
  await sql(`delete from "Customer" where "storeId" = ${DEMO_STORE_ID} and email = $1`, [customerEmail(run)]);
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

const summary = (page: Page) => page.getByRole("region", { name: "Discount summary" });
const row = (page: Page, text: string) => page.getByRole("row").filter({ hasText: text });
const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const errorBanner = (page: Page) => page.getByRole("alert").filter({ hasText: "with this discount" });

/** Pick resources in the open picker dialog by searching for each exact title. */
async function pick(page: Page, dialogName: string, searchLabel: string, titles: string[]) {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  for (const title of titles) {
    await dialog.getByRole("textbox", { name: searchLabel }).fill(title);
    await dialog.getByText(title, { exact: true }).click();
  }
  await expect(dialog.getByText(`${titles.length} selected`)).toBeVisible();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("amount off products: validate, create, edit, list, bulk actions and delete", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const code = `E2E${run}`;
  const autoTitle = `E2E Order ${run}`;

  await login(page);

  // ── list → "Create discount" → type chooser (Cancel closes it) ──
  await page.goto(DISCOUNTS);
  await expect(page.getByRole("heading", { level: 1, name: "Discounts" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("discounts-00-index.png") });
  const chooser = page.getByRole("dialog", { name: "Select discount type" });
  await page.getByRole("button", { name: "Create discount" }).click();
  await expect(chooser.getByRole("link")).toHaveCount(4);
  await chooser.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(chooser).toBeHidden();
  await page.getByRole("button", { name: "Create discount" }).click();
  await page.screenshot({ path: testInfo.outputPath("discounts-00-type-chooser.png") });
  await chooser.getByRole("link", { name: /^Amount off products/ }).click();
  await expect(page).toHaveURL(/\/discounts\/new\?kind=AMOUNT_OFF_PRODUCTS$/);
  await expect(page.getByRole("heading", { level: 1, name: "Create discount" })).toBeVisible();

  // ── validation errors: no code, no collections picked, a percentage over 100% ──
  const valueInput = page.getByRole("textbox", { name: "Discount value", exact: true });
  const banner = errorBanner(page);
  await valueInput.fill("150");
  await saveButton(page).click();
  await expect(banner).toContainText("Enter a discount code");
  await expect(banner).toContainText("Select products or collections");
  await expect(banner).toContainText("Percentage can’t be more than 100%");
  await expect(page.getByText("Please fix the highlighted fields.").first()).toBeVisible();
  await expect(page).toHaveURL(/\/discounts\/new\?kind=AMOUNT_OFF_PRODUCTS$/);
  await page.screenshot({ path: testInfo.outputPath("discounts-01a-validation.png") });

  // ── fill the form (errors clear as each field is fixed) ──
  await valueInput.fill("20");
  await expect(banner).not.toContainText("Percentage can’t be more than 100%");
  const codeInput = page.getByRole("textbox", { name: "Discount code", exact: true });
  await page.getByRole("button", { name: "Generate random code" }).click();
  await expect(codeInput).toHaveValue(/^[A-Z2-9]{12}$/);
  await codeInput.fill(code);

  await page.getByRole("button", { name: "Browse collections" }).click();
  // a search that never reaches the server says so instead of claiming nothing matched
  const collectionsDialog = page.getByRole("dialog", { name: "Add collections" });
  const pickerOffline = (url: URL) => url.pathname === "/store/demo/discounts/new";
  await page.route(pickerOffline, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  await collectionsDialog.getByRole("textbox", { name: "Search collections" }).fill("Apparel");
  await expect(collectionsDialog.getByRole("alert")).toHaveText("Couldn't load collections. Try searching again.");
  await expect(collectionsDialog.getByText("No collections found")).toHaveCount(0);
  await page.unroute(pickerOffline);
  await collectionsDialog.getByRole("textbox", { name: "Search collections" }).fill("");
  await pick(page, "Add collections", "Search collections", ["Apparel", "Home"]);
  await expect(page.getByRole("button", { name: "Remove Apparel" })).toBeVisible();
  await expect(banner).toHaveCount(0);

  await page.getByRole("radio", { name: "Minimum purchase amount ($)" }).check();
  await page.getByRole("textbox", { name: "Minimum amount", exact: true }).fill("50");
  await page.getByRole("checkbox", { name: "Limit to one use per customer" }).check();
  await page.getByRole("checkbox", { name: "Shipping discounts" }).check();

  await expect(summary(page)).toContainText(code);
  await expect(summary(page)).toContainText("20% off 2 collections");
  await expect(summary(page)).toContainText("Minimum purchase of $50.00");
  await expect(summary(page)).toContainText("One use per customer");
  await expect(summary(page)).toContainText("Combines with shipping discounts");
  await expect(summary(page)).toContainText("Active from today");
  await page.screenshot({ path: testInfo.outputPath("discounts-01-create-amount-off-products.png"), fullPage: true });

  await saveButton(page).click();
  await expect(page.getByText("Discount created")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo\/discounts\/[0-9a-f-]{36}$/);
  const editUrl = page.url();

  // ── persisted after reload ──
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(code);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Active");
  await expect(codeInput).toHaveValue(code);
  await expect(valueInput).toHaveValue("20");
  await expect(page.getByRole("button", { name: "Remove Apparel" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Home" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Minimum purchase amount ($)" })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "Minimum amount", exact: true })).toHaveValue("50.00");
  await expect(page.getByRole("checkbox", { name: "Limit to one use per customer" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Shipping discounts" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Product discounts" })).not.toBeChecked();
  await expect(summary(page)).toContainText("0 used");

  // ── a save that never reaches the server (offline) says so and keeps the edits ──
  await valueInput.fill("25");
  const offline = (url: URL) => url.pathname.startsWith("/store/demo/discounts/");
  await page.route(offline, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  await saveButton(page).click();
  await expect(page.getByText("Discount couldn't be saved. Check your connection and try again.").first()).toBeVisible();
  await expect(valueInput).toHaveValue("25");
  await expect(saveBar(page)).toBeVisible();
  await page.unroute(offline);

  // ── edit: invalid end date first, then a valid one ──
  await page.getByRole("checkbox", { name: "Set end date" }).check();
  const endInput = page.getByLabel("End date and time").filter({ visible: true });
  await endInput.fill("2020-01-01T09:00");
  await saveButton(page).click();
  await expect(banner).toContainText("End date must be after the start date");
  await endInput.fill("2030-01-15T10:30");
  await saveButton(page).click();
  await expect(page.getByText("Discount saved")).toBeVisible();
  await expect(banner).toHaveCount(0);

  await page.reload();
  await expect(valueInput).toHaveValue("25");
  await expect(page.getByRole("checkbox", { name: "Set end date" })).toBeChecked();
  await expect(page.getByLabel("End date and time").filter({ visible: true })).toHaveValue("2030-01-15T10:30");
  await expect(summary(page)).toContainText("25% off 2 collections");
  await expect(summary(page)).toContainText("until Jan 15, 2030");

  // ── second discount: duplicate code is rejected by the server, then saved as automatic ──
  await page.goto(`${DISCOUNTS}/new?kind=AMOUNT_OFF_ORDER`);
  await page.getByRole("textbox", { name: "Discount code", exact: true }).fill(code.toLowerCase());
  await page.getByRole("button", { name: "Fixed amount" }).click();
  await page.getByRole("textbox", { name: "Discount value", exact: true }).fill("10");
  await saveButton(page).click();
  await expect(page.getByText(`The code ${code.toLowerCase()} is already used by another discount`).first()).toBeVisible();
  await page.getByRole("button", { name: "Automatic discount" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(autoTitle);
  // an automatic discount applies to every cart: keep it out of reach of other suites' checkouts
  await page.getByRole("radio", { name: "Minimum quantity of items" }).check();
  await page.getByRole("spinbutton", { name: "Minimum quantity" }).fill("500");
  await expect(summary(page)).toContainText("$10.00 off entire order");
  await expect(summary(page)).toContainText("Minimum purchase of 500 items");
  await saveButton(page).click();
  await expect(page.getByText("Discount created")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo\/discounts\/[0-9a-f-]{36}$/);

  // ── list: rows, search, tabs ──
  await page.goto(`${DISCOUNTS}?q=${run}`);
  await expect(row(page, code)).toContainText("Active");
  await expect(row(page, code)).toContainText("Code");
  await expect(row(page, code)).toContainText("Amount off products");
  await expect(row(page, code)).toContainText("25% off 2 collections • Minimum purchase of $50.00 • One use per customer");
  await expect(row(page, code)).toContainText("0 used");
  await expect(row(page, autoTitle)).toContainText("Automatic");
  await expect(row(page, autoTitle)).toContainText("Amount off order");
  await expect(row(page, autoTitle)).toContainText("$10.00 off entire order • Minimum purchase of 500 items");
  await page.screenshot({ path: testInfo.outputPath("discounts-02-list.png"), fullPage: true });

  const search = page.getByRole("textbox", { name: "Search discounts" });
  await search.fill(code);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`q=${code}`));
  await expect(row(page, code)).toBeVisible();
  await expect(row(page, autoTitle)).toHaveCount(0);
  // the search box follows back/forward navigation
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`q=${run}$`));
  await expect(search).toHaveValue(run);
  await expect(row(page, autoTitle)).toBeVisible();

  // ── bulk deactivate → Expired tab → bulk activate ──
  await page.goto(`${DISCOUNTS}?q=${run}`);
  await page.getByRole("checkbox", { name: `Select ${autoTitle}` }).check();
  await page.getByRole("button", { name: "Deactivate discounts", exact: true }).click();
  await expect(page.getByText("1 discount deactivated")).toBeVisible();
  await page.reload();
  await expect(row(page, autoTitle)).toContainText("Expired");
  await page.getByRole("tab", { name: "Expired" }).click();
  await expect(page).toHaveURL(/status=expired/);
  await expect(row(page, autoTitle)).toBeVisible();
  await expect(row(page, code)).toHaveCount(0);

  await page.getByRole("checkbox", { name: `Select ${autoTitle}` }).check();
  await page.getByRole("button", { name: "Activate discounts", exact: true }).click();
  await expect(page.getByText("1 discount activated")).toBeVisible();
  await page.goto(`${DISCOUNTS}?status=active&q=${run}`);
  await expect(row(page, autoTitle)).toContainText("Active");
  await expect(row(page, code)).toContainText("Active");

  // ── bulk delete ──
  await page.getByRole("checkbox", { name: `Select ${autoTitle}` }).check();
  await page.getByRole("button", { name: "Delete discounts", exact: true }).click();
  const confirmBulk = page.getByRole("alertdialog", { name: "Delete 1 discount?" });
  await confirmBulk.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("1 discount deleted")).toBeVisible();
  await page.reload();
  await expect(row(page, autoTitle)).toHaveCount(0);
  await expect(row(page, code)).toBeVisible();

  // ── delete from the editor: Cancel keeps it, Delete removes it ──
  await page.goto(editUrl);
  const confirmDelete = page.getByRole("alertdialog", { name: `Delete ${code}?` });
  await page.getByRole("button", { name: "Delete discount", exact: true }).click();
  await confirmDelete.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmDelete).toBeHidden();
  await expect(page).toHaveURL(editUrl);
  await page.getByRole("button", { name: "Delete discount", exact: true }).click();
  await confirmDelete.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Discount deleted")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${DISCOUNTS}$`));
  await page.goto(`${DISCOUNTS}?q=${run}`);
  await expect(row(page, code)).toHaveCount(0);
});

test("free shipping and buy X get Y: create, schedule, customer eligibility, deleted elsewhere", async ({ page, context }, testInfo) => {
  test.setTimeout(180_000);
  const shipCode = `SHIP${run}`;
  const bxgyTitle = `E2E BXGY ${run}`;
  const customer = await createCustomer(run);

  await login(page);

  // ── free shipping to selected countries, excluding expensive rates ──
  await page.goto(`${DISCOUNTS}/new?kind=FREE_SHIPPING`);
  await page.getByRole("textbox", { name: "Discount code", exact: true }).fill(shipCode);
  await page.getByRole("radio", { name: "Selected countries" }).check();
  await saveButton(page).click();
  await expect(errorBanner(page)).toContainText("Select countries");
  await page.getByRole("button", { name: "Select countries" }).click();
  const countries = page.getByRole("dialog", { name: "Select countries" });
  for (const name of ["Canada", "Mexico"]) {
    await countries.getByRole("textbox", { name: "Search countries" }).fill(name);
    await countries.getByText(name, { exact: true }).click();
  }
  await countries.getByRole("button", { name: "Done" }).click();
  // …and everywhere the store's rest-of-world zone reaches, which is the only control that says so
  await page.getByRole("checkbox", { name: "Include the rest of the world" }).check();
  await page.getByRole("checkbox", { name: "Exclude shipping rates over a certain amount" }).check();
  await page.getByRole("textbox", { name: "Maximum shipping rate" }).fill("20");
  await page.getByRole("checkbox", { name: "Limit number of times this discount can be used in total" }).check();
  await page.getByRole("spinbutton", { name: "Total usage limit" }).fill("100");
  await expect(summary(page)).toContainText("Free shipping to 2 countries and the rest of the world");
  await expect(summary(page)).toContainText("Applies to shipping rates up to $20.00");
  await expect(summary(page)).toContainText("Limit of 100 uses");
  await saveButton(page).click();
  await expect(page.getByText("Discount created")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo\/discounts\/[0-9a-f-]{36}$/);
  const shipUrl = page.url();

  await page.reload();
  await expect(page.getByRole("radio", { name: "Selected countries" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Remove Canada" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Mexico" })).toBeVisible();
  // the checkbox is the only way a merchant can set this, so the round trip through the payload and
  // the column is asserted here or nowhere
  await expect(page.getByRole("checkbox", { name: "Include the rest of the world" })).toBeChecked();
  await expect(summary(page)).toContainText("Free shipping to 2 countries and the rest of the world");
  await expect(page.getByRole("textbox", { name: "Maximum shipping rate" })).toHaveValue("20.00");
  await expect(page.getByRole("spinbutton", { name: "Total usage limit" })).toHaveValue("100");
  await expect(summary(page)).toContainText("0 used of 100");

  // ── buy 2 from a collection, get 1 product free (automatic), for one customer, starting years ahead ──
  await page.goto(`${DISCOUNTS}/new?kind=BUY_X_GET_Y`);
  await page.getByRole("button", { name: "Automatic discount" }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(bxgyTitle);
  await saveButton(page).click();
  const banner = errorBanner(page);
  await expect(banner).toContainText("Select what customers buy");
  await expect(banner).toContainText("Select what customers get");

  await page.getByRole("spinbutton", { name: "Quantity customers buy" }).fill("2");
  await page.getByRole("combobox", { name: "Customer buys items from" }).selectOption("COLLECTIONS");
  await page.getByRole("button", { name: "Browse collections customers buy" }).click();
  await pick(page, "Add collections", "Search collections", ["Apparel"]);
  await page.getByRole("spinbutton", { name: "Quantity customers get" }).fill("1");
  await page.getByRole("button", { name: "Browse products customers get" }).click();
  await pick(page, "Add products", "Search products", ["Stoneware Mug"]);
  await page.getByRole("radio", { name: "Free" }).check();
  await page.getByRole("checkbox", { name: "Set a maximum number of uses per order" }).check();
  await page.getByRole("spinbutton", { name: "Maximum uses per order" }).fill("1");

  // specific customers: saving without picking one is refused, then pick by full name
  await page.getByRole("radio", { name: "Specific customers" }).check();
  await saveButton(page).click();
  await expect(banner).toContainText("Select customers");
  await page.getByRole("button", { name: "Browse customers" }).click();
  await pick(page, "Add customers", "Search customers", [customer]);
  await expect(page.getByRole("button", { name: `Remove ${customer}` })).toBeVisible();
  await expect(banner).toHaveCount(0);

  await page.getByLabel("Start date and time").filter({ visible: true }).fill("2031-06-01T09:00");
  await expect(summary(page)).toContainText("Buy 2 items from 1 collection, get 1 item from 1 product free");
  await expect(summary(page)).toContainText("Maximum 1 use per order");
  await expect(summary(page)).toContainText("For 1 customer");
  await expect(summary(page)).toContainText("Active from Jun 1, 2031");
  await page.screenshot({ path: testInfo.outputPath("discounts-03-create-bxgy.png"), fullPage: true });
  await saveButton(page).click();
  await expect(page.getByText("Discount created")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo\/discounts\/[0-9a-f-]{36}$/);
  const bxgyUrl = page.url();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Scheduled");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(bxgyTitle);
  await expect(page.getByRole("spinbutton", { name: "Quantity customers buy" })).toHaveValue("2");
  await expect(page.getByRole("combobox", { name: "Customer buys items from" })).toHaveValue("COLLECTIONS");
  await expect(page.getByRole("button", { name: "Remove Apparel" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Stoneware Mug" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Free" })).toBeChecked();
  await expect(page.getByRole("spinbutton", { name: "Maximum uses per order" })).toHaveValue("1");
  await expect(page.getByRole("radio", { name: "Specific customers" })).toBeChecked();
  await expect(page.getByRole("button", { name: `Remove ${customer}` })).toBeVisible();
  await expect(page.getByLabel("Start date and time").filter({ visible: true })).toHaveValue("2031-06-01T09:00");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Scheduled");

  // ── list: both rows, the Scheduled tab ──
  await page.goto(`${DISCOUNTS}?q=${run}`);
  await expect(row(page, shipCode)).toContainText("Free shipping");
  await expect(row(page, bxgyTitle)).toContainText("Buy X get Y");
  await expect(row(page, bxgyTitle)).toContainText("Scheduled");
  await page.getByRole("tab", { name: "Scheduled" }).click();
  await expect(page).toHaveURL(/status=scheduled/);
  await expect(row(page, bxgyTitle)).toBeVisible();
  await expect(row(page, shipCode)).toHaveCount(0);

  // ── an editor left open in another tab while the discount is deleted here ──
  const other = await context.newPage();
  await other.goto(shipUrl);
  await other.getByRole("spinbutton", { name: "Total usage limit" }).fill("150");
  await expect(other.getByRole("region", { name: "Unsaved changes" })).toBeVisible();

  await page.getByRole("tab", { name: "All" }).click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(row(page, shipCode)).toBeVisible();
  await page.getByRole("checkbox", { name: "Select all discounts" }).check();
  await page.getByRole("button", { name: "Delete discounts", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete 2 discounts?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("2 discounts deleted")).toBeVisible();

  await other.getByRole("button", { name: "Save", exact: true }).click();
  await expect(other.getByText("This discount no longer exists. It may have been deleted.").first()).toBeVisible();
  await expect(other.getByRole("spinbutton", { name: "Total usage limit" })).toHaveValue("150");
  await other.close();

  await page.reload();
  await expect(row(page, shipCode)).toHaveCount(0);
  await expect(row(page, bxgyTitle)).toHaveCount(0);
  // deleted discounts no longer open in the editor
  for (const url of [shipUrl, bxgyUrl]) {
    await page.goto(url);
    await expect(page.getByText("This page could not be found.")).toBeVisible();
    await expect(summary(page)).toHaveCount(0);
  }
});
