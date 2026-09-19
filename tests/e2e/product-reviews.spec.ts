import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";
import { storefrontUrl } from "./urls";

/**
 * Product reviews, end to end (docs/PLAN.md Appendix S): a shopper writes one on the storefront and
 * is told it is waiting; nothing about the page changes and its JSON-LD still carries no rating;
 * staff publish it in Products › Reviews and the review, the average and `aggregateRating` all
 * appear; a staff reply shows under it; hiding it takes both the block and the rating away again.
 * A submission with the honeypot filled leaves no row, and the staff notification lands in
 * .data/mail.
 *
 * Runs against a store of its own, signed up and created through the UI like domains-admin.spec.ts.
 * Two reasons, both learned the hard way. A store created from here on already draws the reviews
 * section (DEFAULT_TEMPLATES.PRODUCT), so nothing has to be added to a theme and nothing has to be
 * put back — and a spec that never edits the shared demo store's live theme can neither be ruined
 * by theme-editor.spec.ts running beside it nor ruin it. It also means a run that stops half way
 * leaves nothing behind but one store, which afterAll deletes: there is no shared cached page left
 * claiming a rating for a review that no longer exists.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const OWNER = { name: "Reviews Tester", email: `e2e-reviews-${run}@example.com`, password: `pw-${run}-Aa1!` };
const STORE = { name: `Reviews ${run}`, handle: `reviews-${run}` };
const REVIEWS = `/store/${STORE.handle}/products/reviews`;
const THEMES = `/store/${STORE.handle}/online-store/themes`;
const STOREFRONT = storefrontUrl(STORE.handle);
const PRODUCT_TITLE = `Everyday Tee ${run}`;
const MAIL_DIR = path.join(process.cwd(), ".data/mail");

const REVIEWER = { name: `Ada ${run}`, email: `reviewer-${run}@example.com` };
const BODY = `The cotton is heavier than I expected, in the best way (${run}).`;
const HEADLINE = `Worth it ${run}`;
const REPLY = `Thanks for writing, we're glad it landed well (${run}).`;
const BOT_EMAIL = `bot-${run}@example.com`;

/** Read before anything is sent, so the sweep in afterAll never looks at the whole directory. */
const startedAt = Date.now() - 1000;
/** Every address this run involves: its own merchant (who gets the staff notice), its reviewer and its bot. */
const OURS = new Set([OWNER.email, REVIEWER.email, BOT_EMAIL]);

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const runJobs = () => execSync(`curl -s -m 120 -H "Authorization: Bearer ${process.env.CRON_SECRET}" http://localhost:3210/api/cron/jobs`, { encoding: "utf8" });
const reviewsBy = (email: string) => Number(sql(`select count(*) from "Review" r join organization o on o.id = r."storeId" where o.slug = '${STORE.handle}' and r.email = '${email}'`));

/** Everything this spec made belongs to one store and one account, and goes with them. */
test.afterAll(() => {
  sql(`delete from organization where slug = '${STORE.handle}'`);
  sql(`delete from "user" where email = '${OWNER.email}'`);
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(startedAt, (to) => to.some((address) => OURS.has(address)));
});

/** The Product JSON-LD of `url`, straight off the wire. */
async function productJsonLd(page: Page, url: string): Promise<Record<string, unknown>> {
  const html = await page.request.get(url).then((r) => r.text());
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1].replaceAll("\\u003c", "<")) as Record<string, unknown>);
  return blocks.find((b) => b["@type"] === "Product") ?? {};
}

/** Fill in the form on the product page. `honeypot` fills the input only a script would find. */
async function writeReview(page: Page, values: { email: string; honeypot?: string }) {
  await page.getByRole("radio", { name: /Excellent/ }).check();
  await page.getByLabel(/^Headline/).fill(HEADLINE);
  await page.getByLabel("Your review").fill(BODY);
  await page.getByLabel("Name", { exact: true }).fill(REVIEWER.name);
  await page.getByLabel("Email", { exact: true }).fill(values.email);
  if (values.honeypot) {
    // a person never sees this field, so nothing a person does can fill it — a script setting the
    // value is exactly what it is for, and React needs the native setter to notice
    await page.evaluate((value) => {
      const input = document.querySelector<HTMLInputElement>("[data-review-honeypot] input");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    }, values.honeypot);
  }
  // past MIN_DWELL_MS: a submission faster than a person can read the form is dropped as well
  await page.waitForTimeout(2_000);
  await page.getByRole("button", { name: "Submit review" }).click();
  await expect(page.getByText("Thanks — your review appears once the store has approved it.")).toBeVisible({ timeout: 60_000 });
}

test("a review: written on the storefront, approved in the admin, and then part of the product page", async ({ page }) => {
  test.setTimeout(420_000);

  // ── a merchant of their own, with one product to review ──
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

  const since = Date.now() - 1000;
  await page.goto(`/store/${STORE.handle}/products/new`);
  await page.getByLabel("Title", { exact: true }).fill(PRODUCT_TITLE);
  await page.getByLabel("Price", { exact: true }).fill("28.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product created")).toBeVisible({ timeout: 60_000 });
  const handle = sql(`select p.handle from "Product" p join organization o on o.id = p."storeId" where o.slug = '${STORE.handle}'`);
  expect(handle).not.toBe("");
  const PRODUCT_URL = `${STOREFRONT}/products/${handle}`;

  // ── a new store draws the section already: no theme editing, and nothing to put back ──
  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Customer reviews" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("No reviews yet. Be the first to write one.")).toBeVisible();
  // and with nothing published it advertises no rating
  expect(await productJsonLd(page, PRODUCT_URL)).not.toHaveProperty("aggregateRating");

  // ── a bot fills the hidden field, is thanked, and leaves nothing behind ──
  await writeReview(page, { email: BOT_EMAIL, honeypot: "http://spam.example" });
  expect(reviewsBy(BOT_EMAIL)).toBe(0);

  // ── and a shopper writes a real one ──
  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await writeReview(page, { email: REVIEWER.email });
  expect(reviewsBy(REVIEWER.email)).toBe(1);
  expect(sql(`select status from "Review" where email = '${REVIEWER.email}'`)).toBe("PENDING");

  // nothing about the page changed: it is not published, so there is nothing to show or to claim
  const pending = await page.request.get(PRODUCT_URL).then((r) => r.text());
  expect(pending).not.toContain(BODY);
  expect(await productJsonLd(page, PRODUCT_URL)).not.toHaveProperty("aggregateRating");

  // ── the admin finds it waiting ──
  await page.goto(REVIEWS);
  await expect(page.getByRole("heading", { name: "Reviews", level: 1 })).toBeVisible({ timeout: 60_000 });
  const row = page.locator("li[data-review-row]").filter({ hasText: REVIEWER.name });
  await expect(row).toBeVisible();
  await expect(row.getByText("Pending")).toBeVisible();
  await expect(row.getByText(BODY)).toBeVisible();
  await expect(row.getByRole("link", { name: PRODUCT_TITLE })).toBeVisible();
  // a guest review is never verified, however convincing the address it typed is
  await expect(row.getByText("Verified purchase")).toHaveCount(0);

  await row.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Review published")).toBeVisible({ timeout: 60_000 });

  // ── and the storefront shows it, with the rating, and says so in its JSON-LD ──
  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(BODY)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(HEADLINE)).toBeVisible();
  await expect(page.locator("[data-review-average]")).toHaveText("5.0");
  await expect(page.locator("[data-review-count]")).toHaveText("1 review");
  expect(await productJsonLd(page, PRODUCT_URL)).toHaveProperty("aggregateRating", { "@type": "AggregateRating", ratingValue: 5, reviewCount: 1, bestRating: 5, worstRating: 1 });
  // what the reviewer wrote is public; the address they left is the store's alone
  const live = await page.request.get(PRODUCT_URL).then((r) => r.text());
  expect(live).toContain(BODY);
  expect(live).not.toContain(REVIEWER.email);

  // ── the store answers under it ──
  await page.goto(REVIEWS);
  await row.getByRole("button", { name: "Reply" }).click();
  await row.getByRole("textbox", { name: `Reply to ${REVIEWER.name}` }).fill(REPLY);
  await row.getByRole("button", { name: "Save reply" }).click();
  await expect(page.getByText("Reply saved")).toBeVisible({ timeout: 60_000 });

  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-review-reply]")).toContainText(REPLY, { timeout: 60_000 });

  // ── hiding it takes the review and the rating away again ──
  await page.goto(REVIEWS);
  await row.getByRole("button", { name: "Hide" }).click();
  await expect(page.getByText("Review hidden")).toBeVisible({ timeout: 60_000 });

  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("No reviews yet. Be the first to write one.")).toBeVisible({ timeout: 60_000 });
  const hidden = await page.request.get(PRODUCT_URL).then((r) => r.text());
  expect(hidden).not.toContain(BODY);
  expect(await productJsonLd(page, PRODUCT_URL)).not.toHaveProperty("aggregateRating");

  // ── the staff heard about it: one email, and only for the review that was stored ──
  runJobs();
  const mail = readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .map((f) => JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string })
    .filter((m) => m.subject.includes(`review of ${PRODUCT_TITLE}`));
  expect(mail).toHaveLength(1);
  expect(mail[0].subject).toContain(`New 5-star review of ${PRODUCT_TITLE}`);
  expect(mail[0].html).toContain(REVIEWER.name);

  // ── and a merchant who wants the ratings but not the form only has to untick it ──
  await page.goto(THEMES);
  await page.getByRole("link", { name: "Customize" }).click();
  await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible({ timeout: 60_000 });
  await page.getByLabel("Template").selectOption("PRODUCT");
  const tree = page.getByRole("navigation", { name: "Sections" });
  await tree.getByRole("region", { name: "Product", exact: true }).getByRole("button", { name: "Product reviews" }).first().click();
  const settings = page.getByRole("complementary", { name: "Settings" });
  await settings.getByRole("checkbox", { name: "Let visitors write a review" }).uncheck();
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your changes are live")).toBeVisible({ timeout: 60_000 });

  await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Customer reviews" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Submit review" })).toHaveCount(0);
});
