import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Taxes and duties: tax calculation switches, tax rates (grouped by country) and
 * tax overrides — create, edit, validation errors, delete — each asserted after a reload.
 * Uses the seeded demo store and its seed owner account (local test fixture). Rows are created
 * for Iceland (IS) with a per-run region code so they never collide with other specs' data.
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const TAXES = "/store/demo/settings/taxes";

test.describe.configure({ mode: "serial" });

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/);
}

async function openTaxes(page: Page) {
  await login(page);
  await page.goto(TAXES);
  await expect(page.getByRole("heading", { name: "Taxes and duties", level: 1 })).toBeVisible();
}

const runId = () => Date.now().toString(36).slice(-5).toUpperCase();

test("taxes: tax calculation switches save, discard and persist", async ({ page }) => {
  await openTaxes(page);
  const included = page.getByRole("switch", { name: "Include sales tax in product price and shipping rate" });
  const shipping = page.getByRole("switch", { name: "Charge tax on shipping rates" });
  const saveBar = page.getByRole("region", { name: "Unsaved changes" });
  const wasIncluded = (await included.getAttribute("aria-checked")) === "true";
  const wasShipping = (await shipping.getAttribute("aria-checked")) === "true";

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
  await expect(page.getByText("Tax settings saved")).toBeVisible();
  await expect(saveBar).toBeHidden();

  await page.reload();
  await expect(included).toBeChecked({ checked: !wasIncluded });
  await expect(shipping).toBeChecked({ checked: !wasShipping });

  // restore the store's original settings
  await included.click();
  await shipping.click();
  await saveBar.getByRole("button", { name: "Save" }).click();
  await expect(saveBar).toBeHidden();
  await page.reload();
  await expect(included).toBeChecked({ checked: wasIncluded });
  await expect(shipping).toBeChecked({ checked: wasShipping });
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
  await add.getByRole("button", { name: "Add rate" }).click();
  await expect(add.getByText("Name the tax (e.g. VAT)")).toBeVisible(); // server-side validation

  await add.getByLabel("Tax name").fill(name);
  await add.getByLabel("Tax rate", { exact: true }).fill("24.12345");
  await add.getByRole("button", { name: "Add rate" }).click();
  await expect(add.getByText("Enter a rate from 0 to 100 with up to 4 decimals")).toBeVisible();

  await add.getByLabel("Tax rate", { exact: true }).fill("24");
  await add.getByRole("button", { name: "Add rate" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText("Tax rate added")).toBeVisible();

  const rates = page.getByRole("table", { name: "Tax rates" });
  const row = rates.getByRole("row").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("All regions");
  await expect(row).toContainText("24%");
  await expect(rates.getByText("Iceland")).toBeVisible(); // country group header

  // ── duplicate name for the same destination is rejected ──
  await page.getByRole("button", { name: "Add tax rate" }).click();
  await add.getByLabel("Country code").fill("IS");
  await add.getByLabel("Tax name").fill(name);
  await add.getByLabel("Tax rate", { exact: true }).fill("10");
  await add.getByRole("button", { name: "Add rate" }).click();
  await expect(add.getByRole("alert")).toContainText(`${name} already exists for IS`);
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
  await expect(page.getByText("Tax rate updated")).toBeVisible();

  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(region);
  await expect(row).toContainText("8.875%");

  // ── delete ──
  await rates.getByRole("button", { name: `Delete ${name} (IS-${region})` }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete ${name} for IS-${region}?` });
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("Tax rate deleted")).toBeVisible();
  await expect(row).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Tax rates" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(0);
});

test("taxes: add, validate, edit and delete a tax override", async ({ page }) => {
  const region = `O${runId()}`;
  await openTaxes(page);

  // ── create a collection override, missing the collection first ──
  await page.getByRole("button", { name: "Add override" }).click();
  const add = page.getByRole("dialog", { name: "Add tax override" });
  await expect(add.getByRole("radio", { name: "Products in a collection" })).toBeChecked();
  await add.getByLabel("Country code").fill("IS");
  await add.getByLabel("Region code").fill(region);
  await add.getByLabel("Tax rate", { exact: true }).fill("11");
  await add.getByRole("button", { name: "Add override" }).click();
  await expect(add.getByText("Choose a collection")).toBeVisible(); // server-side validation

  await add.getByLabel("Collection", { exact: true }).selectOption({ label: "Apparel" });
  await add.getByRole("button", { name: "Add override" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText("Tax override added")).toBeVisible();

  const overrides = page.getByRole("table", { name: "Tax overrides" });
  const row = overrides.getByRole("row").filter({ hasText: region });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Apparel");
  await expect(row).toContainText("Iceland");
  await expect(row).toContainText("11%");

  // ── edit: switch it to a 0% shipping override ──
  await row.getByRole("button", { name: `Edit Apparel override (IS-${region})` }).click();
  const edit = page.getByRole("dialog", { name: "Edit tax override" });
  await expect(edit.getByLabel("Collection", { exact: true }).locator("option:checked")).toHaveText("Apparel");
  await edit.getByRole("radio", { name: "Shipping rates" }).check();
  await expect(edit.getByLabel("Collection", { exact: true })).toBeHidden();
  await edit.getByLabel("Tax rate", { exact: true }).fill("0");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByText("Tax override updated")).toBeVisible();

  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Shipping");
  await expect(row).not.toContainText("Apparel");
  await expect(row).toContainText("0%");

  // ── delete ──
  await row.getByRole("button", { name: `Delete shipping override (IS-${region})` }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete the shipping override for IS-${region}?` });
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("Tax override deleted")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Tax overrides" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: region })).toHaveCount(0);
});
