import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DOMAIN } from "./urls";

/**
 * Settings › Apps and API, end to end over real HTTP: mint a token in the admin, copy it from the
 * one-time panel, call both APIs with curl, and watch Revoke stop them.
 *
 * This is the only place the storefront catalog endpoints can be tested at all — they read through
 * "use cache" helpers, which throw outside a Next server — so the browser half and the curl half
 * belong in the same spec. Everything it creates in the demo store is removed afterwards.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const APPS = "/store/demo/settings/apps";
const PORT = ROOT_DOMAIN.split(":")[1] ?? "80";
const V = "2026-09";
const run = Date.now().toString(36);
const ADMIN_TOKEN_NAME = `E2E admin ${run}`;
const STOREFRONT_TOKEN_NAME = `E2E storefront ${run}`;
const PRODUCT_TITLE = `E2E API product ${run}`;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const storeId = () => sql(`select id from organization where slug = 'demo'`);

type ApiResponse = { status: number; headers: Map<string, string>; json: { data?: unknown; page?: unknown; error?: { type: string; message: string } } | null; text: string };

/** curl, so the call is the one a merchant's own integration would make — headers, Host and all. */
function api(path: string, opts: { method?: string; token?: string | null; host?: string; body?: unknown } = {}): ApiResponse {
  const args = ["-s", "-i", "-X", opts.method ?? (opts.body === undefined ? "GET" : "POST"), "-H", "Expect:"];
  if (opts.token) args.push("-H", `Authorization: Bearer ${opts.token}`);
  if (opts.host) args.push("-H", `Host: ${opts.host}`);
  if (opts.body !== undefined) args.push("-H", "Content-Type: application/json", "--data-binary", "@-");
  const quoted = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
  const raw = execSync(`curl ${quoted} "http://localhost:${PORT}${path}"`, {
    encoding: "utf8",
    input: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    maxBuffer: 32 * 1024 * 1024,
  });
  return parse(raw);
}

function parse(raw: string): ApiResponse {
  const split = raw.indexOf("\r\n\r\n");
  const head = split === -1 ? raw : raw.slice(0, split);
  const text = split === -1 ? "" : raw.slice(split + 4);
  const lines = head.split("\r\n");
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const at = line.indexOf(":");
    if (at > 0) headers.set(line.slice(0, at).toLowerCase().trim(), line.slice(at + 1).trim());
  }
  let json: ApiResponse["json"] = null;
  try {
    json = JSON.parse(text) as ApiResponse["json"];
  } catch {
    json = null;
  }
  return { status: Number(lines[0]?.split(" ")[1] ?? 0), headers, json, text };
}

test.afterAll(() => {
  const store = storeId();
  sql(`delete from "AccessToken" where "storeId" = '${store}' and name like 'E2E %${run}'`);
  sql(`delete from "Event" where "storeId" = '${store}' and action like 'token%' and message like '%${run}%'`);
  sql(`delete from "CartLine" where "cartId" in (select id from "Cart" where "storeId" = '${store}' and note = 'e2e-${run}')`);
  sql(`delete from "Cart" where "storeId" = '${store}' and note = 'e2e-${run}'`);
  // the product was renamed by the PUT step, so match the prefix; its inventory items are not cascaded
  const items = sql(`select v."inventoryItemId" from "ProductVariant" v join "Product" p on p.id = v."productId" where p."storeId" = '${store}' and p.title like '${PRODUCT_TITLE}%'`);
  sql(`delete from "Product" where "storeId" = '${store}' and title like '${PRODUCT_TITLE}%'`);
  if (items) sql(`delete from "InventoryItem" where id in ('${items.split("\n").join("','")}')`);
});

async function login(page: Page) {
  await page.goto(`/login?next=${encodeURIComponent(APPS)}`);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`${APPS}$`), { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Apps and API", level: 1 })).toBeVisible({ timeout: 60_000 });
}

/** Create a token through the dialog and read it out of the one-time panel. */
async function createToken(page: Page, kind: "Admin" | "Storefront", name: string, scopes: string[] = []) {
  await page.getByRole("button", { name: `Create ${kind} API token` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Token name").fill(name);
  for (const scope of scopes) await dialog.getByRole("checkbox", { name: scope }).click();
  await dialog.getByRole("button", { name: "Create token" }).click();
  const secret = page.locator("output[aria-label='New access token']");
  await expect(secret).toBeVisible();
  const token = (await secret.innerText()).trim();
  expect(token).toMatch(kind === "Admin" ? /^shca_[0-9A-Za-z]{40}$/ : /^shcs_[0-9A-Za-z]{40}$/);
  return token;
}

test("the Admin API: a token created in Settings reads and writes the store, until it is revoked", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page);

  const token = await createToken(page, "Admin", ADMIN_TOKEN_NAME, ["Products: View", "Products: Manage"]);
  // the screen shows only the last four characters from here on
  await expect(page.getByRole("table", { name: "Admin API tokens" }).getByText(`shca_…${token.slice(-4)}`)).toBeVisible();

  // ── it reads this store's products, and says what is left of its rate window ──
  const listed = api(`/api/admin/${V}/products?pageSize=2`, { token });
  expect(listed.status).toBe(200);
  expect(Number(listed.headers.get("x-ratelimit-remaining"))).toBeGreaterThanOrEqual(0);
  expect(listed.headers.get("x-ratelimit-limit")).toBe("120");
  expect(listed.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const rows = (listed.json?.data ?? []) as { id: string; title: string }[];
  expect(rows.length).toBeGreaterThan(0);
  expect(listed.json?.page).toMatchObject({ pageSize: 2 });
  // a page size past the maximum is clamped to it, not quietly reset to the default
  expect(api(`/api/admin/${V}/products?pageSize=1000`, { token }).json?.page).toMatchObject({ pageSize: 250 });
  const demoProductIds = sql(`select id from "Product" where "storeId" = '${storeId()}'`).split("\n");
  for (const row of rows) expect(demoProductIds).toContain(row.id);

  // ── with no token at all it is a 401, in the same envelope ──
  const anonymous = api(`/api/admin/${V}/products`);
  expect(anonymous.status).toBe(401);
  expect(anonymous.json?.error?.type).toBe("unauthorized");

  // ── the token decides which store answers, so another store's address changes nothing ──
  const elsewhere = api(`/api/admin/${V}/products?pageSize=2`, { token, host: `some-other-store.${ROOT_DOMAIN}` });
  expect(elsewhere.status).toBe(200);
  expect(((elsewhere.json?.data ?? []) as { id: string }[]).map((r) => r.id)).toEqual(rows.map((r) => r.id));

  // ── a version nobody serves is a 404 ──
  expect(api(`/api/admin/2020-01/products`, { token }).status).toBe(404);

  // ── it creates a product, and the admin list shows it ──
  const created = api(`/api/admin/${V}/products`, {
    token,
    body: {
      title: PRODUCT_TITLE,
      handle: "",
      descriptionHtml: "<p>Made over HTTP.</p>",
      status: "DRAFT",
      vendor: "E2E",
      productType: "Test",
      tags: [],
      seoTitle: null,
      seoDescription: null,
      templateSuffix: null,
      options: [],
      variants: [
        {
          optionValues: [],
          price: 1500,
          compareAtPrice: null,
          unitCost: null,
          sku: `E2E-${run}`,
          barcode: null,
          taxable: true,
          inventoryPolicy: "DENY",
          tracked: true,
          requiresShipping: true,
          weightGrams: 100,
          weightUnit: "GRAMS",
          mediaFileId: null,
          inventory: [],
        },
      ],
      mediaFileIds: [],
      collectionIds: [],
    },
  });
  expect(created.status).toBe(201);
  const productId = (created.json?.data as { id: string }).id;
  expect(created.headers.get("location")).toBe(`/api/admin/${V}/products/${productId}`);

  await page.goto(`/store/demo/products?q=${encodeURIComponent(PRODUCT_TITLE)}`);
  await expect(page.getByText(PRODUCT_TITLE).first()).toBeVisible({ timeout: 60_000 });

  // ── GET hands back the document PUT takes, so a client can round-trip one field ──
  const one = api(`/api/admin/${V}/products/${productId}`, { token });
  expect(one.status).toBe(200);
  const document = (one.json?.data as { handle: string; document: Record<string, unknown> }).document;
  const handleBefore = (one.json?.data as { handle: string }).handle;
  const put = api(`/api/admin/${V}/products/${productId}`, { token, method: "PUT", body: { ...document, title: `${PRODUCT_TITLE} v2` } });
  expect(put.status).toBe(200);
  expect(sql(`select title, handle, vendor from "Product" where id = '${productId}'`)).toBe(`${PRODUCT_TITLE} v2|${handleBefore}|E2E`);

  // ── a partial replace is refused rather than blanking what it left out ──
  const partial = api(`/api/admin/${V}/products/${productId}`, { token, method: "PUT", body: { title: "Half" } });
  expect(partial.status).toBe(422);
  expect(sql(`select vendor from "Product" where id = '${productId}'`)).toBe("E2E");

  // ── a scope it does not hold is a 403 naming the scope ──
  const orders = api(`/api/admin/${V}/orders`, { token });
  expect(orders.status).toBe(403);
  expect(orders.json?.error?.message).toContain("orders:read");

  // ── rotating it in the admin hands back a new secret and stops the old one at once ──
  await page.goto(APPS);
  await page.getByRole("button", { name: `Rotate ${ADMIN_TOKEN_NAME}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Rotate token" }).click();
  const rotatedPanel = page.locator("output[aria-label='New access token']");
  await expect(rotatedPanel).toBeVisible();
  const rotated = (await rotatedPanel.innerText()).trim();
  expect(rotated).toMatch(/^shca_[0-9A-Za-z]{40}$/);
  expect(rotated).not.toBe(token);
  expect(api(`/api/admin/${V}/products`, { token }).status).toBe(401);
  // the new one carries the same scopes under the same name
  expect(api(`/api/admin/${V}/products`, { token: rotated }).status).toBe(200);
  expect(api(`/api/admin/${V}/orders`, { token: rotated }).status).toBe(403);

  // ── and revoking it in the admin stops both calls at once ──
  await page.goto(APPS);
  await page.getByRole("button", { name: `Revoke ${ADMIN_TOKEN_NAME}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
  await expect(page.getByText(`“${ADMIN_TOKEN_NAME}” revoked`)).toBeVisible();

  const afterRevoke = api(`/api/admin/${V}/products`, { token: rotated });
  expect(afterRevoke.status).toBe(401);
  expect(afterRevoke.json?.error).toMatchObject({ type: "unauthorized", message: "That token has been revoked" });
  expect(api(`/api/admin/${V}/products/${productId}`, { token: rotated }).status).toBe(401);

  // the product it made is still the store's; the spec removes it afterwards
  await page.goto(`/store/demo/products?q=${encodeURIComponent(PRODUCT_TITLE)}`);
  await expect(page.getByText(`${PRODUCT_TITLE} v2`).first()).toBeVisible();
});

test("the Storefront API: a public token reads the published catalog and builds a cart", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page);
  const token = await createToken(page, "Storefront", STOREFRONT_TOKEN_NAME);
  await expect(page.getByRole("table", { name: "Storefront API tokens" }).getByText(`shcs_…${token.slice(-4)}`)).toBeVisible();

  // ── a browser preflights every call that carries a bearer, so the full answer matters ──
  const preflight = api(`/api/storefront/${V}/products`, { method: "OPTIONS" });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
  expect(preflight.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
  expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");

  // ── the published catalog, through the same queries the theme uses ──
  const catalog = api(`/api/storefront/${V}/products?pageSize=5`, { token });
  expect(catalog.status).toBe(200);
  expect(catalog.headers.get("access-control-allow-origin")).toBe("*");
  expect(catalog.headers.get("x-ratelimit-limit")).toBe("600");
  // the body is chosen by the bearer, so no shared cache may keep it and Vary says so out loud
  expect(catalog.headers.get("cache-control")).toContain("private");
  expect(catalog.headers.get("cache-control")).not.toContain("public");
  expect(catalog.headers.get("vary")?.toLowerCase()).toContain("authorization");
  const products = (catalog.json?.data ?? []) as { handle: string; title: string; firstVariantId: string | null; available: boolean }[];
  expect(products.length).toBeGreaterThan(0);
  const sellable = products.find((p) => p.available && p.firstVariantId);
  expect(sellable, "the demo store has something in stock").toBeTruthy();

  const one = api(`/api/storefront/${V}/products/${sellable!.handle}`, { token });
  expect(one.status).toBe(200);
  expect(one.headers.get("cache-control")).toContain("private");
  expect((one.json?.data as { title: string }).title).toBe(sellable!.title);
  expect(api(`/api/storefront/${V}/products/not-a-real-handle-${run}`, { token }).status).toBe(404);

  const collections = api(`/api/storefront/${V}/collections`, { token });
  expect(collections.status).toBe(200);
  expect(collections.headers.get("cache-control")).toContain("private");
  const firstCollection = (collections.json?.data as { handle: string }[])[0];
  if (firstCollection) expect(api(`/api/storefront/${V}/collections/${firstCollection.handle}?sort=price-ascending`, { token }).status).toBe(200);

  // ── and a cart, handed off to the store's own checkout ──
  const cart = api(`/api/storefront/${V}/cart`, { token, body: { lines: [{ variantId: sellable!.firstVariantId, quantity: 1 }], note: `e2e-${run}` } });
  expect(cart.status).toBe(201);
  const created = cart.json?.data as { id: string; itemCount: number; checkoutUrl: string };
  expect(created.itemCount).toBe(1);
  expect(created.checkoutUrl).toContain("/checkouts/recover/");
  expect(JSON.stringify(created)).not.toContain("@");

  const added = api(`/api/storefront/${V}/cart/${created.id}/lines`, { token, body: { variantId: sellable!.firstVariantId, quantity: 1 } });
  expect(added.status).toBe(200);
  expect((added.json?.data as { itemCount: number }).itemCount).toBe(2);

  const read = api(`/api/storefront/${V}/cart/${created.id}`, { token });
  expect(read.status).toBe(200);
  const lineId = (read.json?.data as { lines: { id: string }[] }).lines[0].id;
  expect(api(`/api/storefront/${V}/cart/${created.id}/lines/${lineId}`, { token, method: "DELETE" }).status).toBe(200);

  // ── a storefront token cannot reach the Admin API ──
  const admin = api(`/api/admin/${V}/products`, { token });
  expect(admin.status).toBe(401);
  expect(admin.json?.error?.message).toContain("Storefront API");

  // ── revoking it closes the catalog too ──
  await page.goto(APPS);
  await page.getByRole("button", { name: `Revoke ${STOREFRONT_TOKEN_NAME}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
  await expect(page.getByText(`“${STOREFRONT_TOKEN_NAME}” revoked`)).toBeVisible();
  expect(api(`/api/storefront/${V}/products`, { token }).status).toBe(401);
});
