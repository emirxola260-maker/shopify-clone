import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { storefrontUrl } from "./urls";

/**
 * Online Store › the CMS: a page, a blog with a post, and a URL redirect — each one written in the
 * admin and then read back from the storefront it publishes to. Uses the seeded demo store and its
 * seed owner account (local test fixture); everything it writes is deleted again at the end.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const STOREFRONT = storefrontUrl("demo");
const run = Date.now().toString(36);
const PAGE_HANDLE = `e2e-shipping-${run}`;
const BLOG_HANDLE = `e2e-news-${run}`;
const POST_HANDLE = `e2e-first-post-${run}`;
const OLD_PATH = `/e2e-old-${run}`;

test.describe.configure({ mode: "serial" });

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

test.afterAll(() => {
  sql(`delete from "Article" where handle like 'e2e-%-${run}'`);
  sql(`delete from "Blog" where handle = '${BLOG_HANDLE}'`);
  sql(`delete from "Page" where handle like 'e2e-%-${run}'`);
  sql(`delete from "UrlRedirect" where path like '/e2e-%-${run}'`);
  sql(`delete from "Event" where message like '%${run}%'`);
});

async function login(page: Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  // the first visit may wait for the dev server to compile the page
  await expect(page).toHaveURL(new RegExp(`${next}$`), { timeout: 60_000 });
}

const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" });

test("pages: write one, read it on the storefront, hide it, delete it", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "/store/demo/online-store/pages");
  await expect(page.getByRole("heading", { name: "Pages", level: 1 })).toBeVisible();

  await page.getByRole("link", { name: "Add page" }).first().click();
  await expect(page.getByRole("heading", { name: "Add page", level: 1 })).toBeVisible();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(`Shipping and returns ${run}`);
  await page.getByRole("textbox", { name: "Content" }).fill("Orders ship within two business days.");
  await page.getByRole("textbox", { name: "URL handle" }).fill(PAGE_HANDLE);
  await page.getByRole("textbox", { name: "Page title" }).fill(`Shipping ${run}`);
  await page.getByRole("textbox", { name: "Description" }).fill("How long orders take to arrive.");
  await saveBar(page).click();
  await expect(page.getByText("Page created")).toBeVisible();
  // the form navigates to the saved page: "new" would still be the form we came from
  await expect(page).toHaveURL(/\/online-store\/pages\/(?!new$)[a-z0-9-]+$/i);
  const editUrl = page.url();

  // ── on the storefront ──
  await page.goto(`${STOREFRONT}/pages/${PAGE_HANDLE}`);
  await expect(page.getByRole("heading", { name: `Shipping and returns ${run}`, level: 1 })).toBeVisible();
  await expect(page.getByText("Orders ship within two business days.")).toBeVisible();
  await expect(page).toHaveTitle(new RegExp(`Shipping ${run}`));

  // ── hidden pages are gone from the storefront ──
  await page.goto(editUrl);
  await page.getByRole("radio", { name: "Hidden" }).check();
  await saveBar(page).click();
  await expect(page.getByText("Page saved")).toBeVisible();
  await page.goto(`${STOREFRONT}/pages/${PAGE_HANDLE}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // ── visible again, then deleted ──
  await page.goto(editUrl);
  await page.getByRole("radio", { name: "Visible" }).check();
  await saveBar(page).click();
  await expect(page.getByText("Page saved")).toBeVisible();
  await page.goto(`${STOREFRONT}/pages/${PAGE_HANDLE}`);
  await expect(page.getByRole("heading", { name: `Shipping and returns ${run}`, level: 1 })).toBeVisible();

  await page.goto(editUrl);
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/online-store\/pages$/);
  await expect(page.getByRole("heading", { name: "No pages yet" })).toBeVisible();
  expect(sql(`select count(*) from "Page" where handle = '${PAGE_HANDLE}'`)).toBe("0");
});

test("blogs: create a blog, publish a post, read the blog and the post on the storefront", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, "/store/demo/online-store/blogs");
  await expect(page.getByRole("heading", { name: "Blog posts", level: 1 })).toBeVisible();

  // ── the blog the post lives in ──
  await page.getByRole("link", { name: "Manage blogs" }).click();
  await expect(page.getByRole("heading", { name: "Blogs", level: 1 })).toBeVisible();
  // and the screen does not promise a comment setting one element above the table that says
  // comments aren't available
  await expect(page.getByText("comment setting")).toHaveCount(0);
  await page.getByRole("button", { name: "Create blog" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(`E2E news ${run}`);
  await dialog.getByRole("textbox", { name: "URL handle" }).fill(BLOG_HANDLE);
  // comments are not built, so "off" is the only setting the form offers and the only one it writes
  await expect(dialog.getByLabel("Comments")).toHaveValue("CLOSED");
  await expect(dialog.getByLabel("Comments").getByRole("option")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`Blog “E2E news ${run}” created`)).toBeVisible();
  await expect(page.getByRole("table", { name: "Blogs" }).getByText(`E2E news ${run}`)).toBeVisible();
  await expect(page.getByRole("table", { name: "Blogs" }).getByRole("row", { name: new RegExp(`E2E news ${run}`) }).getByText("Comments are off")).toBeVisible();
  await expect(page.getByText("Comments aren’t available yet", { exact: false })).toBeVisible();

  // ── a post in it ──
  await page.getByRole("link", { name: "All posts" }).click();
  await page.getByRole("link", { name: "Add blog post" }).first().click();
  await expect(page.getByRole("heading", { name: "Add blog post", level: 1 })).toBeVisible();
  await page.getByLabel("Blog", { exact: true }).selectOption({ label: `E2E news ${run}` });
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(`Our first post ${run}`);
  await page.getByRole("textbox", { name: "Content" }).fill("We opened the shop today. Here is what we are making first.");
  await page.getByRole("textbox", { name: "Excerpt" }).fill("What we are making first.");
  await page.getByRole("textbox", { name: "URL handle" }).fill(POST_HANDLE);
  await page.getByRole("textbox", { name: "Author" }).fill("Demo Owner");
  const tags = page.getByRole("combobox", { name: "Tags" });
  await tags.fill("news");
  await tags.press("Enter");
  await tags.fill("studio");
  await tags.press("Enter");
  await saveBar(page).click();
  await expect(page.getByText("Blog post created")).toBeVisible();
  await expect(page).toHaveURL(/\/online-store\/blogs\/(?!new$)[a-z0-9-]+$/i);
  const postUrl = page.url();

  // ── the blog and the post on the storefront ──
  await page.goto(`${STOREFRONT}/blogs/${BLOG_HANDLE}`);
  await expect(page.getByRole("heading", { name: `E2E news ${run}`, level: 1 })).toBeVisible();
  await expect(page.getByText("What we are making first.")).toBeVisible();
  await page.getByRole("link", { name: `Our first post ${run}` }).click();
  await expect(page).toHaveURL(`${STOREFRONT}/blogs/${BLOG_HANDLE}/${POST_HANDLE}`);
  await expect(page.getByRole("heading", { name: `Our first post ${run}`, level: 1 })).toBeVisible();
  await expect(page.getByText("We opened the shop today.")).toBeVisible();
  const byline = page.locator("article p").first();
  await expect(byline).toContainText(`E2E news ${run}`);
  await expect(byline).toContainText("Demo Owner");

  // a tag leads back to the blog, filtered
  await page.getByRole("link", { name: "studio", exact: true }).click();
  await expect(page).toHaveURL(`${STOREFRONT}/blogs/${BLOG_HANDLE}?tag=studio`);
  await expect(page.getByText("Tagged “studio”")).toBeVisible();
  await expect(page.getByRole("link", { name: `Our first post ${run}` })).toBeVisible();

  // ── hidden posts leave the storefront ──
  await page.goto(postUrl);
  await page.getByRole("radio", { name: "Hidden" }).check();
  await saveBar(page).click();
  await expect(page.getByText("Blog post saved")).toBeVisible();
  await page.goto(`${STOREFRONT}/blogs/${BLOG_HANDLE}/${POST_HANDLE}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto(`${STOREFRONT}/blogs/${BLOG_HANDLE}`);
  await expect(page.getByText("No posts yet.")).toBeVisible();

  // ── deleting the blog takes its post with it ──
  await page.goto("/store/demo/online-store/blogs/manage");
  await page
    .getByRole("row", { name: new RegExp(`E2E news ${run}`) })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByRole("alertdialog").getByText("Its 1 post will be deleted too.")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`“E2E news ${run}” deleted`)).toBeVisible();
  expect(sql(`select count(*) from "Blog" where handle = '${BLOG_HANDLE}'`)).toBe("0");
  expect(sql(`select count(*) from "Article" where handle = '${POST_HANDLE}'`)).toBe("0");
});

test("redirects: an old address lands on the product it moved to", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "/store/demo/online-store/redirects");
  await expect(page.getByRole("heading", { name: "URL redirects", level: 1 })).toBeVisible();

  // nothing is there yet, so the address 404s
  await page.goto(`${STOREFRONT}${OLD_PATH}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  await page.goto("/store/demo/online-store/redirects");
  await page.getByRole("button", { name: "Create redirect" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Redirect from" }).fill(OLD_PATH);
  await dialog.getByRole("textbox", { name: "Redirect to" }).fill("/nowhere at all");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Enter a path like /new-page or a full https:// address")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Redirect to" }).fill("/products/stoneware-mug");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`${OLD_PATH} now redirects`)).toBeVisible();
  await expect(page.getByRole("table", { name: "URL redirects" }).getByText(OLD_PATH)).toBeVisible();

  // the same path twice is refused
  await page.getByRole("button", { name: "Create redirect" }).first().click();
  await dialog.getByRole("textbox", { name: "Redirect from" }).fill(OLD_PATH);
  await dialog.getByRole("textbox", { name: "Redirect to" }).fill("/collections/all");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`A redirect for ${OLD_PATH} already exists`)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // ── the storefront follows it ──
  await page.goto(`${STOREFRONT}${OLD_PATH}`);
  await expect(page).toHaveURL(`${STOREFRONT}/products/stoneware-mug`);
  await expect(page.getByRole("heading", { name: "Stoneware mug", level: 1 })).toBeVisible();

  // ── selecting it and deleting brings the 404 back ──
  await page.goto("/store/demo/online-store/redirects");
  await page.getByRole("checkbox", { name: `Select ${OLD_PATH}` }).check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("1 redirect deleted")).toBeVisible();
  expect(sql(`select count(*) from "UrlRedirect" where path = '${OLD_PATH}'`)).toBe("0");
  await page.goto(`${STOREFRONT}${OLD_PATH}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
