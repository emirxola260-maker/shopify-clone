import { expect, test, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { storefrontUrl } from "./urls";

/**
 * Phase 1 "done when": a product with 3 options and an image created in the admin appears
 * on the storefront, is filterable and can be added to the cart; changing a tag moves it in
 * and out of an automated collection; storefront pages are invalidated on edit.
 * Uses the seeded demo store and its seed owner account (local test fixture).
 */
const OWNER = { email: "owner@example.com", password: "password123" };
const STOREFRONT = storefrontUrl("demo");

/** A small solid-color PNG generated in memory (no binary fixtures in the repo). */
function png(width: number, height: number, rgb: [number, number, number]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => rgb[i % 3])]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

async function addOptionValues(page: Page, option: string, values: string[]) {
  for (const v of values) {
    const input = page.getByLabel(`Add value to ${option}`);
    await input.fill(v);
    await input.press("Enter");
  }
}

/** Handles this run created in the shared demo store; removed again after the test. */
const created = { products: [] as string[], collections: [] as string[] };

test.afterEach(() => {
  if (!created.products.length && !created.collections.length) return;
  execSync(`pnpm exec tsx --conditions=react-server tests/support/cleanup-demo.ts '${JSON.stringify(created)}'`, { stdio: "ignore" });
  created.products = [];
  created.collections = [];
});

test("catalog: create product in admin, sell it on the storefront, automated collection follows tags", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const title = `E2E Jacket ${run}`;
  const handle = `e2e-jacket-${run}`;
  const tag = `e2e-${run}`;
  created.products.push(handle);
  created.collections.push(`e2e-tagged-${run}`);

  await login(page);

  // ── create the product ──
  await page.goto("/store/demo/products/new");
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByRole("textbox", { name: "Description" }).click();
  await page.keyboard.type("A light jacket for testing.");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "jacket.png", mimeType: "image/png", buffer: png(64, 64, [30, 90, 160]) });
  await expect(page.getByRole("button", { name: "Remove media" })).toHaveCount(1, { timeout: 15_000 });

  await page.getByRole("button", { name: "Add options like size or color" }).click();
  await addOptionValues(page, "Size", ["S", "M"]);
  await page.getByRole("button", { name: "Add another option" }).click();
  await page.getByLabel("Option name").nth(1).fill("Color");
  await addOptionValues(page, "Color", ["Red", "Blue"]);
  await page.getByRole("button", { name: "Add another option" }).click();
  await page.getByLabel("Option name").nth(2).fill("Material");
  await addOptionValues(page, "Material", ["Cotton"]);

  const variants = ["S / Red / Cotton", "S / Blue / Cotton", "M / Red / Cotton", "M / Blue / Cotton"];
  for (const v of variants) {
    await page.getByLabel(`Price of ${v}`).fill(v.startsWith("M") ? "59.00" : "49.00");
    await page.getByLabel(`Available of ${v}`).fill("5");
  }
  await page.getByLabel("Type").fill("Outerwear");
  const tags = page.getByRole("combobox", { name: "Tags" });
  await tags.fill(tag);
  await tags.press("Enter");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product created")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo\/products\/[0-9a-f-]{36}$/);
  const productUrl = page.url();
  // visited routes stay mounted but hidden (Activity); assert on the visible editor
  await expect(page.getByLabel(`Price of M / Blue / Cotton`).filter({ visible: true })).toHaveValue("59.00");
  await page.screenshot({ path: "test-results/phase1-01-product-editor.png", fullPage: true });

  // ── automated collection by tag ──
  await page.goto("/store/demo/products/collections/new");
  await page.getByLabel("Title", { exact: true }).fill(`E2E Tagged ${run}`);
  await page.getByLabel("Condition value").fill(tag);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Collection created")).toBeVisible();
  await expect(page.getByText(title)).toBeVisible();

  // ── storefront: product page, variant picker, add to cart ──
  await page.goto(`${STOREFRONT}/products/${handle}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await page.getByRole("button", { name: "M", exact: true }).click();
  await page.getByRole("button", { name: "Blue", exact: true }).click();
  await expect(page.getByText("$59.00").first()).toBeVisible();
  await page.getByRole("button", { name: "Add to cart" }).click();
  const drawer = page.getByRole("dialog", { name: "Your cart" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText(title)).toBeVisible();
  await expect(drawer.getByText("M / Blue / Cotton")).toBeVisible();
  await page.screenshot({ path: "test-results/phase1-02-cart-drawer.png", fullPage: false });

  // ── storefront: automated collection page + filter ──
  await page.goto(`${STOREFRONT}/collections/e2e-tagged-${run}`);
  await expect(page.getByRole("heading", { level: 3, name: title })).toBeVisible();
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByLabel("Outerwear").check();
  await expect(page).toHaveURL(/type=Outerwear/);
  await expect(page.getByRole("heading", { level: 3, name: title })).toBeVisible();
  await page.screenshot({ path: "test-results/phase1-03-collection.png", fullPage: true });

  // ── edit: drop the tag and rename; storefront follows ──
  await page.goto(productUrl);
  await page.getByRole("button", { name: `Remove ${tag}` }).click();
  await page.getByLabel("Title", { exact: true }).fill(`${title} Renamed`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product saved")).toBeVisible();

  await page.goto(`${STOREFRONT}/products/${handle}`);
  await expect(page.getByRole("heading", { level: 1, name: `${title} Renamed` })).toBeVisible();
  // the automated collection is rebuilt by a queued job kicked after the save; under a loaded dev
  // server that can take longer than one page load, so reload until it has caught up
  await expect
    .poll(
      async () => {
        await page.goto(`${STOREFRONT}/collections/e2e-tagged-${run}`);
        // the listing streams in after the shell, so `goto` resolving says nothing about it yet: wait
        // for the product count before reading the page, or a slow render reads as "still listed"
        await page.getByText(/^\d+ products?$/).first().waitFor({ timeout: 20_000 });
        return page.getByText("No products found").isVisible();
      },
      { message: "the renamed product leaves the tag collection", timeout: 60_000, intervals: [1000, 2000, 3000] },
    )
    .toBe(true);
});
