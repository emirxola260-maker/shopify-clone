import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Phase 4 "done when": rearranging the home page in the theme editor changes the live storefront
 * once it is published — and not before. Uses the seeded demo store and its seed owner account
 * (local test fixture); the home template is put back the way it was at the end.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const THEMES = "/store/demo/online-store/themes";
const STOREFRONT = storefrontUrl("demo");

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const themeId = () => sql(`select t.id from "Theme" t join organization o on o.id = t."storeId" where o.slug = 'demo' and t.role = 'MAIN'`);
const homeTemplate = () => sql(`select "sectionsJson" from "ThemeTemplate" where "themeId" = '${themeId()}' and "templateType" = 'INDEX' and suffix = ''`);

let original: string;

test.beforeAll(() => {
  original = homeTemplate();
});

/**
 * A safety net for a run that stopped half way: the test itself publishes the original order back,
 * which is what also clears the storefront's cached copy.
 */
test.afterAll(() => {
  sql(`delete from "Theme" where "storeId" in (select id from organization where slug = 'demo') and role <> 'MAIN'`);
  const id = themeId();
  sql(`update "ThemeTemplate" set "sectionsJson" = '${original.replace(/'/g, "''")}', "draftJson" = null where "themeId" = '${id}' and "templateType" = 'INDEX' and suffix = ''`);
  sql(`update "ThemeTemplate" set "draftJson" = null where "themeId" = '${id}'`);
  sql(`update "ThemeSectionGroup" set "draftJson" = null where "themeId" = '${id}'`);
  sql(`update "Theme" set "draftSettings" = null, "draftUpdatedAt" = null where id = '${id}'`);
  sql(`delete from "Event" where action = 'theme_published' and "subjectId" in (select id from organization where slug = 'demo')`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(THEMES)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${THEMES}$`), { timeout: 60_000 });
}

/** The section types the storefront renders on the home page, in order. */
async function liveOrder(page: Page) {
  await page.goto(STOREFRONT, { waitUntil: "domcontentloaded" });
  await expect(page.locator("main [data-section-type]").first()).toBeVisible();
  return page.locator("main [data-section-type]").evaluateAll((els) => els.map((e) => e.getAttribute("data-section-type")));
}

test("the editor moves a home section, and the storefront follows once it is published", async ({ page }) => {
  test.setTimeout(240_000);
  const before = await liveOrder(page);
  expect(before.length).toBeGreaterThan(2);

  await login(page);
  await page.getByRole("link", { name: "Customize" }).click();
  await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible({ timeout: 60_000 });
  const tree = page.getByRole("navigation", { name: "Sections" });
  await expect(tree.getByText("Home page")).toBeVisible();

  // the preview draws the same sections as the live store
  const frame = page.frameLocator('iframe[title="Theme preview"]');
  await expect(frame.locator("main [data-section-type]").first()).toBeVisible({ timeout: 60_000 });

  // move the second home section to the top
  const home = tree.getByRole("region", { name: "Home page" });
  const moved = before[1];
  await home.getByRole("button", { name: /^Move .* up$/ }).nth(1).click();
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 30_000 });

  // the storefront hasn't changed yet
  expect(await liveOrder(page)).toEqual(before);

  // publish, and it has
  await page.goBack();
  await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your changes are live")).toBeVisible({ timeout: 30_000 });

  const after = await liveOrder(page);
  expect(after[0]).toBe(moved);
  expect(after).toEqual([before[1], before[0], ...before.slice(2)]);
  expect(after).not.toEqual(before);

  // put it back the way the demo store had it, the same way round
  await page.goBack();
  await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible({ timeout: 60_000 });
  await tree.getByRole("region", { name: "Home page" }).getByRole("button", { name: /^Move .* down$/ }).first().click();
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Your changes are live")).toBeVisible({ timeout: 30_000 });
  expect(await liveOrder(page)).toEqual(before);
});

test("a section can be added, filled in, hidden and removed", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page);
  await page.getByRole("link", { name: "Customize" }).click();
  const tree = page.getByRole("navigation", { name: "Sections" });
  await expect(tree).toBeVisible({ timeout: 60_000 });
  const frame = page.frameLocator('iframe[title="Theme preview"]');

  // add a Rich text section to the home page and write a heading
  const home = tree.getByRole("region", { name: "Home page" });
  await home.getByRole("button", { name: "Add section" }).click();
  await home.getByRole("list", { name: "Sections for Home page" }).getByRole("button", { name: "Rich text", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Settings" }).getByRole("heading", { name: "Rich text" })).toBeVisible();
  const settings = page.getByRole("complementary", { name: "Settings" });
  await settings.getByRole("textbox", { name: "Heading" }).first().fill("Made in the studio");
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Made in the studio")).toBeVisible({ timeout: 30_000 });

  // it is only in the draft
  await expect(page.getByText("Unpublished draft").or(page.getByText("Draft saved"))).toBeVisible();
  const liveHtml = await page.request.get(STOREFRONT).then((r) => r.text());
  expect(liveHtml).not.toContain("Made in the studio");

  // hide it: the preview drops it again
  await home.getByRole("button", { name: /^Hide Rich text$/ }).last().click();
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Made in the studio")).toHaveCount(0, { timeout: 30_000 });

  // and throwing the draft away leaves the theme as it was
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(tree).toBeVisible({ timeout: 60_000 });
  await expect(home.getByText("Rich text")).toHaveCount(1); // only the seeded one
  expect(sql(`select count(*) from "ThemeTemplate" where "themeId" = '${themeId()}' and "draftJson" is not null`)).toBe("0");
});

test("the theme library: duplicate, rename, publish and delete", async ({ page }) => {
  test.setTimeout(240_000);
  const liveId = themeId();
  const liveBefore = sql(`select name from "Theme" where id = '${liveId}'`);
  await login(page);

  // ── a copy to work on ──
  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  await expect(page.getByText(`“Copy of ${liveBefore}” added to your library`)).toBeVisible();
  const copy = page.getByRole("listitem").filter({ hasText: `Copy of ${liveBefore}` });
  await expect(copy).toBeVisible();
  // the copy carries the live theme's templates
  const copyId = sql(`select id from "Theme" where "storeId" in (select id from organization where slug = 'demo') and role = 'UNPUBLISHED' order by "createdAt" desc limit 1`);
  expect(sql(`select count(*) from "ThemeTemplate" where "themeId" = '${copyId}'`)).toBe(sql(`select count(*) from "ThemeTemplate" where "themeId" = '${liveId}'`));

  // ── renamed ──
  await copy.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Autumn refresh");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Theme renamed")).toBeVisible();
  const renamed = page.getByRole("listitem").filter({ hasText: "Autumn refresh" });
  await expect(renamed).toBeVisible();

  // ── made live, and the one it replaced lands in the library ──
  await renamed.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("“Autumn refresh” is now your live theme")).toBeVisible();
  expect(sql(`select name from "Theme" where "storeId" in (select id from organization where slug = 'demo') and role = 'MAIN'`)).toBe("Autumn refresh");
  const old = page.getByRole("listitem").filter({ hasText: liveBefore });
  await expect(old).toBeVisible();
  // and the storefront still draws, now from the copy
  expect((await liveOrder(page)).length).toBeGreaterThan(0);

  // ── put the original back, then the copy can go ──
  await page.goto(THEMES);
  await old.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText(`“${liveBefore}” is now your live theme`)).toBeVisible();
  await renamed.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("“Autumn refresh” deleted")).toBeVisible();
  expect(sql(`select count(*) from "Theme" where "storeId" in (select id from organization where slug = 'demo')`)).toBe("1");
  expect(themeId()).toBe(liveId);
});
