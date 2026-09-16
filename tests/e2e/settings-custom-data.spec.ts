import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Settings › Custom data and the custom data card: define two product fields (a pinned multi-line
 * text and a whole number with a range), fill them in on a demo product, check the rules are
 * enforced and the values survive a reload, then delete the definitions with their values.
 * Uses the seeded demo store and its seed owner account (local test fixture).
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const CUSTOM_DATA = "/store/demo/settings/custom-data";
const run = Date.now().toString(36);
const CARE_KEY = `e2e-care-${run}`;
const WARRANTY_KEY = `e2e-warranty-${run}`;
const META_TYPE = `e2e-size-chart-${run}`;

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

test.afterAll(() => {
  sql(`delete from "Metafield" where key in ('${CARE_KEY}', '${WARRANTY_KEY}')`);
  sql(`delete from "MetafieldDefinition" where key in ('${CARE_KEY}', '${WARRANTY_KEY}')`);
  sql(`delete from "MetaobjectDefinition" where type = '${META_TYPE}'`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(CUSTOM_DATA)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${CUSTOM_DATA}$`), { timeout: 60_000 });
}

test("custom data: define product fields and fill them in on a product", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  await expect(page.getByRole("heading", { name: "Custom data", level: 1 })).toBeVisible();

  // ── a pinned multi-line text field ──
  await page.getByRole("main").getByRole("link", { name: /^Products/ }).click();
  await expect(page).toHaveURL(new RegExp(`${CUSTOM_DATA}/products$`));
  await page.getByRole("link", { name: "Add definition" }).first().click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Care guide");
  // the key follows the name until it is typed in
  await expect(page.getByRole("textbox", { name: "Key", exact: true })).toHaveValue("care-guide");
  await page.getByRole("textbox", { name: "Key", exact: true }).fill(CARE_KEY);
  await page.getByRole("textbox", { name: "Description", exact: true }).fill("How to look after this item.");
  await page.getByLabel("Type", { exact: true }).selectOption("multi_line_text_field");
  await page.getByRole("checkbox", { name: /Pin to the top/ }).click();
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page).toHaveURL(new RegExp(`${CUSTOM_DATA}/products$`));
  await expect(page.getByRole("list", { name: "Definitions" }).getByText(`custom.${CARE_KEY}`)).toBeVisible();

  // ── a whole number with a range ──
  await page.getByRole("link", { name: "Add definition" }).first().click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Warranty years");
  await page.getByRole("textbox", { name: "Key", exact: true }).fill(WARRANTY_KEY);
  await page.getByLabel("Type", { exact: true }).selectOption("number_integer");
  await page.getByRole("textbox", { name: "Minimum", exact: true }).fill("1");
  await page.getByRole("textbox", { name: "Maximum", exact: true }).fill("5");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByRole("list", { name: "Definitions" }).getByText(`custom.${WARRANTY_KEY}`)).toBeVisible();

  // ── fill them in on a product ──
  const productId = sql(`select p.id from "Product" p join organization o on o.id = p."storeId" where o.slug = 'demo' and p.handle = 'stoneware-mug'`);
  await page.goto(`/store/demo/products/${productId}`);
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Custom data" }) });
  await expect(card).toBeVisible();
  // the pinned field comes first
  await expect(card.getByRole("textbox").first()).toHaveAccessibleName("Care guide");
  await card.getByRole("textbox", { name: "Care guide" }).fill("Rinse by hand. Not for the dishwasher.");

  // a value outside the range is refused, with the rule's own message
  await card.getByRole("textbox", { name: "Warranty years" }).fill("9");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText(/Must be at most 5|at most 5/)).toBeVisible();
  await card.getByRole("textbox", { name: "Warranty years" }).fill("3");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Custom data saved")).toBeVisible();

  // saved, and still there after a reload
  await page.reload();
  await expect(card.getByRole("textbox", { name: "Care guide" })).toHaveValue("Rinse by hand. Not for the dishwasher.");
  await expect(card.getByRole("textbox", { name: "Warranty years" })).toHaveValue("3");
  expect(sql(`select value from "Metafield" where key = '${WARRANTY_KEY}' and "ownerId" = '${productId}'`)).toBe("3");

  // ── deleting a definition takes its values with it ──
  await page.goto(`${CUSTOM_DATA}/products`);
  const row = page.getByRole("listitem").filter({ hasText: `custom.${WARRANTY_KEY}` });
  await expect(row.getByText("1 value")).toBeVisible();
  await row.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("1 value");
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`custom.${WARRANTY_KEY}`)).toHaveCount(0);
  expect(sql(`select count(*) from "Metafield" where key = '${WARRANTY_KEY}'`)).toBe("0");
});

test("custom data: a storefront-only field can be hidden from themes", async ({ page }) => {
  await login(page);
  await page.goto(`${CUSTOM_DATA}/products`);
  await page.getByRole("list", { name: "Definitions" }).getByText("Care guide").click();
  await expect(page.getByRole("heading", { name: "Care guide", level: 1 })).toBeVisible();
  // the key can't be changed once it exists, and the type is free while nothing uses it
  await expect(page.getByRole("textbox", { name: "Key", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: /Available to your online store/ }).click();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Definition saved")).toBeVisible();
  expect(sql(`select "storefrontAccess" from "MetafieldDefinition" where key = '${CARE_KEY}'`)).toBe("f");
  // the product still shows it to staff
  const productId = sql(`select p.id from "Product" p join organization o on o.id = p."storeId" where o.slug = 'demo' and p.handle = 'stoneware-mug'`);
  await page.goto(`/store/demo/products/${productId}`);
  await expect(page.locator("section").filter({ has: page.getByRole("heading", { name: "Custom data" }) }).getByRole("textbox", { name: "Care guide" })).toHaveValue(/Rinse by hand/);
  expect(storefrontUrl("demo")).toContain("demo.");
});

test("custom data: define a metaobject and add an entry", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.getByRole("main").getByRole("link", { name: /^Metaobjects/ }).click();
  await expect(page).toHaveURL(new RegExp(`${CUSTOM_DATA}/metaobjects$`));
  await page.getByRole("link", { name: "Add definition" }).first().click();

  await page.getByRole("textbox", { name: "Name", exact: true }).fill("E2E size chart");
  await expect(page.getByRole("textbox", { name: "Type", exact: true })).toHaveValue("e2e-size-chart");
  await page.getByRole("textbox", { name: "Type", exact: true }).fill(META_TYPE);
  await page.getByRole("textbox", { name: "Field 1 name" }).fill("Label");
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("textbox", { name: "Field 2 name" }).fill("Chest in cm");
  await page.getByLabel("Field 2 type").selectOption("number_integer");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText("Definition created")).toBeVisible();

  // an entry of that type, under Content
  await page.goto("/store/demo/content/metaobjects");
  await page.getByRole("link", { name: /E2E size chart/ }).click();
  await page.getByRole("link", { name: "Add entry" }).first().click();
  await page.getByRole("textbox", { name: "Label" }).fill("Medium");
  await page.getByRole("textbox", { name: "Chest in cm" }).fill("not a number");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByRole("main").getByText(/whole number|Enter a number/i)).toBeVisible();
  await page.getByRole("textbox", { name: "Chest in cm" }).fill("102");
  await page.getByRole("button", { name: "Save" }).last().click();
  await expect(page.getByText("Entry created")).toBeVisible();

  // it shows up in the list with its fields, then is deleted with its definition
  await page.goto("/store/demo/content/metaobjects");
  await page.getByRole("link", { name: /E2E size chart/ }).click();
  const row = page.getByRole("table", { name: /entries/ }).getByRole("row").filter({ hasText: "Medium" });
  await expect(row).toContainText("102");
  expect(sql(`select "displayName" from "Metaobject" m join "MetaobjectDefinition" d on d.id = m."definitionId" where d.type = '${META_TYPE}'`)).toBe("Medium");

  await page.goto(`${CUSTOM_DATA}/metaobjects`);
  await page.getByRole("link", { name: /E2E size chart/ }).click();
  await page.getByRole("button", { name: "Delete definition" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("1 entry");
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(new RegExp(`${CUSTOM_DATA}/metaobjects$`));
  expect(sql(`select count(*) from "MetaobjectDefinition" where type = '${META_TYPE}'`)).toBe("0");
});
