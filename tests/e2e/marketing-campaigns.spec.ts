import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Email campaigns, end to end (docs/PLAN.md Appendix T): a merchant writes one, previews it, mails
 * a test to themselves, sends it — and exactly the subscribed customers get a copy with a working
 * unsubscribe link in it. Following one link flips that customer's consent, and the next campaign
 * reaches only who is left.
 *
 * On a store of its own, signed up and created through the UI like domains-admin.spec.ts, for the
 * reason a campaign forces: it mails **every subscribed customer of the store it runs on**, and the
 * demo store is shared with the buying suites. Its own store means its own customers, and afterAll
 * takes the whole thing away again.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const OWNER = { name: "Campaigns Tester", email: `e2e-campaigns-${run}@example.com`, password: `pw-${run}-Aa1!` };
const STORE = { name: `Campaigns ${run}`, handle: `campaigns-${run}` };
const CAMPAIGNS = `/store/${STORE.handle}/marketing/campaigns`;
const PRODUCT_TITLE = `Harbour Mug ${run}`;
const MAIL_DIR = path.join(process.cwd(), ".data/mail");

const SUBSCRIBER_A = { first: "Ada", last: `Sub ${run}`, email: `sub-a-${run}@example.com` };
const SUBSCRIBER_B = { first: "Bex", last: `Sub ${run}`, email: `sub-b-${run}@example.com` };
const OUTSIDER = { first: "Cass", last: `Out ${run}`, email: `out-${run}@example.com` };

const CAMPAIGN = { title: `Spring news ${run}`, subject: `Something new at ${STORE.name}`, body: `Our new mug has landed, and it is lovely (${run}).` };
const SECOND = { title: `Second news ${run}`, subject: `More news from ${STORE.name}` };

/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/** Every address this run mails: its own merchant and its own three customers, nobody else's. */
const OURS = new Set([OWNER.email, SUBSCRIBER_A.email, SUBSCRIBER_B.email, OUTSIDER.email]);

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const drainQueue = () => execSync(`curl -s -m 180 -H "Authorization: Bearer ${process.env.CRON_SECRET}" http://localhost:3210/api/cron/jobs`, { encoding: "utf8" });
const consentOf = (email: string) => sql(`select c."emailMarketingState" from "Customer" c join organization o on o.id = c."storeId" where o.slug = '${STORE.handle}' and c.email = '${email}'`);

type Mail = { to: string[]; subject: string; html: string; text?: string; headers?: Record<string, string> };

/** Every email the file transport wrote since `since`. A file caught mid-write is simply not there yet. */
const mailSince = (since: number): Mail[] =>
  readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as Mail];
      } catch {
        return [];
      }
    });

/** Wait until exactly `count` matching emails are on disk, then hand them over. */
async function waitForMail(since: number, match: (m: Mail) => boolean, count: number): Promise<Mail[]> {
  await expect.poll(() => mailSince(since).filter(match).length, { timeout: 60_000 }).toBe(count);
  return mailSince(since).filter(match);
}

/** Everything this spec made belongs to one store and one account, and goes with them. */
test.afterAll(() => {
  sql(`delete from organization where slug = '${STORE.handle}'`);
  sql(`delete from "user" where email = '${OWNER.email}'`);
  // nothing else prunes .data/mail, and a campaign run is the heaviest writer in the suite
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.has(address)));
});

const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();

async function createCustomer(page: Page, c: { first: string; last: string; email: string; marketing: boolean }) {
  await page.goto(`/store/${STORE.handle}/customers/new`);
  await expect(page.getByRole("heading", { level: 1, name: "New customer" })).toBeVisible({ timeout: 60_000 });
  await page.locator("#customer-firstName").fill(c.first);
  await page.locator("#customer-lastName").fill(c.last);
  await page.locator("#customer-email").fill(c.email);
  if (c.marketing) await page.getByRole("checkbox", { name: /Customer agreed to receive marketing emails/ }).check();
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page).toHaveURL(new RegExp(`/customers/[0-9a-f-]+$`), { timeout: 60_000 });
}

/** Write a campaign from the New screen and save it. Returns the URL it now lives at. */
async function writeCampaign(page: Page, c: { title: string; subject: string; body: string; withProduct?: boolean }) {
  await page.goto(`${CAMPAIGNS}/new`);
  await expect(page.getByRole("heading", { level: 1, name: "New campaign" })).toBeVisible({ timeout: 60_000 });
  await page.getByLabel("Campaign name").fill(c.title);
  await page.getByLabel("Subject", { exact: true }).fill(c.subject);
  await page.getByRole("textbox", { name: "Campaign body" }).fill(c.body);

  if (c.withProduct) {
    await page.getByRole("radio", { name: "A product" }).check();
    const picker = page.getByRole("dialog", { name: "Add products" });
    await expect(picker).toBeVisible({ timeout: 60_000 });
    await picker.getByPlaceholder("Search products").fill(PRODUCT_TITLE);
    await picker.getByRole("radio", { name: PRODUCT_TITLE }).check({ timeout: 60_000 });
    await picker.getByRole("button", { name: "Add" }).click();
    await expect(picker).toBeHidden();
    await expect(page.locator("[data-campaign-block-title]")).toContainText(PRODUCT_TITLE);
  }

  await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Campaign created")).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(new RegExp(`/marketing/campaigns/[0-9a-f-]+$`), { timeout: 60_000 });
  // saving a new campaign replaces the URL in place, which leaves the old route's editor in the
  // tree for a moment: reload so everything below is looking at exactly one of them
  const url = page.url();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible({ timeout: 60_000 });
  return url;
}

test("a campaign: written, previewed, tested, sent to the subscribed only, and unsubscribed from", async ({ page }) => {
  test.setTimeout(600_000);

  // ── a merchant of their own, with a product and three customers ──
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(OWNER.name);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  await page.goto(`/store/${STORE.handle}/products/new`);
  await page.getByLabel("Title", { exact: true }).fill(PRODUCT_TITLE);
  await page.getByLabel("Price", { exact: true }).fill("18.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page, "Product created")).toBeVisible({ timeout: 60_000 });

  await createCustomer(page, { ...SUBSCRIBER_A, marketing: true });
  await createCustomer(page, { ...SUBSCRIBER_B, marketing: true });
  await createCustomer(page, { ...OUTSIDER, marketing: false });
  expect(consentOf(SUBSCRIBER_A.email)).toBe("SUBSCRIBED");
  expect(consentOf(OUTSIDER.email)).toBe("NOT_SUBSCRIBED");

  // ── Marketing says how many there are to write to, and so does the empty state ──
  await page.goto(`/store/${STORE.handle}/marketing`);
  await expect(page.getByRole("heading", { level: 1, name: "Marketing" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("2 customers are subscribed to email marketing.").first()).toBeVisible();
  await expect(page.getByText("No campaigns yet.")).toBeVisible();

  await page.goto(CAMPAIGNS);
  await expect(page.getByText("2 customers are subscribed to email marketing.").first()).toBeVisible({ timeout: 60_000 });

  // ── write it, with the product block ──
  const campaignUrl = await writeCampaign(page, { ...CAMPAIGN, withProduct: true });
  await expect(page.locator("[data-campaign-reach]")).toContainText("2 of 2 subscribed customers would receive this.", { timeout: 60_000 });

  // ── the preview is the real email, rendered by the server in a sandboxed iframe ──
  const preview = page.locator("section").filter({ has: page.getByRole("heading", { name: "Preview" }) });
  await expect(preview.getByText(`Subject: ${CAMPAIGN.subject}`)).toBeVisible({ timeout: 60_000 });
  const frame = preview.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(frame).toHaveAttribute("srcdoc", new RegExp(PRODUCT_TITLE));
  await expect(frame).toHaveAttribute("srcdoc", /unsubscribe\/v1~/);

  // ── a test to the merchant's own address, with the [Test] prefix ──
  const beforeTest = Date.now() - 1000;
  await page.getByRole("button", { name: "Send test" }).click();
  await expect(toast(page, `Test email sent to ${OWNER.email}`)).toBeVisible({ timeout: 60_000 });
  const testMail = await waitForMail(beforeTest, (m) => m.to.includes(OWNER.email), 1);
  expect(testMail[0].subject).toBe(`[Test] ${CAMPAIGN.subject}`);
  expect(testMail[0].html).toContain(PRODUCT_TITLE);

  // ── send it ──
  const beforeSend = Date.now() - 1000;
  await page.getByRole("button", { name: "Send now" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Send this campaign now?" });
  await expect(confirm).toContainText("2 subscribed customers");
  await confirm.getByRole("button", { name: "Send now" }).click();
  await expect(toast(page, "Sending to 2 customers")).toBeVisible({ timeout: 60_000 });

  // the queue does the sending; /api/cron/jobs is what drains it on demand
  drainQueue();

  // ── exactly the two subscribers were mailed, and the third was not ──
  const sent = await waitForMail(beforeSend, (m) => m.subject === CAMPAIGN.subject, 2);
  const recipients = sent.flatMap((m) => m.to).sort();
  expect(recipients).toEqual([SUBSCRIBER_A.email, SUBSCRIBER_B.email].sort());
  expect(recipients).not.toContain(OUTSIDER.email);
  for (const mail of sent) {
    expect(mail.html).toContain(CAMPAIGN.body);
    expect(mail.html).toContain(PRODUCT_TITLE);
    expect(mail.headers?.["List-Unsubscribe"]).toMatch(/^<http.+\/unsubscribe\/v1~.+>$/);
  }

  // ── the report names each recipient with what happened to it ──
  await page.goto(campaignUrl);
  await expect(page.getByText("Sent", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-campaign-sent]")).toHaveText("2");
  for (const email of [SUBSCRIBER_A.email, SUBSCRIBER_B.email]) {
    await expect(page.locator(`[data-delivery-row="${email}"]`)).toContainText("Sent");
  }
  await expect(page.locator(`[data-delivery-row="${OUTSIDER.email}"]`)).toHaveCount(0);
  // the test send is listed apart from the real ones
  await expect(page.getByRole("heading", { name: "Test sends" })).toBeVisible();

  // ── one of them follows the unsubscribe link out of their own email ──
  const hers = sent.find((m) => m.to.includes(SUBSCRIBER_A.email))!;
  const link = hers.html.match(/https?:\/\/[^"']*\/unsubscribe\/v1~[A-Za-z0-9_~-]+/)?.[0];
  expect(link, "an unsubscribe link in the email").toBeTruthy();

  await page.goto(link!);
  await expect(page.getByText(SUBSCRIBER_A.email).first()).toBeVisible({ timeout: 60_000 });
  // the page asks first: a link scanner following the URL must not unsubscribe anybody
  expect(consentOf(SUBSCRIBER_A.email)).toBe("SUBSCRIBED");
  await page.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(page.locator('[data-unsubscribe-state="UNSUBSCRIBED"]')).toBeVisible({ timeout: 60_000 });
  expect(consentOf(SUBSCRIBER_A.email)).toBe("UNSUBSCRIBED");

  // and the admin agrees, on the customer's own timeline
  const customerId = sql(`select c.id from "Customer" c join organization o on o.id = c."storeId" where o.slug = '${STORE.handle}' and c.email = '${SUBSCRIBER_A.email}'`);
  await page.goto(`/store/${STORE.handle}/customers/${customerId}`);
  await expect(page.getByTestId("customer-marketing")).toContainText("Unsubscribed", { timeout: 60_000 });
  await expect(page.getByText(/from a link in the campaign/).first()).toBeVisible();

  // ── so the next campaign reaches only who is left ──
  const beforeSecond = Date.now() - 1000;
  await writeCampaign(page, { title: SECOND.title, subject: SECOND.subject, body: `Only one of you should see this (${run}).` });
  await expect(page.locator("[data-campaign-reach]")).toContainText("1 of 1 subscribed customer would receive this.", { timeout: 60_000 });
  await page.getByRole("button", { name: "Send now" }).click();
  await page.getByRole("alertdialog", { name: "Send this campaign now?" }).getByRole("button", { name: "Send now" }).click();
  await expect(toast(page, "Sending to 1 customer")).toBeVisible({ timeout: 60_000 });
  drainQueue();

  const second = await waitForMail(beforeSecond, (m) => m.subject === SECOND.subject, 1);
  expect(second.flatMap((m) => m.to)).toEqual([SUBSCRIBER_B.email]);
});

test("a scheduled campaign waits for its time, comes back off the schedule, and goes out when it is due", async ({ page }) => {
  test.setTimeout(420_000);

  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });

  const title = `Later ${run}`;
  const subject = `Later news ${run}`;
  const since = Date.now() - 1000;
  await writeCampaign(page, { title, subject, body: `This one goes out on a timer (${run}).` });

  const statusOf = () => sql(`select c.status from "Campaign" c join organization o on o.id = c."storeId" where o.slug = '${STORE.handle}' and c.title = '${title}'`);
  const zone = sql(`select s."ianaTimezone" from "Store" s join organization o on o.id = s.id where o.slug = '${STORE.handle}'`);

  /** An instant as the "YYYY-MM-DDTHH:mm" the dialog asks for — in the store's zone, which is what it says it takes. */
  const wallClock = (at: Date) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
  };

  const schedule = async (at: Date) => {
    await page.getByRole("button", { name: "Schedule" }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule this campaign" });
    // the field means the zone it names: typing the store's wall clock has to schedule this instant,
    // whatever zone the browser running this spec happens to be in
    await expect(dialog).toContainText(`store's zone (${zone})`);
    await dialog.getByLabel("Send at").fill(wallClock(at));
    await dialog.getByRole("button", { name: "Schedule" }).click();
    await expect(toast(page, "Campaign scheduled")).toBeVisible({ timeout: 60_000 });
    // and the instant stored is the one that was typed, not one shifted by the browser's offset
    const stored = new Date(`${sql(`select to_char(c."scheduledAt", 'YYYY-MM-DD"T"HH24:MI:SS') from "Campaign" c join organization o on o.id = c."storeId" where o.slug = '${STORE.handle}' and c.title = '${title}'`)}Z`);
    expect(Math.abs(stored.getTime() - at.getTime())).toBeLessThan(60_000);
  };

  // ten minutes out: inside the ninety-day window and comfortably past the next drain
  await schedule(new Date(Date.now() + 10 * 60_000));
  await expect(page.locator("[data-campaign-scheduled]")).toContainText("Scheduled to send", { timeout: 60_000 });

  // the queue runs, and its time has not come
  drainQueue();
  expect(mailSince(since).filter((m) => m.subject === subject)).toHaveLength(0);
  expect(statusOf()).toBe("SCHEDULED");

  // taking it off the schedule is not the end of it: it is a draft again, and can be scheduled anew
  await page.reload();
  await page.getByRole("button", { name: "Cancel schedule" }).click();
  await expect(toast(page, "draft again")).toBeVisible({ timeout: 60_000 });
  expect(statusOf()).toBe("DRAFT");
  drainQueue();
  expect(mailSince(since).filter((m) => m.subject === subject)).toHaveLength(0);

  await page.reload();
  await schedule(new Date(Date.now() + 10 * 60_000));
  expect(statusOf()).toBe("SCHEDULED");

  // and when its moment passes, the drain claims it and it actually goes out — to the one customer
  // still subscribed after the first spec unsubscribed the other
  sql(`update "Campaign" set "scheduledAt" = (now() at time zone 'UTC') - interval '1 minute' where title = '${title}'`);
  drainQueue();
  const late = await waitForMail(since, (m) => m.subject === subject, 1);
  expect(late.flatMap((m) => m.to)).toEqual([SUBSCRIBER_B.email]);
  await expect.poll(statusOf, { timeout: 60_000 }).toBe("SENT");
  await page.goto(CAMPAIGNS);
  const sentRow = page.getByRole("row").filter({ hasText: title });
  await expect(sentRow).toContainText("Sent", { timeout: 60_000 });

  // ── and a sent campaign can be written again, without being sent again ──
  // the only place the wiring above the service is exercised: the row action, the action's own
  // permission gate, and the id it hands back, which is what opens the editor on the copy
  const sentId = sql(`select c.id from "Campaign" c join organization o on o.id = c."storeId" where o.slug = '${STORE.handle}' and c.title = '${title}'`);
  // counted rather than timestamped: the scheduled send above landed in this very second
  const mailedSoFar = mailSince(since).filter((m) => m.subject === subject).length;
  await sentRow.getByRole("button", { name: `Duplicate ${title}` }).click();
  await expect(toast(page, "Copied into a new draft")).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(new RegExp(`/marketing/campaigns/[0-9a-f-]+$`), { timeout: 60_000 });
  const copyId = page.url().split("/").pop()!;
  expect(copyId).not.toBe(sentId);
  // it is a draft, in the editor, carrying what was written and nothing about the send
  await expect(page.getByRole("heading", { level: 1, name: `Copy of ${title}` })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("Subject", { exact: true })).toHaveValue(subject);
  expect(sql(`select status from "Campaign" where id = '${copyId}'`)).toBe("DRAFT");
  expect(sql(`select count(*) from "CampaignDelivery" where "campaignId" = '${copyId}'`)).toBe("0");
  // copying is not sending: the drain has nothing new to do and nobody is mailed twice
  drainQueue();
  expect(mailSince(since).filter((m) => m.subject === subject)).toHaveLength(mailedSoFar);

  // and a member who cannot write is offered nothing to press: `limited` lost Marketing entirely in
  // Phase 7, so the list is not theirs to read and the row action goes with it
  const member = `update "member" set role = '%s' where "organizationId" = (select id from organization where slug = '${STORE.handle}') and "userId" = (select id from "user" where email = '${OWNER.email}')`;
  sql(member.replace("%s", "limited"));
  try {
    await page.goto(CAMPAIGNS);
    await expect(page.getByRole("button", { name: `Duplicate ${title}` })).toHaveCount(0, { timeout: 60_000 });
  } finally {
    sql(member.replace("%s", "owner"));
  }
});
