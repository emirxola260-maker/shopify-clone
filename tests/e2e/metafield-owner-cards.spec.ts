import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Custom data on the three owner types that had a definitions page and nowhere to fill one in:
 * the shop (Settings › General), a location (Settings › Locations › a location) and a draft order.
 * One definition per owner is inserted directly, because what is under test is the card on those
 * three screens, not the definition editor `settings-custom-data.spec.ts` already covers: each card
 * is filled in, saved and re-read after a reload, and the value is checked in the database against
 * the right owner id — the shop's being the store's own id.
 *
 * It also pins the one place the card must NOT appear: "Create order", where the draft has no id
 * yet, so the prop is optional and omitted rather than rendered against nothing.
 *
 * Uses the seeded demo store and its seed owner account (local test fixture); the definitions, their
 * values and the draft order this spec creates are deleted afterwards.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const run = Date.now().toString(36);
const SHOP_KEY = `e2e-shop-${run}`;
const LOCATION_KEY = `e2e-location-${run}`;
const DRAFT_KEY = `e2e-draft-${run}`;
const KEYS = [SHOP_KEY, LOCATION_KEY, DRAFT_KEY];
const keyList = KEYS.map((k) => `'${k}'`).join(", ");

let draftId = "";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

const storeId = () => sql(`select id from organization where slug = 'demo'`);

/**
 * A definition of one field for an owner type, written straight to the table. `id` and `updatedAt`
 * are Prisma-side defaults, so a raw insert supplies both, and every timestamp in this schema is
 * naive UTC — hence `now() at time zone 'UTC'` rather than a bare `now()`.
 */
function defineField(ownerType: string, key: string, name: string) {
  sql(
    `insert into "MetafieldDefinition" (id, "storeId", "ownerType", namespace, key, name, type, validations, "storefrontAccess", "createdAt", "updatedAt")
     values (gen_random_uuid()::text, '${storeId()}', '${ownerType}', 'custom', '${key}', '${name}', 'single_line_text_field', '[]'::jsonb, false, (now() at time zone 'UTC'), (now() at time zone 'UTC'))`,
  );
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  defineField("SHOP", SHOP_KEY, "E2E shop note");
  defineField("LOCATION", LOCATION_KEY, "E2E pickup note");
  defineField("DRAFTORDER", DRAFT_KEY, "E2E purchase order");
});

test.afterAll(() => {
  sql(`delete from "Metafield" where key in (${keyList})`);
  sql(`delete from "MetafieldDefinition" where key in (${keyList})`);
  if (draftId) {
    // the activity row creating the draft wrote goes with it: Event has no FK to its subject, so
    // deleting the draft alone leaves an orphan in the demo store's activity log for ever
    sql(`delete from "Event" where "subjectType" = 'DRAFT_ORDER' and "subjectId" = '${draftId}'`);
    sql(`delete from "DraftOrder" where id = '${draftId}'`);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

const customDataCard = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Custom data" }) });

/** Fill the card's one field, save it, and check the value survives a fresh load of the same page. */
async function fillAndReload(page: Page, label: string, value: string) {
  const card = customDataCard(page);
  await expect(card).toBeVisible();
  await card.getByRole("textbox", { name: label }).fill(value);
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Custom data saved")).toBeVisible();
  await page.reload();
  await expect(customDataCard(page).getByRole("textbox", { name: label })).toHaveValue(value);
}

test("custom data on the shop, a location and a draft order", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);

  // ── the shop, below "Store details" ──
  await page.goto("/store/demo/settings");
  await expect(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  await fillAndReload(page, "E2E shop note", "Founded in 1994");
  // the shop's owner id is the store's own id
  expect(sql(`select value from "Metafield" where key = '${SHOP_KEY}' and "ownerType" = 'SHOP' and "ownerId" = '${storeId()}'`)).toBe("Founded in 1994");

  // ── a location ──
  const locationId = sql(`select l.id from "Location" l where l."storeId" = '${storeId()}' and l."isDefault" order by l."createdAt" limit 1`);
  await page.goto(`/store/demo/settings/locations/${locationId}`);
  await fillAndReload(page, "E2E pickup note", "Ring the bell");
  expect(sql(`select value from "Metafield" where key = '${LOCATION_KEY}' and "ownerId" = '${locationId}'`)).toBe("Ring the bell");

  // ── a draft order, which has no card until it has been saved once ──
  await page.goto("/store/demo/orders/drafts/new");
  await expect(page.getByRole("heading", { name: "Create order", level: 1 })).toBeVisible();
  await expect(customDataCard(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Add custom item" }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add custom item" });
  await dialog.getByLabel("Item name").fill("E2E bespoke frame");
  await dialog.getByLabel("Price").fill("45.00");
  await dialog.getByRole("button", { name: "Add item" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/store\/demo\/orders\/drafts\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  draftId = page.url().split("/").pop()!;

  await page.goto(`/store/demo/orders/drafts/${draftId}`);
  await fillAndReload(page, "E2E purchase order", "PO-4471");
  expect(sql(`select value from "Metafield" where key = '${DRAFT_KEY}' and "ownerId" = '${draftId}'`)).toBe("PO-4471");
});
