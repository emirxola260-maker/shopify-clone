import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { APP_URL } from "./urls";

/**
 * The way out of the suppression list.
 *
 * A suppression is written by a machine on a signal nobody in the store controls — a receiving
 * server answering "Permanent" to a typo, a spam report from a shared mailbox — and it stops every
 * email the store would send that person, campaign and order confirmation alike. Without a control
 * a merchant can reach, one bad bounce silences a paying customer for ever and nothing on any screen
 * says why. This walks the merchant's own path: the Marketing card on the customer page says no mail
 * is going out and why, and "Allow email again" takes the address off the list.
 *
 * Uses the seeded demo store and its owner account (local test fixture). Everything it creates
 * carries the run id and is removed afterwards, including after a failure.
 */

const HANDLE = "demo";
const OWNER = { email: "owner@example.com", password: "password123" };
const PREFIX = "suppression-e2e-";

let run = "";
let customerId = "";

function sql(query: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL ?? "", "-At", "-c", query], { encoding: "utf8" }).trim();
}

/** A run whose process was killed never reaches its own cleanup; sweep whatever it left. */
function sweep() {
  sql(`delete from "EmailSuppression" s using organization o where o.id = s."storeId" and o.slug = '${HANDLE}' and s.email like '${PREFIX}%@example.com'`);
  sql(`with gone as (
         delete from "Customer" c using organization o
         where o.id = c."storeId" and o.slug = '${HANDLE}' and c.email like '${PREFIX}%@example.com'
         returning c.id)
       delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from gone)`);
  // an address no customer owns leaves its entry on the store's own activity log instead
  sql(`delete from "Event" where action = 'email_suppression_removed' and message like '%${PREFIX}%'`);
}

test.beforeAll(sweep);
test.afterEach(sweep);

test.beforeEach(() => {
  run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  customerId = "";
});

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

test("a bounced address is visible on the customer, and staff can allow email again", async ({ page }) => {
  test.setTimeout(120_000);
  const email = `${PREFIX}${run}@example.com`;

  // a customer of the demo store whose address bounced permanently, exactly as the webhook leaves it.
  // Every timestamp is naive UTC here, so a bare now() (read through the session's time zone) would
  // date the suppression wrongly on any machine that is not on UTC.
  // psql prints the command tag after the returned row, so the id is the first line and not the output
  customerId = sql(`insert into "Customer" (id, "storeId", email, "firstName", "lastName", "emailMarketingState", "emailMarketingOptInLevel", "createdAt", "updatedAt")
     select gen_random_uuid(), o.id, '${email}', 'Ada', 'Bounce ${run}', 'SUBSCRIBED', 'SINGLE_OPT_IN', (now() at time zone 'UTC'), (now() at time zone 'UTC')
     from organization o where o.slug = '${HANDLE}' returning id`).split("\n")[0].trim();
  expect(customerId).toMatch(/^[0-9a-f-]{36}$/);
  sql(`insert into "EmailSuppression" (id, "storeId", email, reason, "providerMessageId", "createdAt")
       select gen_random_uuid(), o.id, '${email}', 'BOUNCED', 'email_e2e_${run}', (now() at time zone 'UTC')
       from organization o where o.slug = '${HANDLE}'`);

  await login(page);
  await page.goto(`${APP_URL}/store/${HANDLE}/customers/${customerId}`);

  // the merchant's question — "why is this customer not getting our email?" — answered where they ask it
  const notice = page.getByTestId("customer-email-suppressed");
  await expect(notice).toContainText("No email is being sent to this address");
  await expect(notice).toContainText("bounced permanently");

  await notice.getByRole("button", { name: "Allow email again" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Email to this customer was allowed again" }).first()).toBeVisible();
  await expect(notice).toHaveCount(0);

  // the list really is shorter, and the timeline says who shortened it
  expect(sql(`select count(*) from "EmailSuppression" where email = '${email}'`)).toBe("0");
  expect(sql(`select message from "Event" where "subjectId" = '${customerId}' and action = 'email_suppression_removed'`)).toContain(email);
});

/**
 * The half of the list no customer page can reach. A suppression is keyed on an address, and the
 * address most likely to bounce in a working store is the one its own staff alerts go to — which
 * belongs to no customer, so it appears on no customer's page. Settings › Notifications is where
 * the merchant sees it and where they take it off again.
 */
test("an address no customer owns is listed in notification settings, and can be allowed again there", async ({ page }) => {
  test.setTimeout(120_000);
  const email = `${PREFIX}ops-${run}@example.com`;
  sql(`insert into "EmailSuppression" (id, "storeId", email, reason, "providerMessageId", "createdAt")
       select gen_random_uuid(), o.id, '${email}', 'BOUNCED', 'email_e2e_${run}', (now() at time zone 'UTC')
       from organization o where o.slug = '${HANDLE}'`);
  expect(sql(`select count(*) from "Customer" where email = '${email}'`)).toBe("0");

  await login(page);
  await page.goto(`${APP_URL}/store/${HANDLE}/settings/notifications`);

  const list = page.getByRole("table", { name: "Addresses this store has stopped emailing" });
  const row = list.getByRole("row").filter({ hasText: email });
  await expect(row).toContainText("bounced permanently");

  await row.getByRole("button", { name: "Allow email again" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: `Email to ${email} was allowed again` }).first()).toBeVisible();
  await expect(list.getByRole("row").filter({ hasText: email })).toHaveCount(0);

  expect(sql(`select count(*) from "EmailSuppression" where email = '${email}'`)).toBe("0");
  expect(sql(`select message from "Event" where action = 'email_suppression_removed' and message like '%${email}%'`)).toContain(email);
});
