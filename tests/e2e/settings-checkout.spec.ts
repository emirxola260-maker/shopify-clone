import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Checkout: edit every setting, validate staff recipient emails, add and remove
 * recipients, and confirm everything persists across reloads. Uses the seeded demo store and
 * its seed owner account (local test fixture). The test normalizes the page to the defaults
 * first and restores them at the end, so it is repeatable and leaves the store as it found it.
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const URL = "/store/demo/settings/checkout";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/);
}

const group = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const radio = (page: Page, groupName: string, option: string) => group(page, groupName).getByRole("radio", { name: option, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });
const abandonedSwitch = (page: Page) => page.getByRole("switch", { name: "Send abandoned checkout emails", exact: true });
const delaySelect = (page: Page) => page.getByLabel("Send after", { exact: true });
const recipientInput = (page: Page) => page.getByLabel("Recipient email", { exact: true });
const addRecipient = (page: Page) => page.getByRole("button", { name: "Add recipient", exact: true });
const recipientList = (page: Page) => page.getByRole("list", { name: "Staff notification recipients" });

async function openSettings(page: Page) {
  await page.goto(URL);
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(group(page, "Company name")).toBeVisible();
}

async function save(page: Page) {
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Checkout settings saved").first()).toBeVisible();
  await expect(saveBar(page)).toHaveCount(0);
}

/** Put every control back to its default value and save if anything changed. */
async function applyDefaults(page: Page) {
  await radio(page, "Full name", "Require last name only").check();
  await radio(page, "Company name", "Hidden").check();
  await radio(page, "Address line 2", "Optional").check();
  await radio(page, "Shipping address phone number", "Optional").check();
  await checkbox(page, "Show a sign-up option at checkout").setChecked(true);
  await checkbox(page, "Preselect the sign-up option").setChecked(false);
  await checkbox(page, "Hold fulfillment for orders with manual payment until paid").setChecked(false);
  const removeButtons = recipientList(page).getByRole("button");
  while ((await removeButtons.count()) > 0) await removeButtons.first().click();
  await abandonedSwitch(page).setChecked(true);
  await delaySelect(page).selectOption("600");
  await radio(page, "Customer accounts", "Accounts are optional").check();
  if (await saveBar(page).isVisible()) await save(page);
}

async function expectDefaults(page: Page) {
  await expect(radio(page, "Full name", "Require last name only")).toBeChecked();
  await expect(radio(page, "Company name", "Hidden")).toBeChecked();
  await expect(radio(page, "Address line 2", "Optional")).toBeChecked();
  await expect(radio(page, "Shipping address phone number", "Optional")).toBeChecked();
  await expect(checkbox(page, "Show a sign-up option at checkout")).toBeChecked();
  await expect(checkbox(page, "Preselect the sign-up option")).not.toBeChecked();
  await expect(checkbox(page, "Hold fulfillment for orders with manual payment until paid")).not.toBeChecked();
  await expect(recipientList(page)).toHaveCount(0);
  await expect(page.getByText("With no recipients, new order emails go to owner@example.com.")).toBeVisible();
  await expect(abandonedSwitch(page)).toBeChecked();
  await expect(delaySelect(page)).toHaveValue("600");
  await expect(delaySelect(page)).toBeEnabled();
  await expect(radio(page, "Customer accounts", "Accounts are optional")).toBeChecked();
}

test("settings › checkout: edit, validate, add and remove recipients, persist across reloads", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const ops = `ops-${run}@example.com`;
  const lead = `Lead-${run}@Example.com`;

  await login(page);
  await openSettings(page);
  await applyDefaults(page);

  // fixed contact method
  await expect(page.getByText("Checking out with a phone number isn't available.")).toBeVisible();

  // dirty tracking + discard
  await radio(page, "Company name", "Required").check();
  await expect(saveBar(page)).toBeVisible();
  await saveBar(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(radio(page, "Company name", "Hidden")).toBeChecked();
  await expect(saveBar(page)).toHaveCount(0);

  // ── edit every setting ──
  await radio(page, "Full name", "Require first and last name").check();
  await radio(page, "Company name", "Required").check();
  await radio(page, "Address line 2", "Hidden").check();
  await radio(page, "Shipping address phone number", "Required").check();

  await checkbox(page, "Preselect the sign-up option").check();
  await checkbox(page, "Show a sign-up option at checkout").uncheck();
  // hiding the sign-up option clears and locks the preselect option
  await expect(checkbox(page, "Preselect the sign-up option")).toBeDisabled();
  await expect(checkbox(page, "Preselect the sign-up option")).not.toBeChecked();
  await checkbox(page, "Hold fulfillment for orders with manual payment until paid").check();

  // recipient validation errors
  await recipientInput(page).fill("not-an-email");
  await addRecipient(page).click();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await expect(recipientInput(page)).toHaveAttribute("aria-invalid", "true");
  await expect(recipientList(page)).toHaveCount(0);

  // add two recipients (button and Enter); the second is stored lower-cased
  await recipientInput(page).fill(ops);
  await addRecipient(page).click();
  await expect(page.getByText("Enter a valid email address")).toHaveCount(0);
  await recipientInput(page).fill(lead);
  await recipientInput(page).press("Enter");
  await expect(recipientList(page).getByRole("listitem")).toHaveCount(2);
  await expect(recipientInput(page)).toHaveValue("");

  // duplicates are rejected case-insensitively
  await recipientInput(page).fill(ops.toUpperCase());
  await addRecipient(page).click();
  await expect(page.getByText("This email is already a recipient")).toBeVisible();
  await recipientInput(page).fill("");

  // abandoned checkouts: pick a delay, then turn the emails off (the delay locks but is kept)
  await delaySelect(page).selectOption({ label: "24 hours" });
  await abandonedSwitch(page).click();
  await expect(abandonedSwitch(page)).not.toBeChecked();
  await expect(delaySelect(page)).toBeDisabled();

  await radio(page, "Customer accounts", "Accounts are required").check();

  await save(page);

  // ── persisted after a reload ──
  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expect(radio(page, "Full name", "Require first and last name")).toBeChecked();
  await expect(radio(page, "Company name", "Required")).toBeChecked();
  await expect(radio(page, "Address line 2", "Hidden")).toBeChecked();
  await expect(radio(page, "Shipping address phone number", "Required")).toBeChecked();
  await expect(checkbox(page, "Show a sign-up option at checkout")).not.toBeChecked();
  await expect(checkbox(page, "Preselect the sign-up option")).not.toBeChecked();
  await expect(checkbox(page, "Preselect the sign-up option")).toBeDisabled();
  await expect(checkbox(page, "Hold fulfillment for orders with manual payment until paid")).toBeChecked();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([ops, lead.toLowerCase()]);
  await expect(abandonedSwitch(page)).not.toBeChecked();
  await expect(delaySelect(page)).toHaveValue("1440");
  await expect(radio(page, "Customer accounts", "Accounts are required")).toBeChecked();

  // ── delete a recipient and turn abandoned emails back on ──
  await recipientList(page).getByRole("button", { name: `Remove ${ops}`, exact: true }).click();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([lead.toLowerCase()]);
  await abandonedSwitch(page).click();
  await delaySelect(page).selectOption({ label: "1 hour" });
  await save(page);

  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([lead.toLowerCase()]);
  await expect(page.getByText(ops)).toHaveCount(0);
  await expect(abandonedSwitch(page)).toBeChecked();
  await expect(delaySelect(page)).toHaveValue("60");
  await expect(radio(page, "Company name", "Required")).toBeChecked();

  // ── restore the defaults so other suites see an untouched store ──
  await applyDefaults(page);
  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expectDefaults(page);
});

test("settings › checkout: pending recipient email, discard, recipient limit and an ended session", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const pending = `pending-${run}@example.com`;
  const discardButton = () => saveBar(page).getByRole("button", { name: "Discard", exact: true });

  await login(page);
  await openSettings(page);
  await applyDefaults(page);

  // text in the recipient box is an unsaved change; Discard clears it together with its error
  await recipientInput(page).fill("not-an-email");
  await expect(saveBar(page)).toBeVisible();
  await addRecipient(page).click();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await discardButton().click();
  await expect(recipientInput(page)).toHaveValue("");
  await expect(page.getByText("Enter a valid email address")).toHaveCount(0);
  await expect(recipientInput(page)).not.toHaveAttribute("aria-invalid", "true");
  await expect(saveBar(page)).toHaveCount(0);

  // validation error path: Save with an invalid email still in the box is blocked and writes nothing
  await recipientInput(page).fill("still-not-an-email");
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Fix the recipient email before saving").first()).toBeVisible();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await expect(recipientInput(page)).toBeFocused();
  await expect(recipientInput(page)).toHaveAttribute("aria-invalid", "true");
  await expect(saveBar(page)).toBeVisible();
  await expect(recipientList(page)).toHaveCount(0);

  // a valid email typed but never added with the button is saved with the form, not dropped
  await recipientInput(page).fill(pending);
  await save(page);
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);
  await expect(recipientInput(page)).toHaveValue("");
  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);

  // removing a recipient stays an unsaved change until Save, so Discard brings it back
  await recipientList(page).getByRole("button", { name: `Remove ${pending}`, exact: true }).click();
  await expect(recipientList(page)).toHaveCount(0);
  await expect(saveBar(page)).toBeVisible();
  await discardButton().click();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);

  // the 20th recipient locks the box
  for (let i = 2; i <= 20; i++) {
    await recipientInput(page).fill(`limit-${i}-${run}@example.com`);
    await recipientInput(page).press("Enter");
  }
  await expect(recipientList(page).getByRole("listitem")).toHaveCount(20);
  await expect(recipientInput(page)).toBeDisabled();
  await expect(addRecipient(page)).toBeDisabled();
  await expect(page.getByText("You've reached the limit of 20 recipients.")).toBeVisible();
  await discardButton().click();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);
  await expect(recipientInput(page)).toBeEnabled();

  // an ended session: Save explains why it failed and keeps the page and the unsaved edits
  await radio(page, "Company name", "Required").check();
  await page.context().clearCookies();
  await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your session has ended. Log in again to save your changes.").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(radio(page, "Company name", "Required")).toBeChecked();
  await expect(saveBar(page)).toBeVisible();
  await discardButton().click();

  // nothing from the failed save reached the database
  await login(page);
  await openSettings(page);
  await expect(radio(page, "Company name", "Hidden")).toBeChecked();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);

  // restore the defaults so other suites see an untouched store
  await applyDefaults(page);
  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expectDefaults(page);
});
