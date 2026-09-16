import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_URL } from "./urls";

/**
 * Settings › Payments: the Stripe card explains setup (or shows its controls when keys are
 * present), and manual payment methods can be created, validated, edited, deactivated,
 * re-activated and deleted, with every change surviving a reload. Error paths: blank names,
 * and saving a method that another tab deleted in the meantime.
 * Uses the seeded demo store and its seed owner account (local test fixture). Other suites check
 * out with the seeded "Cash on Delivery (COD)" method, so it is never touched and must still be
 * active afterwards; every method this spec creates has an "E2E …" name (or is the Money Order
 * preset it added) and is removed again, even when a test fails half way.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const PAYMENTS = "/store/demo/settings/payments";
const COD = "Cash on Delivery (COD)";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);
const codEnabled = () => sql(`select enabled from "PaymentProvider" where "storeId" = '${storeId()}' and name = '${COD}'`);

const moneyOrderIds = () => sql(`select id from "PaymentProvider" where "storeId" = '${storeId()}' and name = 'Money Order'`).split("\n").filter(Boolean);

let codAtStart = "";
/** Money Order rows that existed before a test added the preset (null: no test added it). */
let moneyOrderBefore: string[] | null = null;

test.beforeAll(() => {
  codAtStart = codEnabled();
});

test.afterAll(() => {
  const store = storeId();
  // safety net for a test that failed half way: remove only what this spec adds
  sql(`delete from "PaymentProvider" where "storeId" = '${store}' and kind = 'MANUAL' and name like 'E2E %'`);
  if (moneyOrderBefore) {
    for (const id of moneyOrderIds().filter((id) => !moneyOrderBefore!.includes(id))) sql(`delete from "PaymentProvider" where id = '${id}' and "storeId" = '${store}'`);
  }
  // the method other suites pay with is exactly as it was
  expect(codEnabled()).toBe(codAtStart);
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const card = (page: Page, title: string) => page.locator("section").filter({ visible: true, has: page.getByRole("heading", { name: title, exact: true }) });
const manualCard = (page: Page) => card(page, "Manual payment methods");
const rowFor = (page: Page, name: string): Locator => manualCard(page).getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });

async function openRowMenu(page: Page, name: string, item: string) {
  await rowFor(page, name).getByRole("button", { name: `More actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

async function deleteMethod(page: Page, name: string) {
  await openRowMenu(page, name, "Delete");
  const confirm = page.getByRole("alertdialog", { name: `Delete ${name}?` });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(rowFor(page, name)).toHaveCount(0);
}

test("settings › payments: Stripe card explains setup, or shows its controls when keys are present", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_URL });
  await login(page);
  await page.goto(PAYMENTS);
  const stripe = card(page, "Credit card payments (Stripe)");
  await expect(stripe).toBeVisible();
  if (await stripe.getByText("Not set up", { exact: true }).isVisible()) {
    for (const envVar of ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET"]) {
      await expect(stripe.getByText(envVar, { exact: true }).first()).toBeVisible();
    }
    const webhookUrl = `${APP_URL}/api/stripe/webhook`;
    await expect(stripe.getByText(webhookUrl, { exact: true })).toBeVisible();
    await expect(stripe.getByRole("switch")).toHaveCount(0);
    // the copy button puts the full endpoint URL on the clipboard
    await stripe.getByRole("button", { name: "Copy webhook URL" }).click();
    await expect(page.getByText("Webhook URL copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(webhookUrl);
  } else {
    await expect(stripe.getByText(/^(Test mode|Live)$/)).toBeVisible();
    await expect(stripe.getByRole("switch", { name: "Accept credit card payments" })).toBeVisible();
    await expect(stripe.getByRole("radio", { name: /^Automatically at checkout/ })).toBeVisible();
    await expect(stripe.getByRole("radio", { name: /^Manually/ })).toBeVisible();
  }
});

test("settings › payments: manual payment methods end to end", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const name = `E2E Voucher ${run}`;
  const renamed = `E2E Voucher ${run} v2`;

  await login(page);
  await page.goto(PAYMENTS);
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();

  // ── validation: a manual method needs a name ──
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  await page.getByRole("menuitem", { name: "Create custom payment method" }).click();
  const create = page.getByRole("dialog", { name: "Create custom payment method" });
  await expect(create).toBeVisible();
  await expect(create.getByRole("switch", { name: "Enabled" })).toBeChecked();
  await create.getByRole("button", { name: "Save", exact: true }).click();
  await expect(create.getByText("Name can't be blank")).toBeVisible();
  await expect(create).toBeVisible();

  // ── create ──
  await create.getByLabel("Name", { exact: true }).fill(name);
  await create.getByLabel("Additional details").fill("Pay with a store voucher code.");
  await create.getByLabel("Payment instructions").fill("Email your voucher code to billing@example.com.");
  await create.getByRole("button", { name: "Save", exact: true }).click();
  await expect(create).toBeHidden();
  await expect(page.getByText("Payment method added")).toBeVisible();
  await expect(rowFor(page, name).getByText("Active", { exact: true })).toBeVisible();

  await page.reload();
  await expect(rowFor(page, name).getByText("Active", { exact: true })).toBeVisible();
  await expect(rowFor(page, name)).toContainText("Pay with a store voucher code.");

  // ── edit: rename, change instructions, disable ──
  await rowFor(page, name).getByRole("button", { name: `Edit ${name}` }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${name}` });
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(edit.getByLabel("Payment instructions")).toHaveValue("Email your voucher code to billing@example.com.");
  await edit.getByLabel("Name", { exact: true }).fill(renamed);
  await edit.getByLabel("Payment instructions").fill("Include your order number with the voucher code.");
  await edit.getByRole("switch", { name: "Enabled" }).click();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(rowFor(page, renamed).getByText("Inactive", { exact: true })).toBeVisible();

  await page.reload();
  await expect(rowFor(page, name)).toHaveCount(0);
  await expect(rowFor(page, renamed).getByText("Inactive", { exact: true })).toBeVisible();
  await rowFor(page, renamed).getByRole("button", { name: `Edit ${renamed}` }).click();
  const reopened = page.getByRole("dialog", { name: `Edit ${renamed}` });
  await expect(reopened.getByLabel("Additional details")).toHaveValue("Pay with a store voucher code.");
  await expect(reopened.getByLabel("Payment instructions")).toHaveValue("Include your order number with the voucher code.");
  await expect(reopened.getByRole("switch", { name: "Enabled" })).not.toBeChecked();
  await reopened.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(reopened).toBeHidden();

  // ── activate (no confirm), then deactivate (with confirm) ──
  await openRowMenu(page, renamed, "Activate");
  await expect(rowFor(page, renamed).getByText("Active", { exact: true })).toBeVisible();
  await openRowMenu(page, renamed, "Deactivate");
  const deactivate = page.getByRole("alertdialog", { name: `Deactivate ${renamed}?` });
  await deactivate.getByRole("button", { name: "Deactivate", exact: true }).click();
  await expect(deactivate).toBeHidden();
  await expect(rowFor(page, renamed).getByText("Inactive", { exact: true })).toBeVisible();
  await page.reload();
  await expect(rowFor(page, renamed).getByText("Inactive", { exact: true })).toBeVisible();

  // ── delete: cancelling keeps it, confirming removes it ──
  await openRowMenu(page, renamed, "Delete");
  const cancelDelete = page.getByRole("alertdialog", { name: `Delete ${renamed}?` });
  await cancelDelete.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(cancelDelete).toBeHidden();
  await expect(rowFor(page, renamed)).toHaveCount(1);
  await deleteMethod(page, renamed);
  await page.reload();
  await expect(manualCard(page)).toBeVisible();
  await expect(rowFor(page, renamed)).toHaveCount(0);

  // ── preset: Money Order is prefilled; once added it can't be added twice ──
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  const moneyOrderItem = page.getByRole("menuitem", { name: /^Money Order/ });
  if (await rowFor(page, "Money Order").count()) {
    // left over from elsewhere: don't touch it, just check the menu knows it's added
    await expect(moneyOrderItem).toBeDisabled();
    await page.keyboard.press("Escape");
    return;
  }
  moneyOrderBefore = moneyOrderIds();
  await moneyOrderItem.click();
  const preset = page.getByRole("dialog", { name: "Set up Money Order" });
  await expect(preset.getByLabel("Name", { exact: true })).toHaveValue("Money Order");
  await expect(preset.getByLabel("Payment instructions")).toHaveValue("Send a money order for the order total.");
  await preset.getByRole("button", { name: "Save", exact: true }).click();
  await expect(preset).toBeHidden();
  await page.reload();
  await expect(rowFor(page, "Money Order").getByText("Active", { exact: true })).toBeVisible();
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  await expect(page.getByRole("menuitem", { name: /^Money Order/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await deleteMethod(page, "Money Order");
  await page.reload();
  await expect(manualCard(page)).toBeVisible();
  await expect(rowFor(page, "Money Order")).toHaveCount(0);
});

test("settings › payments: validation, discarded drafts and rejected edits never persist", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const draft = `E2E Draft ${run}`;
  const name = `E2E Edge ${run}`;

  await login(page);

  // ── a dialog left open when leaving with the browser's back button is closed on coming back ──
  // (visited routes stay mounted while hidden, so its state would otherwise survive)
  await page.goto("/store/demo/settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Payments", exact: true }).click();
  await expect(manualCard(page)).toBeVisible();
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  await page.getByRole("menuitem", { name: "Create custom payment method" }).click();
  await page.getByRole("dialog", { name: "Create custom payment method" }).getByLabel("Name", { exact: true }).fill(`${draft} left open`);
  await page.goBack();
  await expect(page).toHaveURL(/\/store\/demo\/settings$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goForward();
  // a CSS locator: an open modal would hide the page from role queries
  await expect(page.locator("h1").filter({ hasText: /^Payments$/, visible: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(manualCard(page)).toBeVisible();

  // ── whitespace-only name is rejected by the server; focus lands on the field, error is announced ──
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  await page.getByRole("menuitem", { name: "Create custom payment method" }).click();
  const create = page.getByRole("dialog", { name: "Create custom payment method" });
  const nameInput = create.getByLabel("Name", { exact: true });
  await nameInput.fill("   ");
  await create.getByRole("button", { name: "Save", exact: true }).click();
  await expect(create.getByText("Name can't be blank")).toBeVisible();
  await expect(nameInput).toBeFocused();
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");
  await expect(nameInput).toHaveAccessibleDescription("Name can't be blank");
  // typing clears the error and brings the help text back
  await nameInput.fill(draft);
  await expect(create.getByText("Name can't be blank")).toHaveCount(0);
  await expect(nameInput).toHaveAccessibleDescription("Customers see this name at checkout.");

  // ── a draft closed with Escape is discarded, and the next dialog starts blank ──
  await create.getByLabel("Additional details").fill("Should never be saved.");
  await page.keyboard.press("Escape");
  await expect(create).toBeHidden();
  await manualCard(page).getByRole("button", { name: "Add manual method" }).click();
  await page.getByRole("menuitem", { name: "Create custom payment method" }).click();
  await expect(create.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(create.getByLabel("Additional details")).toHaveValue("");
  await expect(create.getByRole("switch", { name: "Enabled" })).toBeChecked();

  // ── create one method to edit (Enter submits the form) ──
  await create.getByLabel("Name", { exact: true }).fill(name);
  await create.getByLabel("Payment instructions").fill("Pay within 3 days.");
  await create.getByLabel("Name", { exact: true }).press("Enter");
  await expect(create).toBeHidden();
  await expect(rowFor(page, name).getByText("Active", { exact: true })).toBeVisible();

  await page.reload();
  await expect(manualCard(page)).toBeVisible();
  await expect(rowFor(page, draft)).toHaveCount(0);
  await expect(rowFor(page, name)).toHaveCount(1);

  // ── an edit that fails validation keeps the dialog open; cancelling it changes nothing ──
  await rowFor(page, name).getByRole("button", { name: `Edit ${name}` }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${name}` });
  await edit.getByLabel("Name", { exact: true }).fill("");
  await edit.getByRole("switch", { name: "Enabled" }).click();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit.getByText("Name can't be blank")).toBeVisible();
  await expect(edit).toBeVisible();
  await edit.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await expect(rowFor(page, name).getByText("Active", { exact: true })).toBeVisible();
  await rowFor(page, name).getByRole("button", { name: `Edit ${name}` }).click();
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(edit.getByLabel("Payment instructions")).toHaveValue("Pay within 3 days.");
  await expect(edit.getByRole("switch", { name: "Enabled" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();

  // ── cancelling the deactivate confirm keeps the method active ──
  await openRowMenu(page, name, "Deactivate");
  const deactivate = page.getByRole("alertdialog", { name: `Deactivate ${name}?` });
  await deactivate.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(deactivate).toBeHidden();
  await page.reload();
  await expect(rowFor(page, name).getByText("Active", { exact: true })).toBeVisible();

  // ── a method deleted in another tab can't be saved from a dialog opened before: toast, dialog stays ──
  await rowFor(page, name).getByRole("button", { name: `Edit ${name}` }).click();
  const stale = page.getByRole("dialog", { name: `Edit ${name}` });
  await expect(stale.getByLabel("Name", { exact: true })).toHaveValue(name);
  const otherTab = await page.context().newPage();
  await otherTab.goto(PAYMENTS);
  await deleteMethod(otherTab, name); // the confirmed delete, from the other tab
  await otherTab.close();
  await stale.getByLabel("Payment instructions").fill("Changed after it was deleted.");
  await stale.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Payment method not found" })).toBeVisible();
  await expect(stale).toBeVisible();
  await stale.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(stale).toBeHidden();

  // the delete persisted and the failed save brought nothing back
  await page.reload();
  await expect(manualCard(page)).toBeVisible();
  await expect(rowFor(page, name)).toHaveCount(0);
  // the method other suites check out with was never touched
  await expect(rowFor(page, COD).getByText("Active", { exact: true })).toBeVisible();
});
