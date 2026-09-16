import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Settings › Shipping and delivery: custom profile lifecycle, zones (countries, provinces,
 * rest of world), rates with price/weight conditions, service validation errors, products in
 * a custom profile, and local pickup per location. Error paths: blank/invalid input, a country
 * already in another zone, amounts too large, a duplicate profile name, and saving a rate that
 * another tab deleted.
 * Uses the seeded demo store and its seed owner account (local test fixture). Other suites check
 * out against this store's General profile, so this spec never edits it: it works in its own
 * "E2E …" custom profiles (deleted again, even when a test fails), moves only "Linen Throw Pillow"
 * (a product no other suite buys) into one, and always puts a location's pickup settings back.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const BASE = "/store/demo/settings/shipping";
const PRODUCT = "Linen Throw Pillow";
const PICKUP_MARK = "E2E pickup:";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);
/** The General profile's zones, countries and rates (with conditions), one line each. */
const generalProfile = () =>
  sql(
    `select z.name || ' ' || coalesce((select string_agg(coalesce(c."countryCode", 'ROW') || ':' || array_to_string(c."provinceCodes", ','), ' ' order by c."countryCode") from "DeliveryZoneCountry" c where c."zoneId" = z.id), '') || ' ' || coalesce((select string_agg(m.name || '=' || m.price || '/' || m.active || '[' || coalesce((select string_agg(d.field::text || ' ' || d.operator::text || ' ' || coalesce(d."criteriaAmount", d."criteriaWeightGrams"), ',' order by d.field::text, d.operator::text) from "DeliveryCondition" d where d."methodDefinitionId" = m.id), '') || ']', ' ' order by m.position, m.name) from "DeliveryMethodDefinition" m where m."zoneId" = z.id), '') from "DeliveryZone" z join "DeliveryLocationGroup" g on g.id = z."locationGroupId" join "DeliveryProfile" p on p.id = g."profileId" where p."storeId" = '${storeId()}' and p."isDefault" order by z.position, z.name`,
  );
const pickupSettings = () => sql(`select id || '|' || "localPickupEnabled" || '|' || coalesce("localPickupInstructions", '') from "Location" where "storeId" = '${storeId()}' order by id`);

let generalAtStart = "";
let pickupAtStart = "";

test.beforeAll(() => {
  generalAtStart = generalProfile();
  pickupAtStart = pickupSettings();
});

test.afterAll(() => {
  const store = storeId();
  // safety net for a test that failed half way: its custom profiles (cascades to zones and rates;
  // their products fall back to the General profile) and a location's pickup settings
  sql(`delete from "DeliveryProfile" where "storeId" = '${store}' and not "isDefault" and (name like 'E2E Oversized %' or name like 'E2E Edge %')`);
  for (const line of pickupAtStart.split("\n").filter(Boolean)) {
    const [id, enabled, ...rest] = line.split("|");
    const instructions = rest.join("|").replace(/'/g, "''");
    sql(`update "Location" set "localPickupEnabled" = ${enabled === "t"}, "localPickupInstructions" = nullif('${instructions}', '') where id = '${id}' and "localPickupInstructions" like '${PICKUP_MARK}%'`);
  }
  expect(sql(`select count(*) from "ProductVariant" v join "Product" p on p.id = v."productId" where p."storeId" = '${store}' and p.title = '${PRODUCT}' and v."deliveryProfileId" is not null`)).toBe("0");
  // what other suites check out with is exactly as it was
  expect(pickupSettings()).toBe(pickupAtStart);
  expect(generalProfile()).toBe(generalAtStart);
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

/** Toasts stack, so a message can be on screen more than once. */
async function expectToast(page: Page, text: string) {
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: text }).first()).toBeVisible();
}

async function addZone(page: Page, name: string, countries: string | "ROW") {
  await page.getByRole("button", { name: "Add zone", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add zone" });
  await dialog.getByLabel("Zone name").fill(name);
  if (countries === "ROW") await dialog.getByRole("checkbox", { name: "Rest of world" }).check();
  else await dialog.getByLabel("Countries").fill(countries);
  await dialog.getByRole("button", { name: "Add zone" }).click();
  return dialog;
}

async function openRateDialog(zone: Locator, page: Page, rateName?: string) {
  if (rateName) await zone.getByRole("button", { name: `Edit rate ${rateName}`, exact: true }).click();
  else await zone.getByRole("button", { name: /^Add rate to / }).click();
  return page.getByRole("dialog", { name: rateName ? "Edit rate" : "Add rate" });
}

async function ensureGeneralProfile(page: Page) {
  const setup = page.getByRole("button", { name: "Set up general profile" });
  const generalLink = page.getByRole("link", { name: "General profile", exact: true });
  await expect(setup.or(generalLink)).toBeVisible();
  if (await setup.isVisible()) {
    // stores seeded before shipping existed get Shopify's default general profile on demand
    await setup.click();
    await expectToast(page, "General profile created");
  }
  await expect(generalLink).toBeVisible();
  return generalLink;
}

test("shipping settings: custom profile, zones, rates, products and local pickup", async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const profileName = `E2E Oversized ${run}`;

  await login(page);

  // ── overview: the general profile comes first ──
  await page.goto(BASE);
  await expect(page.getByRole("heading", { level: 1, name: "Shipping and delivery" })).toBeVisible();
  const generalLink = await ensureGeneralProfile(page);

  // ── create a custom profile (with a validation error first) ──
  await page.getByRole("button", { name: "Create custom profile" }).click();
  const createDialog = page.getByRole("dialog", { name: "Create custom profile" });
  await createDialog.getByRole("button", { name: "Create profile" }).click();
  await expect(createDialog.getByText("Profile name can't be blank")).toBeVisible();
  await createDialog.getByLabel("Profile name").fill(profileName);
  await createDialog.getByRole("button", { name: "Create profile" }).click();
  await expectToast(page, "Profile created");
  await expect(page).toHaveURL(/\/settings\/shipping\/[0-9a-f-]{36}$/);
  const profileUrl = page.url();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(page.getByText("Custom profile", { exact: true }).filter({ visible: true })).toBeVisible();

  // ── zones: invalid code, provinces, rest of world, clash reported by the service ──
  let dialog = await addZone(page, "Europe", "DE, FR, ZZ");
  await expect(dialog.getByText(`"ZZ" isn't a valid 2-letter country code`)).toBeVisible();
  await dialog.getByLabel("Countries").fill("de, fr");
  await expect(dialog).toContainText("Includes: France, Germany");
  await dialog.getByRole("button", { name: "Add zone" }).click();
  await expectToast(page, "Zone added");
  const europe = page.getByRole("region", { name: "Europe", exact: true });
  await expect(europe).toContainText("France, Germany");

  await addZone(page, "North America", "CA\nUS:CA,NY");
  const northAmerica = page.getByRole("region", { name: "North America", exact: true });
  await expect(northAmerica).toContainText("Canada, United States (CA, NY)");

  await addZone(page, "Everywhere else", "ROW");
  const everywhere = page.getByRole("region", { name: "Everywhere else", exact: true });
  await expect(everywhere).toContainText("Rest of world");

  dialog = await addZone(page, "Germany again", "DE");
  await expectToast(page, `DE is already in the "Europe" zone`);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Germany again" })).toHaveCount(0);

  // ── rates: price range, free over a threshold, weight range, validation ──
  dialog = await openRateDialog(europe, page);
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("Rate name can't be blank")).toBeVisible();
  await dialog.getByLabel("Rate name").fill("Standard");
  await dialog.getByLabel("Description", { exact: true }).fill("3 to 5 business days");
  await dialog.getByLabel("Price", { exact: true }).fill("12.50");
  await dialog.getByRole("radio", { name: /Based on order price/ }).check();
  await dialog.getByLabel("Minimum order price").fill("60");
  await dialog.getByLabel("Maximum order price").fill("49.99");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("The minimum can't be more than the maximum")).toBeVisible();
  await dialog.getByLabel("Minimum order price").fill("0");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expectToast(page, "Rate added");
  const standardRow = europe.getByRole("row", { name: /Standard/ });
  await expect(standardRow).toContainText("$0.00–$49.99");
  await expect(standardRow).toContainText("$12.50");
  await expect(standardRow).toContainText("3 to 5 business days");

  dialog = await openRateDialog(europe, page);
  await dialog.getByLabel("Rate name").fill("Free over 50");
  await dialog.getByLabel("Price", { exact: true }).fill("9.99");
  await dialog.getByRole("button", { name: "Free", exact: true }).click();
  await expect(dialog.getByLabel("Price", { exact: true })).toHaveValue("0.00");
  await dialog.getByRole("radio", { name: /Based on order price/ }).check();
  await dialog.getByLabel("Minimum order price").fill("50");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expectToast(page, "Rate added");
  const freeRow = europe.getByRole("row", { name: /Free over 50/ });
  await expect(freeRow).toContainText("$50.00 and up");
  await expect(freeRow.getByRole("cell", { name: "Free", exact: true })).toBeVisible();

  dialog = await openRateDialog(europe, page);
  await dialog.getByLabel("Rate name").fill("Heavy");
  await dialog.getByLabel("Price", { exact: true }).fill("30");
  await dialog.getByRole("radio", { name: /Based on item weight/ }).check();
  await dialog.getByLabel("Minimum weight").fill("0");
  await dialog.getByLabel("Maximum weight").fill("2000");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expectToast(page, "Rate added");
  await expect(europe.getByRole("row", { name: /Heavy/ })).toContainText("0–2 kg");

  dialog = await openRateDialog(northAmerica, page);
  await dialog.getByLabel("Rate name").fill("Ground");
  await dialog.getByLabel("Price", { exact: true }).fill("8");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expectToast(page, "Rate added");
  await expect(northAmerica.getByRole("row", { name: /Ground/ })).toContainText("$8.00");

  // money is stored in minor units, conditions as >= min / <= max
  const europeRates = () =>
    sql(
      `select m.name || '=' || m.price || '[' || coalesce((select string_agg(d.field::text || ' ' || d.operator::text || ' ' || coalesce(d."criteriaAmount", d."criteriaWeightGrams"), ', ' order by d.operator::text) from "DeliveryCondition" d where d."methodDefinitionId" = m.id), '') || ']' from "DeliveryMethodDefinition" m join "DeliveryZone" z on z.id = m."zoneId" join "DeliveryLocationGroup" g on g.id = z."locationGroupId" join "DeliveryProfile" p on p.id = g."profileId" where p.name = '${profileName}' and z.name = 'Europe' order by m.position`,
    );
  expect(europeRates().split("\n")).toEqual([
    "Standard=1250[TOTAL_PRICE GREATER_THAN_OR_EQUAL_TO 0, TOTAL_PRICE LESS_THAN_OR_EQUAL_TO 4999]",
    "Free over 50=0[TOTAL_PRICE GREATER_THAN_OR_EQUAL_TO 5000]",
    "Heavy=3000[TOTAL_WEIGHT GREATER_THAN_OR_EQUAL_TO 0, TOTAL_WEIGHT LESS_THAN_OR_EQUAL_TO 2000]",
  ]);

  // edit a rate: rename, reprice, keep its price condition
  dialog = await openRateDialog(europe, page, "Standard");
  await expect(dialog.getByLabel("Maximum order price")).toHaveValue("49.99");
  await dialog.getByLabel("Rate name").fill("Standard shipping");
  await dialog.getByLabel("Price", { exact: true }).fill("14");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expectToast(page, "Rate saved");
  await expect(europe.getByRole("row", { name: /Standard shipping/ })).toContainText("$14.00");

  // delete a rate
  await europe.getByRole("button", { name: "Delete rate Heavy", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete rate Heavy?" }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Rate deleted");
  await expect(europe.getByRole("row", { name: /Heavy/ })).toHaveCount(0);

  // edit a zone: add a country
  await europe.getByRole("button", { name: "Edit zone Europe", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Edit zone" });
  await expect(dialog.getByLabel("Countries")).toHaveValue("DE, FR");
  await dialog.getByLabel("Countries").fill("DE, FR, IT");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expectToast(page, "Zone saved");
  await expect(europe).toContainText("France, Germany, Italy");

  // delete a zone
  await everywhere.getByRole("button", { name: "Delete zone Everywhere else", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete zone Everywhere else?" }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Zone deleted");
  await expect(everywhere).toHaveCount(0);

  // ── products in the custom profile ──
  await page.getByRole("button", { name: "Add products" }).click();
  const picker = page.getByRole("dialog", { name: "Add products" });
  await picker.getByRole("textbox", { name: "Search products" }).fill(PRODUCT);
  const product = picker.getByRole("checkbox", { name: PRODUCT, exact: true });
  await expect(picker.getByRole("checkbox")).toHaveCount(1);
  await product.check();
  await expect(picker.getByText("1 selected")).toBeVisible();
  await picker.getByRole("button", { name: "Done" }).click();
  await expectToast(page, "Products updated");
  await expect(page.getByRole("button", { name: `Remove ${PRODUCT}`, exact: true })).toBeVisible();

  // ── everything persisted ──
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(europe).toContainText("France, Germany, Italy");
  await expect(europe.getByRole("row", { name: /Standard shipping/ })).toContainText("$0.00–$49.99");
  await expect(europe.getByRole("row", { name: /Standard shipping/ })).toContainText("$14.00");
  await expect(europe.getByRole("row", { name: /Free over 50/ })).toContainText("$50.00 and up");
  await expect(europe.getByRole("row", { name: /Heavy/ })).toHaveCount(0);
  await expect(northAmerica).toContainText("Canada, United States (CA, NY)");
  await expect(northAmerica.getByRole("row", { name: /Ground/ })).toContainText("$8.00");
  await expect(page.getByRole("region", { name: "Everywhere else" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Remove ${PRODUCT}`, exact: true })).toBeVisible();

  // rename through "Edit profile"
  const renamed = `${profileName} Renamed`;
  await page.getByRole("button", { name: "Edit profile" }).click();
  dialog = page.getByRole("dialog", { name: "Edit profile" });
  await dialog.getByLabel("Profile name").fill(renamed);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expectToast(page, "Profile saved");
  await expect(page.getByRole("heading", { level: 1, name: renamed })).toBeVisible();

  // ── overview lists the custom profile after the general one, with its counts ──
  await page.goto(BASE);
  await expect(page.getByRole("link", { name: renamed, exact: true })).toBeVisible();
  const profileLinks = await page.getByRole("link").filter({ hasText: /^(General profile|E2E Oversized .+)$/ }).allTextContents();
  expect(profileLinks[0]).toBe("General profile");
  expect(profileLinks).toContain(renamed);
  const customRow = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: renamed, exact: true }) });
  await expect(customRow).toContainText("1 product");
  await expect(customRow).toContainText("2 zones · 3 rates");

  // ── local pickup: switch, instructions dialog, persisted after reload, then restored ──
  const pickupSwitch = page.getByRole("switch", { name: /^Local pickup at / }).first();
  const locationName = ((await pickupSwitch.getAttribute("aria-label")) ?? "").replace(/^Local pickup at /, "");
  expect(locationName).not.toBe("");
  const initiallyOn = (await pickupSwitch.getAttribute("aria-checked")) === "true";
  const instructions = `${PICKUP_MARK} ring the bell at the back door ${run}`;
  const locationSwitch = page.getByRole("switch", { name: `Local pickup at ${locationName}`, exact: true });

  await page.getByRole("button", { name: `Edit local pickup for ${locationName}`, exact: true }).click();
  dialog = page.getByRole("dialog", { name: `Local pickup at ${locationName}` });
  const initialInstructions = await dialog.getByLabel("Checkout instructions").inputValue();
  try {
    await dialog.getByRole("checkbox", { name: "This location offers local pickup" }).check();
    await dialog.getByLabel("Checkout instructions").fill(instructions);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expectToast(page, "Local pickup settings saved");
    await page.reload();
    await expect(locationSwitch).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText(`Instructions: ${instructions}`)).toBeVisible();

    await locationSwitch.click();
    await expectToast(page, `Local pickup turned off for ${locationName}`);
    await page.reload();
    await expect(locationSwitch).toHaveAttribute("aria-checked", "false");
  } finally {
    // restore the location's original pickup settings (checkout offers pickup from them)
    await page.goto(BASE);
    await page.getByRole("button", { name: `Edit local pickup for ${locationName}`, exact: true }).click();
    dialog = page.getByRole("dialog", { name: `Local pickup at ${locationName}` });
    await dialog.getByRole("checkbox", { name: "This location offers local pickup" }).setChecked(initiallyOn);
    await dialog.getByLabel("Checkout instructions").fill(initialInstructions);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expectToast(page, "Local pickup settings saved");
    await expect(dialog).toHaveCount(0);
  }
  await page.reload();
  await expect(locationSwitch).toHaveAttribute("aria-checked", String(initiallyOn));
  expect(pickupSettings()).toBe(pickupAtStart);

  // ── delete the custom profile; its products fall back to the general profile ──
  await page.goto(profileUrl);
  await page.getByRole("button", { name: "Delete profile" }).click();
  await page.getByRole("alertdialog", { name: `Delete profile ${renamed}?` }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Profile deleted");
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await page.reload();
  await expect(generalLink).toBeVisible();
  await expect(page.getByRole("link", { name: renamed, exact: true })).toHaveCount(0);
  expect(sql(`select count(*) from "ProductVariant" v join "Product" p on p.id = v."productId" where p."storeId" = '${storeId()}' and p.title = '${PRODUCT}' and v."deliveryProfileId" is not null`)).toBe("0");
});

test("shipping settings edge cases: validation, amount limits, cancelled deletes, stale edits, rest of world, fresh lists", async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const profileName = `E2E Edge ${run}`;

  await login(page);
  await page.goto(BASE);
  const generalLink = await ensureGeneralProfile(page);

  // ── create a profile, then come back with the in-app back link (client navigation, no reload) ──
  await page.getByRole("button", { name: "Create custom profile" }).click();
  let dialog = page.getByRole("dialog", { name: "Create custom profile" });
  await dialog.getByLabel("Profile name").fill(profileName);
  await dialog.getByRole("button", { name: "Create profile" }).click();
  await expectToast(page, "Profile created");
  await expect(page).toHaveURL(/\/settings\/shipping\/[0-9a-f-]{36}$/);
  const profileUrl = page.url();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await page.getByRole("link", { name: "Back" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await expect(page.getByRole("link", { name: profileName, exact: true })).toBeVisible();

  // the create form was reset after the create; a duplicate name (other case) is rejected inline + toast
  await page.getByRole("button", { name: "Create custom profile" }).filter({ visible: true }).click();
  dialog = page.getByRole("dialog", { name: "Create custom profile" });
  await expect(dialog.getByLabel("Profile name")).toHaveValue("");
  await dialog.getByLabel("Profile name").fill(profileName.toUpperCase());
  await dialog.getByRole("button", { name: "Create profile" }).click();
  const duplicate = `A profile named "${profileName.toUpperCase()}" already exists`;
  await expectToast(page, duplicate);
  await expect(dialog.getByText(duplicate, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // ── a zone dialog left open when leaving with the browser's back button is closed on coming back ──
  await page.getByRole("link", { name: profileName, exact: true }).click();
  await expect(page).toHaveURL(profileUrl);
  await page.getByRole("button", { name: "Add zone", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Add zone" });
  await dialog.getByLabel("Zone name").fill("Left open");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await page.goForward();
  // a CSS locator: an open modal would hide the page from role queries
  await expect(page.locator("h1").filter({ hasText: profileName, visible: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // ── zone validation (the dialog starts blank), provinces for two countries on one line ──
  await page.getByRole("button", { name: "Add zone", exact: true }).click();
  await expect(dialog.getByLabel("Zone name")).toHaveValue("");
  await dialog.getByRole("button", { name: "Add zone" }).click();
  await expect(dialog.getByText("Zone name can't be blank")).toBeVisible();
  await expect(dialog.getByText("Add at least one country or region")).toBeVisible();
  await dialog.getByLabel("Zone name").fill("Edge zone");
  await dialog.getByLabel("Countries").fill("us:ca,ny, CA:ON");
  await expect(dialog).toContainText("Includes: Canada (ON), United States (CA, NY)");
  await dialog.getByRole("button", { name: "Add zone" }).click();
  await expectToast(page, "Zone added");
  const zone = page.getByRole("region", { name: "Edge zone", exact: true });
  await expect(zone).toContainText("Canada (ON), United States (CA, NY)");

  // ── rate validation: missing bounds, min > max, values too large for the database, then valid ──
  dialog = await openRateDialog(zone, page);
  await dialog.getByLabel("Rate name").fill("Bulky");
  await dialog.getByRole("radio", { name: "Based on order price", exact: true }).check();
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("Enter a minimum, a maximum, or both")).toBeVisible();
  await dialog.getByRole("radio", { name: "Based on item weight", exact: true }).check();
  await dialog.getByLabel("Minimum weight").fill("5000");
  await dialog.getByLabel("Maximum weight").fill("100");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("The minimum can't be more than the maximum")).toBeVisible();
  await dialog.getByLabel("Minimum weight").fill("");
  await dialog.getByLabel("Maximum weight").fill("99999999999");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("Enter weights of 1,000,000,000 g or less")).toBeVisible();
  await dialog.getByLabel("Maximum weight").fill("500");
  await dialog.getByLabel("Price", { exact: true }).fill("30000000");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expect(dialog.getByText("Enter a price of $10,000,000.00 or less")).toBeVisible();
  await dialog.getByLabel("Price", { exact: true }).fill("45");
  await dialog.getByRole("button", { name: "Add rate" }).click();
  await expectToast(page, "Rate added");
  const bulky = zone.getByRole("row", { name: /Bulky/ });
  await expect(bulky).toContainText("Up to 500 g");
  await expect(bulky).toContainText("$45.00");

  // a cancelled delete keeps the rate
  await zone.getByRole("button", { name: "Delete rate Bulky", exact: true }).click();
  const confirmRate = page.getByRole("alertdialog", { name: "Delete rate Bulky?" });
  await confirmRate.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmRate).toHaveCount(0);
  await expect(bulky).toBeVisible();

  // ── switch the zone to rest of world; a second rest-of-world zone is refused by the service ──
  await zone.getByRole("button", { name: "Edit zone Edge zone", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Edit zone" });
  await expect(dialog.getByLabel("Countries")).toHaveValue("CA:ON\nUS:CA,NY");
  await dialog.getByRole("checkbox", { name: "Rest of world" }).check();
  await expect(dialog.getByLabel("Countries")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expectToast(page, "Zone saved");
  await expect(zone).toContainText("Rest of world");

  dialog = await addZone(page, "Second world", "ROW");
  await expectToast(page, `Rest of world is already in the "Edge zone" zone`);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Second world" })).toHaveCount(0);
  // the zone dialog starts blank again after a cancelled attempt
  await page.getByRole("button", { name: "Add zone", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Add zone" });
  await expect(dialog.getByLabel("Zone name")).toHaveValue("");
  await expect(dialog.getByRole("checkbox", { name: "Rest of world" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // ── persisted after a reload ──
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(zone).toContainText("Rest of world");
  await expect(zone.getByRole("row", { name: /Bulky/ })).toContainText("Up to 500 g");
  await expect(zone.getByRole("row", { name: /Bulky/ })).toContainText("$45.00");

  // ── a rate deleted in another tab can't be saved from a dialog opened before: toast, dialog stays ──
  dialog = await openRateDialog(zone, page, "Bulky");
  await expect(dialog.getByLabel("Rate name")).toHaveValue("Bulky");
  const otherTab = await page.context().newPage();
  await otherTab.goto(profileUrl);
  await otherTab.getByRole("region", { name: "Edge zone", exact: true }).getByRole("button", { name: "Delete rate Bulky", exact: true }).click();
  await otherTab.getByRole("alertdialog", { name: "Delete rate Bulky?" }).getByRole("button", { name: "Delete" }).click();
  await expectToast(otherTab, "Rate deleted");
  await otherTab.close();
  await dialog.getByLabel("Price", { exact: true }).fill("50");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expectToast(page, "Rate not found");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(zone.getByRole("row", { name: /Bulky/ })).toHaveCount(0);
  await expect(zone).toContainText("No rates.");

  // ── confirmed zone delete, persisted after a reload ──
  await zone.getByRole("button", { name: "Delete zone Edge zone", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete zone Edge zone?" }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Zone deleted");
  await expect(zone).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(zone).toHaveCount(0);
  await expect(page.getByText(/^No shipping zones\./)).toBeVisible();

  // ── profile delete: cancel first, then confirm; the overview is fresh without a reload ──
  await page.getByRole("button", { name: "Delete profile" }).click();
  const confirmProfile = page.getByRole("alertdialog", { name: `Delete profile ${profileName}?` });
  await confirmProfile.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmProfile).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await page.getByRole("button", { name: "Delete profile" }).click();
  await confirmProfile.getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Profile deleted");
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await expect(generalLink).toBeVisible();
  await expect(page.getByRole("link", { name: profileName, exact: true })).toHaveCount(0);
  await page.reload();
  await expect(generalLink).toBeVisible();
  await expect(page.getByRole("link", { name: profileName, exact: true })).toHaveCount(0);

  // the deleted profile's page (and any unknown id) is not found
  await page.goto(profileUrl);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toHaveCount(0);
});
