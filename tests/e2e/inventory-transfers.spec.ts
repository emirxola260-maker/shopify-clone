import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Phase 5 "done when" for inventory transfers (docs/PLAN.md Appendix R): stock moves between two of
 * a store's own locations, and units are conserved the whole way.
 *
 * A merchant drafts a transfer of 4 of 10 units through the product picker (which shows the
 * origin's stock, not a store-wide number), marks it shipped, and the Inventory page reads 6
 * available at the origin and 4 incoming at the destination while the storefront will sell exactly
 * 6 — stock on a truck is not sellable anywhere. They then receive 3 and reject 1, the transfer
 * closes itself with "4 of 4 received", and the ledger, the levels and the timeline agree.
 *
 * Runs against a store of its own. A second location changes where every order of a store is routed
 * from, which is not something to do to the shared demo store, so this spec signs up, creates its
 * own store, and removes both in afterAll.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const EMAIL = `e2e-transfers-${run}@example.com`;
const PASSWORD = `pw-${run}-Aa1!`;
const STORE = { name: `Transfers ${run}`, handle: `transfers-${run}` };
/** seedStoreDefaults names a new store's only location this. */
const ORIGIN = "Shop location";
const DESTINATION = "Warehouse";
const PRODUCT = `Transfer Tee ${run}`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const num = (query: string) => Number(sql(query));
const storeId = () => sql(`select id from organization where slug = '${STORE.handle}'`);

test.afterAll(() => {
  const org = sql(`select id from organization where slug = '${STORE.handle}'`);
  if (org) {
    // transfers hold both locations with ON DELETE RESTRICT, and orders hold them through
    // fulfillment orders: both go before the organization that cascades the locations away
    sql(`delete from "InventoryTransfer" where "storeId" = '${org}'`);
    sql(`delete from "Order" where "storeId" = '${org}'`);
    sql(`delete from organization where id = '${org}'`);
  }
  sql(`delete from "user" where email = '${EMAIL}'`);
});

test("transfers: ship 4 of 10, see them incoming and unsellable, then receive 3 and reject 1", async ({ page }) => {
  test.setTimeout(300_000);

  // ── a store of its own ──
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Transfers Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  // ── a second location, through Settings › Locations ──
  await page.goto(`/store/${STORE.handle}/settings/locations/new`);
  await expect(page.getByRole("heading", { name: "Add location", level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.getByLabel("Location name").fill(DESTINATION);
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Location added")).toBeVisible();
  const destinationId = sql(`select id from "Location" where "storeId" = '${storeId()}' and name = '${DESTINATION}'`);
  const originId = sql(`select id from "Location" where "storeId" = '${storeId()}' and name = '${ORIGIN}'`);
  expect(destinationId).not.toBe("");

  // ── a product with 10 units at the origin ──
  await page.goto(`/store/${STORE.handle}/products/new`);
  await page.getByLabel("Title", { exact: true }).fill(PRODUCT);
  await page.getByLabel("Price", { exact: true }).fill("25.00");
  await page.getByLabel(`Available at ${ORIGIN}`).fill("10");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product created")).toBeVisible();
  const itemId = sql(`select v."inventoryItemId" from "ProductVariant" v join "Product" p on p.id = v."productId" where p.title = '${PRODUCT}'`);
  const productHandle = sql(`select handle from "Product" where title = '${PRODUCT}'`);
  const available = (locationId: string) => num(`select coalesce(sum(available), 0) from "InventoryLevel" where "inventoryItemId" = '${itemId}' and "locationId" = '${locationId}'`);
  const incoming = (locationId: string) => num(`select coalesce(sum(incoming), 0) from "InventoryLevel" where "inventoryItemId" = '${itemId}' and "locationId" = '${locationId}'`);
  const damaged = (locationId: string) => num(`select coalesce(sum(damaged), 0) from "InventoryLevel" where "inventoryItemId" = '${itemId}' and "locationId" = '${locationId}'`);
  const before = { origin: available(originId), destination: available(destinationId), damaged: damaged(destinationId) };
  expect(before.origin).toBe(10);

  // ── the empty state, then a draft transfer of 4 ──
  await page.goto(`/store/${STORE.handle}/products/transfers`);
  await expect(page.getByRole("heading", { name: "Transfers", level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Move stock between your locations")).toBeVisible();
  await page.getByRole("link", { name: "Add transfer" }).click();
  await expect(page.getByRole("heading", { name: "Add transfer", level: 1 })).toBeVisible({ timeout: 60_000 });

  await page.getByLabel("Origin").selectOption({ label: ORIGIN });
  await page.getByLabel("Destination").selectOption({ label: DESTINATION });
  await page.getByRole("button", { name: "Add products" }).click();
  const picker = page.getByRole("dialog");
  // the picker reads the origin's stock, never a store-wide number
  await expect(picker.getByRole("columnheader", { name: `Available at ${ORIGIN}` })).toBeVisible();
  await expect(picker.getByText("10 available")).toBeVisible();
  await picker.getByRole("checkbox", { name: PRODUCT }).check();
  await picker.getByLabel(`Quantity to add for ${PRODUCT}`).fill("4");
  await picker.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByLabel(`Quantity to transfer for ${PRODUCT}`)).toHaveValue("4");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Transfer created")).toBeVisible();
  await expect(page).toHaveURL(/\/products\/transfers\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const transferUrl = page.url();
  const transferId = transferUrl.split("/").pop()!;
  const transferName = sql(`select name from "InventoryTransfer" where id = '${transferId}'`);
  await expect(page.getByRole("heading", { level: 1 }).getByText("Draft", { exact: true })).toBeVisible();
  // drafting reserves nothing
  expect(available(originId)).toBe(before.origin);

  // ── a read-only member sees the transfer but none of its actions ──
  const member = `update "member" set role = '%s' where "organizationId" = '${storeId()}' and "userId" = (select id from "user" where email = '${EMAIL}')`;
  sql(member.replace("%s", "limited"));
  try {
    await page.reload();
    // anchored to this transfer's own heading: a page gated on write would redirect to the store
    // home, whose h1 would satisfy a bare "there is a heading" check and make the absences below
    // pass for the wrong reason
    await expect(page.getByRole("heading", { level: 1 })).toContainText(transferName, { timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1 }).getByText("Draft", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark as shipped" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await page.goto(`/store/${STORE.handle}/products/transfers`);
    await expect(page.getByRole("heading", { name: "Transfers", level: 1 })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("link", { name: transferName })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add transfer" })).toHaveCount(0);
  } finally {
    sql(member.replace("%s", "owner"));
  }

  // ── mark as shipped ──
  await page.goto(transferUrl);
  await page.getByRole("button", { name: "Mark as shipped" }).click();
  const shipDialog = page.getByRole("dialog");
  await expect(shipDialog.getByText(`4 items will leave ${ORIGIN}`)).toBeVisible();
  await shipDialog.getByRole("button", { name: "Mark as shipped" }).click();
  // exact: the timeline entry ("Marked as shipped: 4 items left …") can already be on the page beside
  // the toast, and a loose match then names two elements
  await expect(page.getByText(`4 items left ${ORIGIN}`, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 }).getByText("In transit", { exact: true })).toBeVisible();

  expect(available(originId)).toBe(before.origin - 4);
  expect(incoming(destinationId)).toBe(4);
  expect(available(destinationId)).toBe(before.destination);

  // ── the Inventory page says so, at both locations ──
  await page.goto(`/store/${STORE.handle}/products/inventory?location=${originId}`);
  const originRow = page.getByRole("row").filter({ hasText: PRODUCT });
  await expect(originRow.getByLabel(`Available for ${PRODUCT}`, { exact: false })).toHaveValue("6", { timeout: 60_000 });
  await page.goto(`/store/${STORE.handle}/products/inventory?location=${destinationId}`);
  const destinationRow = page.getByRole("row").filter({ hasText: PRODUCT });
  await expect(destinationRow).toContainText("4", { timeout: 60_000 });
  await expect(destinationRow.getByLabel(`Available for ${PRODUCT}`, { exact: false })).toHaveValue("0");

  // ── the destination's own settings screen warns before it would be deactivated ──
  // the only place the banner and its confirm can be seen: `incoming` is 0 everywhere else in the
  // suite, so without this step a flipped condition in location-form.tsx changes no test result
  await page.goto(`/store/${STORE.handle}/settings/locations/${destinationId}`);
  await expect(page.getByRole("heading", { name: DESTINATION, level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("4 units are on their way here on 1 open transfer.")).toBeVisible();
  // it says what deactivating would do, and does not pretend the transfer is stuck
  await expect(page.getByText(/the stock still arrives, and those transfers can still be received or cancelled/)).toBeVisible();
  await page.getByRole("button", { name: "Deactivate location" }).click();
  const deactivate = page.getByRole("alertdialog");
  await expect(deactivate).toContainText("4 units are on their way here on 1 open transfer.");
  await deactivate.getByRole("button", { name: "Keep it active" }).click();
  // a warning and not a guard, and not a deactivation either: nothing was asked of the server
  await expect(deactivate).toBeHidden();
  expect(sql(`select "isActive" from "Location" where id = '${destinationId}'`)).toBe("t");

  // ── and the storefront will sell exactly 6: units in transit are at neither location ──
  await page.goto(`${storefrontUrl(STORE.handle)}/products/${productHandle}`);
  await expect(page.getByRole("heading", { name: PRODUCT })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("textbox", { name: "Quantity" }).fill("7");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByText(`Only 6 of ${PRODUCT} available`)).toBeVisible();
  // and it will sell all six: the units that left are gone from the origin, not from the catalogue
  await page.getByRole("textbox", { name: "Quantity" }).fill("6");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("button", { name: /Cart, 6 items/ })).toBeVisible();

  // ── receive 3, reject 1: the transfer closes itself ──
  await page.goto(transferUrl);
  await page.getByRole("button", { name: "Receive items" }).click();
  const receiveDialog = page.getByRole("dialog");
  await receiveDialog.getByLabel(`Accepted for ${PRODUCT}`).fill("3");
  await receiveDialog.getByLabel(`Rejected for ${PRODUCT}`).fill("1");
  await receiveDialog.getByRole("button", { name: "Receive items" }).click();
  await expect(page.getByText("Received 4 items (1 rejected)")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 }).getByText("Completed", { exact: true })).toBeVisible();
  await expect(page.getByText("4 of 4 received")).toBeVisible();

  // ── the numbers, as deltas ──
  expect(available(originId) - before.origin).toBe(-4);
  expect(available(destinationId) - before.destination).toBe(3);
  expect(damaged(destinationId) - before.damaged).toBe(1);
  // every terminal path zeroes the outstanding incoming; nothing may ever be stranded there
  expect(incoming(destinationId)).toBe(0);

  // ── the ledger: one group per action, under this transfer's reference ──
  const reference = `transfer:${transferId}`;
  expect(num(`select count(distinct "groupId") from "InventoryAdjustment" where "referenceDocumentUri" = '${reference}' and reason = 'MOVEMENT_CREATED'`)).toBe(1);
  expect(num(`select count(distinct "groupId") from "InventoryAdjustment" where "referenceDocumentUri" = '${reference}' and reason = 'MOVEMENT_RECEIVED'`)).toBe(1);
  expect(num(`select count(*) from "InventoryAdjustment" where "referenceDocumentUri" = '${reference}'`)).toBe(5);
  expect(num(`select count(*) from "InventoryAdjustment" where "referenceDocumentUri" = '${reference}' and "userId" is null`)).toBe(0);

  // ── the timeline reads as sentences, and reaches the activity log under Transfers ──
  await expect(page.getByText(`Marked as shipped: 4 items left ${ORIGIN}`)).toBeVisible();
  await expect(page.getByText(`Received 4 items at ${DESTINATION} (1 rejected)`)).toBeVisible();
  await page.goto(`/store/${STORE.handle}/settings/activity?type=TRANSFER`);
  await expect(page.getByText(`Received 4 items at ${DESTINATION} (1 rejected)`)).toBeVisible({ timeout: 60_000 });
});
