import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Taxes and duties: tax calculation switches, tax rates (grouped by country) and
 * tax overrides — create, edit, validation errors, delete — each asserted after a reload.
 * Error paths: server-side validation, duplicate names, and saving a rate another tab deleted.
 * Uses the seeded demo store and its seed owner account (local test fixture). Other suites price
 * checkouts with this store, so: the two switches are always put back (even when a test fails),
 * and rows are only created for Iceland (IS) — rates named "E2E VAT …", overrides for regions
 * "E2E…" — and removed again.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const TAXES = "/store/demo/settings/taxes";

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);
type TaxOptions = { taxesIncluded: boolean; taxShipping: boolean };
function readTaxOptions(): TaxOptions {
  const [included, shipping] = sql(`select "taxesIncluded", "taxShipping" from "Store" where id = '${storeId()}'`).split("|");
  return { taxesIncluded: included === "t", taxShipping: shipping === "t" };
}

let optionsAtStart: TaxOptions;

test.beforeAll(() => {
  optionsAtStart = readTaxOptions();
});

test.afterAll(() => {
  const store = storeId();
  // safety net for a test that failed half way: only rows this spec creates
  sql(`delete from "TaxRate" where "storeId" = '${store}' and "countryCode" = 'IS' and title like 'E2E VAT %'`);
  sql(`delete from "TaxOverride" where "storeId" = '${store}' and "countryCode" = 'IS' and "provinceCode" like 'E2E%'`);
  // last resort only (the switch test restores through the UI, which also expires the store cache)
  const now = readTaxOptions();
  if (now.taxesIncluded !== optionsAtStart.taxesIncluded || now.taxShipping !== optionsAtStart.taxShipping) {
    sql(`update "Store" set "taxesIncluded" = ${optionsAtStart.taxesIncluded}, "taxShipping" = ${optionsAtStart.taxShipping} where id = '${store}'`);
  }
  expect(readTaxOptions()).toEqual(optionsAtStart);
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

async function openTaxes(page: Page) {
  await login(page);
  await page.goto(TAXES);
  await expect(page.getByRole("heading", { name: "Taxes and duties", level: 1 })).toBeVisible();
}

const runId = () => Date.now().toString(36).slice(-5).toUpperCase();
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();

const switches = (page: Page) => ({
  included: page.getByRole("switch", { name: "Include sales tax in product price and shipping rate" }),
  shipping: page.getByRole("switch", { name: "Charge tax on shipping rates" }),
  saveBar: page.getByRole("region", { name: "Unsaved changes" }),
});

/** Put the two switches back through the UI (a real save, so cached store data is expired too). */
async function restoreTaxOptions(page: Page, options: TaxOptions) {
  const now = readTaxOptions();
  if (now.taxesIncluded === options.taxesIncluded && now.taxShipping === options.taxShipping) return;
  await page.goto(TAXES);
  const { included, shipping, saveBar } = switches(page);
  if (await saveBar.isVisible()) await saveBar.getByRole("button", { name: "Discard" }).click();
  if ((await included.getAttribute("aria-checked")) !== String(options.taxesIncluded)) await included.click();
  if ((await shipping.getAttribute("aria-checked")) !== String(options.taxShipping)) await shipping.click();
  await saveBar.getByRole("button", { name: "Save" }).click();
  await expect(saveBar).toBeHidden();
  await expect.poll(readTaxOptions).toEqual(options);
}

test("taxes: tax calculation switches save, discard and persist", async ({ page }) => {
  await openTaxes(page);
  const { included, shipping, saveBar } = switches(page);
  const wasIncluded = (await included.getAttribute("aria-checked")) === "true";
  const wasShipping = (await shipping.getAttribute("aria-checked")) === "true";
  expect({ taxesIncluded: wasIncluded, taxShipping: wasShipping }).toEqual(optionsAtStart);

  try {
    // discard puts the switch back and hides the save bar
    await included.click();
    await expect(saveBar).toBeVisible();
    await saveBar.getByRole("button", { name: "Discard" }).click();
    await expect(saveBar).toBeHidden();
    await expect(included).toBeChecked({ checked: wasIncluded });

    // flip both and save; the worked example follows the "included" switch
    await included.click();
    await shipping.click();
    await expect(page.getByText(!wasIncluded ? /of which .+ is tax\./ : /tax is added at checkout\./)).toBeVisible();
    await saveBar.getByRole("button", { name: "Save" }).click();
    await expect(toast(page, "Tax settings saved")).toBeVisible();
    await expect(saveBar).toBeHidden();

    await page.reload();
    await expect(included).toBeChecked({ checked: !wasIncluded });
    await expect(shipping).toBeChecked({ checked: !wasShipping });
    expect(readTaxOptions()).toEqual({ taxesIncluded: !wasIncluded, taxShipping: !wasShipping });

    // restore the store's original settings through the switches, then check they stuck
    await included.click();
    await shipping.click();
    await saveBar.getByRole("button", { name: "Save" }).click();
    await expect(saveBar).toBeHidden();
    await page.reload();
    await expect(included).toBeChecked({ checked: wasIncluded });
    await expect(shipping).toBeChecked({ checked: wasShipping });
  } finally {
    // other suites' checkouts depend on these two switches: always put them back
    await restoreTaxOptions(page, optionsAtStart);
  }
});

test("taxes: add, validate, edit and delete a tax rate", async ({ page }) => {
  const run = runId();
  const name = `E2E VAT ${run}`;
  const region = `R${run}`;
  await openTaxes(page);

  // ── create, with validation errors first ──
  await page.getByRole("button", { name: "Add tax rate" }).click();
  const add = page.getByRole("dialog", { name: "Add tax rate" });
  await add.getByLabel("Country code").fill("IS");
  await expect(add.getByText("Iceland")).toBeVisible();
  await add.getByLabel("Tax rate", { exact: true }).fill("24");
  await add.getByRole("button", { name: "Add tax rate" }).click();
  await expect(add.getByText("Name the tax (e.g. VAT)")).toBeVisible(); // server-side validation

  await add.getByLabel("Tax name").fill(name);
  await add.getByLabel("Tax rate", { exact: true }).fill("24.12345");
  await add.getByRole("button", { name: "Add tax rate" }).click();
  await expect(add.getByText("Enter a rate from 0 to 100 with up to 4 decimals")).toBeVisible();

  await add.getByLabel("Tax rate", { exact: true }).fill("24");
  await add.getByRole("button", { name: "Add tax rate" }).click();
  await expect(add).toBeHidden();
  await expect(toast(page, "Tax rate added")).toBeVisible();

  const rates = page.getByRole("table", { name: "Tax rates" });
  const row = rates.getByRole("row").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("All regions");
  await expect(row).toContainText("24%");
  await expect(rates.getByText("Iceland")).toBeVisible(); // country group header

  // ── the dialog starts blank again; a duplicate name for the same destination is rejected ──
  await page.getByRole("button", { name: "Add tax rate" }).click();
  await expect(add.getByLabel("Tax name")).toHaveValue("");
  await expect(add.getByLabel("Tax rate", { exact: true })).toHaveValue("");
  await add.getByLabel("Country code").fill("IS");
  await add.getByLabel("Tax name").fill(name.toLowerCase());
  await add.getByLabel("Tax rate", { exact: true }).fill("10");
  await add.getByRole("button", { name: "Add tax rate" }).click();
  await expect(add.getByRole("alert")).toContainText(`${name} already exists for IS`);
  await expect(toast(page, `${name} already exists for IS`)).toBeVisible();
  await add.getByRole("button", { name: "Cancel" }).click();
  await expect(add).toBeHidden();

  // ── edit: move it to a region with a 3-decimal rate ──
  await rates.getByRole("button", { name: `Edit ${name} (IS)` }).click();
  const edit = page.getByRole("dialog", { name: "Edit tax rate" });
  await expect(edit.getByLabel("Tax name")).toHaveValue(name);
  await expect(edit.getByLabel("Tax rate", { exact: true })).toHaveValue("24");
  await edit.getByLabel("Region code").fill(region.toLowerCase());
  await expect(edit.getByLabel("Region code")).toHaveValue(region);
  await edit.getByLabel("Tax rate", { exact: true }).fill("8.875");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(toast(page, "Tax rate saved")).toBeVisible();

  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(region);
  await expect(row).toContainText("8.875%");
  // stored as parts per million
  expect(sql(`select "ratePpm" from "TaxRate" where "storeId" = '${storeId()}' and title = '${name}'`)).toBe("88750");

  // ── a cancelled delete keeps the rate ──
  await rates.getByRole("button", { name: `Delete ${name} (IS-${region})` }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete ${name} for IS-${region}?` });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(row).toHaveCount(1);

  // ── deleted in another tab while this tab edits it: the save fails with a message, nothing comes back ──
  await rates.getByRole("button", { name: `Edit ${name} (IS-${region})` }).click();
  await expect(edit.getByLabel("Tax name")).toHaveValue(name);
  const otherTab = await page.context().newPage();
  await otherTab.goto(TAXES);
  const otherRates = otherTab.getByRole("table", { name: "Tax rates" });
  await otherRates.getByRole("button", { name: `Delete ${name} (IS-${region})` }).click();
  const otherConfirm = otherTab.getByRole("alertdialog", { name: `Delete ${name} for IS-${region}?` });
  await otherConfirm.getByRole("button", { name: "Delete" }).click();
  await expect(otherConfirm).toBeHidden();
  await expect(toast(otherTab, "Tax rate deleted")).toBeVisible();
  await expect(otherRates.getByRole("row").filter({ hasText: name })).toHaveCount(0);
  await otherTab.close();

  await edit.getByLabel("Tax rate", { exact: true }).fill("9");
  await edit.getByRole("button", { name: "Save" }).click();
  const gone = "This tax rate no longer exists. Refresh the page and try again.";
  await expect(edit.getByRole("alert")).toHaveText(gone);
  await expect(toast(page, gone)).toBeVisible();
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toBeHidden();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Tax rates" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(0);
  expect(sql(`select count(*) from "TaxRate" where "storeId" = '${storeId()}' and title = '${name}'`)).toBe("0");
});

test("taxes: add, validate, edit and delete a tax override", async ({ page }) => {
  const region = `E2E${runId()}`;
  await login(page);

  // ── a dialog left open when leaving with the browser's back button is closed on coming back ──
  // (visited routes stay mounted while hidden, so its state would otherwise survive)
  await page.goto("/store/demo/settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Taxes and duties", exact: true }).click();
  await page.getByRole("button", { name: "Add tax override" }).click();
  const add = page.getByRole("dialog", { name: "Add tax override" });
  await add.getByLabel("Region code").fill("LEFTOPEN");
  await page.goBack();
  await expect(page).toHaveURL(/\/store\/demo\/settings$/);
  await page.goForward();
  // a CSS locator: an open modal would hide the page from role queries
  await expect(page.locator("h1").filter({ hasText: /^Taxes and duties$/, visible: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // ── create a collection override, missing the collection first (the form starts blank) ──
  await page.getByRole("button", { name: "Add tax override" }).click();
  await expect(add.getByLabel("Region code")).toHaveValue("");
  await expect(add.getByRole("radio", { name: "Products in a collection" })).toBeChecked();
  await add.getByLabel("Country code").fill("IS");
  await add.getByLabel("Region code").fill(region);
  await add.getByLabel("Tax rate", { exact: true }).fill("11");
  await add.getByRole("button", { name: "Add tax override" }).click();
  await expect(add.getByText("Choose a collection")).toBeVisible(); // server-side validation

  await add.getByLabel("Collection", { exact: true }).selectOption({ label: "Apparel" });
  await add.getByRole("button", { name: "Add tax override" }).click();
  await expect(add).toBeHidden();
  await expect(toast(page, "Tax override added")).toBeVisible();

  const overrides = page.getByRole("table", { name: "Tax overrides" });
  const row = overrides.getByRole("row").filter({ hasText: region });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Apparel");
  await expect(row).toContainText("Iceland");
  await expect(row).toContainText("11%");

  // ── a second override for the same collection and destination is refused ──
  await page.getByRole("button", { name: "Add tax override" }).click();
  await add.getByLabel("Collection", { exact: true }).selectOption({ label: "Apparel" });
  await add.getByLabel("Country code").fill("IS");
  await add.getByLabel("Region code").fill(region);
  await add.getByLabel("Tax rate", { exact: true }).fill("5");
  await add.getByRole("button", { name: "Add tax override" }).click();
  await expect(add.getByRole("alert")).toContainText(`Apparel already has an override for IS-${region}`);
  await add.getByRole("button", { name: "Cancel" }).click();
  await expect(add).toBeHidden();
  await expect(row).toHaveCount(1);

  // ── edit: switch it to a 0% shipping override ──
  await row.getByRole("button", { name: `Edit Apparel override (IS-${region})` }).click();
  const edit = page.getByRole("dialog", { name: "Edit tax override" });
  await expect(edit.getByLabel("Collection", { exact: true }).locator("option:checked")).toHaveText("Apparel");
  await edit.getByRole("radio", { name: "Shipping rates" }).check();
  await expect(edit.getByLabel("Collection", { exact: true })).toBeHidden();
  await edit.getByLabel("Tax rate", { exact: true }).fill("0");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(toast(page, "Tax override saved")).toBeVisible();

  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Shipping");
  await expect(row).not.toContainText("Apparel");
  await expect(row).toContainText("0%");

  // ── delete: cancelling keeps it, confirming removes it ──
  await row.getByRole("button", { name: `Delete shipping override (IS-${region})` }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete the shipping override for IS-${region}?` });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: `Delete shipping override (IS-${region})` }).click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(toast(page, "Tax override deleted")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Tax overrides" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: region })).toHaveCount(0);
});
