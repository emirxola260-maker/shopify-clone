import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { APP_URL } from "./urls";
import {
  CUSTOMER_ACCOUNTS_OPTIONS,
  DEFAULT_CHECKOUT_SETTINGS,
  FIELD_REQUIREMENT_OPTIONS,
  NAME_REQUIREMENT_OPTIONS,
  normalizeAbandonedCheckoutDelay,
  readCheckoutSettings,
  type CheckoutSettingsForm,
} from "../../src/lib/schemas/checkout-settings";

/**
 * Settings › Checkout: edit every setting, validate staff recipient emails, add and remove
 * recipients, failed saves (network, ended session), and persistence across reloads. Uses the
 * seeded demo store and its seed owner account (local test fixture).
 *
 * Other suites check out against the same demo store, so this file snapshots the store's checkout
 * settings before it runs, puts them back through the page at the end of each test, and restores
 * the exact stored values after every test (also when a test fails).
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const SETTINGS_URL = `${APP_URL}/store/demo/settings/checkout`;
const SETTINGS_PATH = new URL(SETTINGS_URL).pathname;

// ── shared-store snapshot (test setup only) ──

type StoredCheckout = { checkoutSettings: unknown; abandonedCheckoutEmailEnabled: boolean; abandonedCheckoutDelayMinutes: number; customerAccounts: string };
const DEMO_STORE_ID = `(select id from organization where slug = 'demo')`;

async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

async function readStored(): Promise<StoredCheckout> {
  const [row] = await sql<StoredCheckout>(
    `select "checkoutSettings", "abandonedCheckoutEmailEnabled", "abandonedCheckoutDelayMinutes", "customerAccounts"::text as "customerAccounts" from "Store" where id = ${DEMO_STORE_ID}`,
  );
  if (!row) throw new Error("The demo store is missing: run the seed first");
  return row;
}

async function writeStored(s: StoredCheckout) {
  await sql(
    `update "Store" set "checkoutSettings" = $1::jsonb, "abandonedCheckoutEmailEnabled" = $2, "abandonedCheckoutDelayMinutes" = $3, "customerAccounts" = $4::"CustomerAccountsSetting" where id = ${DEMO_STORE_ID}`,
    [JSON.stringify(s.checkoutSettings ?? {}), s.abandonedCheckoutEmailEnabled, s.abandonedCheckoutDelayMinutes, s.customerAccounts],
  );
}

/** What the settings page shows for a stored row. */
const formOf = (s: StoredCheckout): CheckoutSettingsForm => ({
  ...readCheckoutSettings(s.checkoutSettings),
  abandonedCheckoutEmailEnabled: s.abandonedCheckoutEmailEnabled,
  abandonedCheckoutDelayMinutes: normalizeAbandonedCheckoutDelay(s.abandonedCheckoutDelayMinutes),
  customerAccounts: s.customerAccounts as CheckoutSettingsForm["customerAccounts"],
});

const DEFAULTS: CheckoutSettingsForm = {
  ...DEFAULT_CHECKOUT_SETTINGS,
  staffNotificationEmails: [],
  abandonedCheckoutEmailEnabled: true,
  abandonedCheckoutDelayMinutes: 600,
  customerAccounts: "OPTIONAL",
};

let before: StoredCheckout | undefined;
test.beforeAll(async () => {
  before = await readStored();
});
// runs even when a test fails, so a broken run can't leave the shared store changed
test.afterEach(async () => {
  if (before) await writeStored(before);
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

const group = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const radio = (page: Page, groupName: string, option: string) => group(page, groupName).getByRole("radio", { name: option, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });
const saveButton = (page: Page) => saveBar(page).getByRole("button", { name: "Save", exact: true });
const discardButton = (page: Page) => saveBar(page).getByRole("button", { name: "Discard", exact: true });
const abandonedSwitch = (page: Page) => page.getByRole("switch", { name: "Send abandoned checkout emails", exact: true });
const delaySelect = (page: Page) => page.getByLabel("Send after", { exact: true });
const recipientInput = (page: Page) => page.getByLabel("Recipient email", { exact: true });
const addRecipient = (page: Page) => page.getByRole("button", { name: "Add recipient", exact: true });
const recipientList = (page: Page) => page.getByRole("list", { name: "Staff notification recipients" });
const labelOf = <T extends string>(options: readonly { value: T; label: string }[], value: T) => options.find((o) => o.value === value)!.label;

async function openSettings(page: Page) {
  await page.goto(SETTINGS_URL);
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(group(page, "Company name")).toBeVisible();
}

async function save(page: Page) {
  await saveButton(page).click();
  await expect(page.getByText("Checkout settings saved").first()).toBeVisible();
  await expect(saveBar(page)).toHaveCount(0);
}

/** Set every control to `s` through the page and save if anything changed. */
async function applySettings(page: Page, s: CheckoutSettingsForm) {
  await radio(page, "Full name", labelOf(NAME_REQUIREMENT_OPTIONS, s.nameRequirement)).check();
  await radio(page, "Company name", labelOf(FIELD_REQUIREMENT_OPTIONS, s.company)).check();
  await radio(page, "Address line 2", labelOf(FIELD_REQUIREMENT_OPTIONS, s.address2)).check();
  await radio(page, "Shipping address phone number", labelOf(FIELD_REQUIREMENT_OPTIONS, s.phone)).check();
  await checkbox(page, "Show a sign-up option at checkout").setChecked(s.marketingSignupEnabled);
  // preselecting is locked (and cleared) while the sign-up option is hidden
  if (s.marketingSignupEnabled) await checkbox(page, "Preselect the sign-up option").setChecked(s.marketingConsentPrechecked);
  await checkbox(page, "Hold fulfillment for orders with manual payment until paid").setChecked(s.holdUnpaidFulfillment);
  const removeButtons = recipientList(page).getByRole("button");
  while ((await removeButtons.count()) > 0) await removeButtons.first().click();
  for (const email of s.staffNotificationEmails) {
    await recipientInput(page).fill(email);
    await recipientInput(page).press("Enter");
  }
  // the delay can only be picked while the emails are on
  await abandonedSwitch(page).setChecked(true);
  await delaySelect(page).selectOption(String(s.abandonedCheckoutDelayMinutes));
  await abandonedSwitch(page).setChecked(s.abandonedCheckoutEmailEnabled);
  await radio(page, "Customer accounts", labelOf(CUSTOMER_ACCOUNTS_OPTIONS, s.customerAccounts)).check();
  if (await saveBar(page).isVisible()) await save(page);
}

async function expectSettings(page: Page, s: CheckoutSettingsForm) {
  await expect(radio(page, "Full name", labelOf(NAME_REQUIREMENT_OPTIONS, s.nameRequirement))).toBeChecked();
  await expect(radio(page, "Company name", labelOf(FIELD_REQUIREMENT_OPTIONS, s.company))).toBeChecked();
  await expect(radio(page, "Address line 2", labelOf(FIELD_REQUIREMENT_OPTIONS, s.address2))).toBeChecked();
  await expect(radio(page, "Shipping address phone number", labelOf(FIELD_REQUIREMENT_OPTIONS, s.phone))).toBeChecked();
  await expect(checkbox(page, "Show a sign-up option at checkout")).toBeChecked({ checked: s.marketingSignupEnabled });
  await expect(checkbox(page, "Preselect the sign-up option")).toBeChecked({ checked: s.marketingConsentPrechecked });
  await expect(checkbox(page, "Hold fulfillment for orders with manual payment until paid")).toBeChecked({ checked: s.holdUnpaidFulfillment });
  if (s.staffNotificationEmails.length > 0) {
    await expect(recipientList(page).getByRole("listitem")).toHaveText(s.staffNotificationEmails);
  } else {
    await expect(recipientList(page)).toHaveCount(0);
    await expect(page.getByText(`With no recipients, new order emails go to ${OWNER.email}.`)).toBeVisible();
  }
  await expect(abandonedSwitch(page)).toBeChecked({ checked: s.abandonedCheckoutEmailEnabled });
  await expect(delaySelect(page)).toHaveValue(String(s.abandonedCheckoutDelayMinutes));
  await expect(delaySelect(page)).toBeEnabled({ enabled: s.abandonedCheckoutEmailEnabled });
  await expect(radio(page, "Customer accounts", labelOf(CUSTOMER_ACCOUNTS_OPTIONS, s.customerAccounts))).toBeChecked();
}

/** Put back what the store had before this file ran, through the page (so caches are invalidated too). */
async function restoreThroughPage(page: Page) {
  if (!before) throw new Error("No snapshot of the checkout settings was taken");
  const original = formOf(before);
  await applySettings(page, original);
  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expectSettings(page, original);
}

test("settings › checkout: edit, validate, add and remove recipients, persist across reloads", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const ops = `ops-${run}@example.com`;
  const lead = `Lead-${run}@Example.com`;

  await login(page);
  await openSettings(page);
  await applySettings(page, DEFAULTS);
  await expectSettings(page, DEFAULTS);

  // fixed contact method
  await expect(page.getByText("Checking out with a phone number isn't available.")).toBeVisible();

  // dirty tracking + discard
  await radio(page, "Company name", "Required").check();
  await expect(saveBar(page)).toBeVisible();
  await discardButton(page).click();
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

  // a non-default that keeps guest checkout working for suites running at the same time
  await radio(page, "Customer accounts", "Don't use accounts").check();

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
  await expect(radio(page, "Customer accounts", "Don't use accounts")).toBeChecked();

  // ── delete a recipient, turn abandoned emails back on, and undo the settings that change how
  //    orders are placed right away (other suites place orders in this store) ──
  await recipientList(page).getByRole("button", { name: `Remove ${ops}`, exact: true }).click();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([lead.toLowerCase()]);
  await abandonedSwitch(page).click();
  await delaySelect(page).selectOption({ label: "1 hour" });
  await checkbox(page, "Hold fulfillment for orders with manual payment until paid").uncheck();
  await radio(page, "Shipping address phone number", "Optional").check();
  await radio(page, "Customer accounts", "Accounts are optional").check();
  await save(page);

  await page.reload();
  await expect(group(page, "Company name")).toBeVisible();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([lead.toLowerCase()]);
  await expect(page.getByText(ops)).toHaveCount(0);
  await expect(abandonedSwitch(page)).toBeChecked();
  await expect(delaySelect(page)).toHaveValue("60");
  await expect(checkbox(page, "Hold fulfillment for orders with manual payment until paid")).not.toBeChecked();
  await expect(radio(page, "Shipping address phone number", "Optional")).toBeChecked();
  await expect(radio(page, "Customer accounts", "Accounts are optional")).toBeChecked();
  await expect(radio(page, "Company name", "Required")).toBeChecked();

  await restoreThroughPage(page);
});

test("settings › checkout: pending recipient email, discard, recipient limit, failed saves", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const pending = `pending-${run}@example.com`;

  await login(page);
  await openSettings(page);
  await applySettings(page, DEFAULTS);

  // text in the recipient box is an unsaved change; Discard clears it together with its error
  await recipientInput(page).fill("not-an-email");
  await expect(saveBar(page)).toBeVisible();
  await addRecipient(page).click();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await discardButton(page).click();
  await expect(recipientInput(page)).toHaveValue("");
  await expect(page.getByText("Enter a valid email address")).toHaveCount(0);
  await expect(recipientInput(page)).not.toHaveAttribute("aria-invalid", "true");
  await expect(saveBar(page)).toHaveCount(0);

  // validation error path: Save with an invalid email still in the box is blocked and writes nothing
  await recipientInput(page).fill("still-not-an-email");
  await saveButton(page).click();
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
  await discardButton(page).click();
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
  await discardButton(page).click();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);
  await expect(recipientInput(page)).toBeEnabled();

  // the request never reaches the server (offline): Save says so and keeps the page and the edits
  await radio(page, "Company name", "Required").check();
  const offline = (url: URL) => url.pathname === SETTINGS_PATH;
  await page.route(offline, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  await saveButton(page).click();
  await expect(page.getByText("Checkout settings couldn't be saved. Check your connection and try again.").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(radio(page, "Company name", "Required")).toBeChecked();
  await expect(saveBar(page)).toBeVisible();
  await expect(saveButton(page)).toBeEnabled();
  await page.unroute(offline);

  // an ended session: Save explains why it failed and keeps the page and the unsaved edits
  await page.context().clearCookies();
  await saveButton(page).click();
  await expect(page.getByText("Your session has ended. Log in again to save your changes.").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(radio(page, "Company name", "Required")).toBeChecked();
  await expect(saveBar(page)).toBeVisible();
  await discardButton(page).click();

  // nothing from the failed saves reached the database
  await login(page);
  await openSettings(page);
  await expect(radio(page, "Company name", "Hidden")).toBeChecked();
  await expect(recipientList(page).getByRole("listitem")).toHaveText([pending]);

  await restoreThroughPage(page);
});
