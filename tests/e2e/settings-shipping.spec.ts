import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Settings › Shipping and delivery: custom profile lifecycle, zones (countries, provinces,
 * rest of world), rates with price/weight conditions, service validation errors, products in
 * a custom profile, and local pickup per location. Uses the seeded demo store and its seed
 * owner account (local test fixture). Leaves the store as it found it.
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const BASE = "/store/demo/settings/shipping";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/);
}

/** Toasts stack, so a message can be on screen more than once. */
async function expectToast(page: Page, text: string) {
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
}

async function createZone(page: Page, name: string, countries: string | "ROW") {
  await page.getByRole("button", { name: "Create zone", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create zone" });
  await dialog.getByLabel("Zone name").fill(name);
  if (countries === "ROW") await dialog.getByRole("checkbox", { name: "Rest of world" }).check();
  else await dialog.getByLabel("Countries").fill(countries);
  await dialog.getByRole("button", { name: "Create zone" }).click();
  return dialog;
}

async function openRateDialog(zone: Locator, page: Page, rateName?: string) {
  if (rateName) await zone.getByRole("button", { name: `Edit rate ${rateName}`, exact: true }).click();
  else await zone.getByRole("button", { name: /^Add rate to / }).click();
  return page.getByRole("dialog", { name: rateName ? "Edit rate" : "Add rate" });
}

test("shipping settings: custom profile, zones, rates, products and local pickup", async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const profileName = `E2E Oversized ${run}`;

  await login(page);

  // ── overview: the general profile comes first ──
  await page.goto(BASE);
  await expect(page.getByRole("heading", { level: 1, name: "Shipping and delivery" })).toBeVisible();
  const setup = page.getByRole("button", { name: "Set up general profile" });
  const generalLink = page.getByRole("link", { name: "General profile", exact: true });
  await expect(setup.or(generalLink)).toBeVisible();
  if (await setup.isVisible()) {
    // stores seeded before shipping existed get Shopify's default general profile on demand
    await setup.click();
    await expectToast(page, "General profile created");
  }
  await expect(generalLink).toBeVisible();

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
  let dialog = await createZone(page, "Europe", "DE, FR, ZZ");
  await expect(dialog.getByText(`"ZZ" isn't a valid 2-letter country code`)).toBeVisible();
  await dialog.getByLabel("Countries").fill("de, fr");
  await expect(dialog).toContainText("Includes: France, Germany");
  await dialog.getByRole("button", { name: "Create zone" }).click();
  await expectToast(page, "Zone created");
  const europe = page.getByRole("region", { name: "Europe", exact: true });
  await expect(europe).toContainText("France, Germany");

  await createZone(page, "North America", "CA\nUS:CA,NY");
  const northAmerica = page.getByRole("region", { name: "North America", exact: true });
  await expect(northAmerica).toContainText("Canada, United States (CA, NY)");

  await createZone(page, "Everywhere else", "ROW");
  const everywhere = page.getByRole("region", { name: "Everywhere else", exact: true });
  await expect(everywhere).toContainText("Rest of world");

  dialog = await createZone(page, "Germany again", "DE");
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

  // edit a rate: rename, reprice, keep its price condition
  dialog = await openRateDialog(europe, page, "Standard");
  await expect(dialog.getByLabel("Maximum order price")).toHaveValue("49.99");
  await dialog.getByLabel("Rate name").fill("Standard shipping");
  await dialog.getByLabel("Price", { exact: true }).fill("14");
  await dialog.getByRole("button", { name: "Save rate" }).click();
  await expectToast(page, "Rate updated");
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
  await dialog.getByRole("button", { name: "Save zone" }).click();
  await expectToast(page, "Zone updated");
  await expect(europe).toContainText("France, Germany, Italy");

  // delete a zone
  await everywhere.getByRole("button", { name: "Delete zone Everywhere else", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete zone Everywhere else?" }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Zone deleted");
  await expect(everywhere).toHaveCount(0);

  // ── products in the custom profile ──
  await page.getByRole("button", { name: "Add products" }).click();
  const picker = page.getByRole("dialog", { name: "Add products" });
  const firstProduct = picker.getByRole("checkbox").first();
  await expect(firstProduct).toBeVisible();
  const productTitle = (await firstProduct.getAttribute("aria-label")) ?? "";
  expect(productTitle).not.toBe("");
  await firstProduct.check();
  await picker.getByRole("button", { name: "Done" }).click();
  await expectToast(page, "Products updated");
  await expect(page.getByRole("button", { name: `Remove ${productTitle}`, exact: true })).toBeVisible();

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
  await expect(page.getByRole("button", { name: `Remove ${productTitle}`, exact: true })).toBeVisible();

  // rename through "Edit profile"
  const renamed = `${profileName} Renamed`;
  await page.getByRole("button", { name: "Edit profile" }).click();
  dialog = page.getByRole("dialog", { name: "Edit profile" });
  await dialog.getByLabel("Profile name").fill(renamed);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expectToast(page, "Profile updated");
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
  const instructions = `Ring the bell at the back door ${run}`;

  await page.getByRole("button", { name: `Edit local pickup for ${locationName}`, exact: true }).click();
  dialog = page.getByRole("dialog", { name: `Local pickup at ${locationName}` });
  const initialInstructions = await dialog.getByLabel("Checkout instructions").inputValue();
  await dialog.getByRole("checkbox", { name: "This location offers local pickup" }).check();
  await dialog.getByLabel("Checkout instructions").fill(instructions);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expectToast(page, "Local pickup settings saved");
  await page.reload();
  await expect(page.getByRole("switch", { name: `Local pickup at ${locationName}`, exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText(`Instructions: ${instructions}`)).toBeVisible();

  await page.getByRole("switch", { name: `Local pickup at ${locationName}`, exact: true }).click();
  await expectToast(page, `Local pickup turned off for ${locationName}`);
  await page.reload();
  await expect(page.getByRole("switch", { name: `Local pickup at ${locationName}`, exact: true })).toHaveAttribute("aria-checked", "false");

  // restore the location's original pickup settings
  await page.getByRole("button", { name: `Edit local pickup for ${locationName}`, exact: true }).click();
  dialog = page.getByRole("dialog", { name: `Local pickup at ${locationName}` });
  await expect(dialog.getByLabel("Checkout instructions")).toHaveValue(instructions);
  await dialog.getByRole("checkbox", { name: "This location offers local pickup" }).setChecked(initiallyOn);
  await dialog.getByLabel("Checkout instructions").fill(initialInstructions);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expectToast(page, "Local pickup settings saved");
  await expect(dialog).toHaveCount(0);

  // ── delete the custom profile; its products fall back to the general profile ──
  await page.goto(profileUrl);
  await page.getByRole("button", { name: "Delete profile" }).click();
  await page.getByRole("alertdialog", { name: `Delete profile ${renamed}?` }).getByRole("button", { name: "Delete" }).click();
  await expectToast(page, "Profile deleted");
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await page.reload();
  await expect(generalLink).toBeVisible();
  await expect(page.getByRole("link", { name: renamed, exact: true })).toHaveCount(0);
});

test("shipping settings edge cases: validation, amount limits, cancelled deletes, rest of world, fresh lists", async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const profileName = `E2E Edge ${run}`;
  const toast = (text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();

  await login(page);
  await page.goto(BASE);
  const generalLink = page.getByRole("link", { name: "General profile", exact: true });
  const setup = page.getByRole("button", { name: "Set up general profile" });
  await expect(setup.or(generalLink)).toBeVisible();
  if (await setup.isVisible()) {
    await setup.click();
    await expectToast(page, "General profile created");
  }
  await expect(generalLink).toBeVisible();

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
  await expect(toast(duplicate)).toBeVisible();
  await expect(dialog.getByText(duplicate, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // ── zone validation, provinces for two countries on one line ──
  await page.goto(profileUrl);
  await page.getByRole("button", { name: "Create zone", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Create zone" });
  await dialog.getByRole("button", { name: "Create zone" }).click();
  await expect(dialog.getByText("Zone name can't be blank")).toBeVisible();
  await expect(dialog.getByText("Add at least one country or region")).toBeVisible();
  await dialog.getByLabel("Zone name").fill("Edge zone");
  await dialog.getByLabel("Countries").fill("us:ca,ny, CA:ON");
  await expect(dialog).toContainText("Includes: Canada (ON), United States (CA, NY)");
  await dialog.getByRole("button", { name: "Create zone" }).click();
  await expectToast(page, "Zone created");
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
  await dialog.getByRole("button", { name: "Save zone" }).click();
  await expectToast(page, "Zone updated");
  await expect(zone).toContainText("Rest of world");

  dialog = await createZone(page, "Second world", "ROW");
  await expect(toast(`Rest of world is already in the "Edge zone" zone`)).toBeVisible();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Second world" })).toHaveCount(0);
  // the zone dialog starts blank again after a cancelled attempt
  await page.getByRole("button", { name: "Create zone", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Create zone" });
  await expect(dialog.getByLabel("Zone name")).toHaveValue("");
  await expect(dialog.getByRole("checkbox", { name: "Rest of world" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // ── persisted after a reload ──
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: profileName })).toBeVisible();
  await expect(zone).toContainText("Rest of world");
  await expect(zone.getByRole("row", { name: /Bulky/ })).toContainText("Up to 500 g");
  await expect(zone.getByRole("row", { name: /Bulky/ })).toContainText("$45.00");

  // ── confirmed zone delete (with its rates), persisted after a reload ──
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
