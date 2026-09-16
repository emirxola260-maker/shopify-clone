import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";

/**
 * Settings › Webhooks, end to end with a real receiver.
 *
 * The point of the whole area in one spec: before an endpoint exists, saving a product sends
 * nothing at all; with one registered, the same save delivers exactly one signed POST that this
 * spec verifies with the secret it was shown once; a receiver answering 500 leaves a delivery the
 * merchant can read and retry; and deleting the endpoint puts the store back to sending nothing.
 *
 * On a store of its own (the tests/e2e/domains-admin.spec.ts pattern): an endpoint is store-wide
 * behaviour, and pointing the shared demo store's writes at a socket would follow the other suites
 * around. The receiver listens on 127.0.0.1, which the SSRF guard only allows because
 * WEBHOOK_ALLOW_HTTP and WEBHOOK_ALLOW_PRIVATE_HOSTS are set in .env.local for development.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const EMAIL = `e2e-webhooks-${run}@example.com`;
const PASSWORD = `pw-${run}-Aa1!`;
const STORE = { name: `Webhooks ${run}`, handle: `webhooks-${run}` };

type Received = { topic: string; signature: string; body: string; eventId: string; attempt: string; test: string | undefined };

let server: Server;
let port = 0;
let received: Received[] = [];
let status = 200;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

const header = (req: IncomingMessage, name: string) => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

test.beforeAll(async () => {
  // .env.local is git-ignored, so on a fresh checkout these two are simply absent and the SSRF guard
  // refuses this spec's 127.0.0.1 receiver with a message about https that explains nothing. Say what
  // to do instead of failing halfway through a 300-second test.
  const missing = ["WEBHOOK_ALLOW_HTTP", "WEBHOOK_ALLOW_PRIVATE_HOSTS"].filter((name) => process.env[name] !== "1" && process.env[name] !== "true");
  if (missing.length > 0) {
    throw new Error(`Set ${missing.join(" and ")} to 1 in .env.local (development only — see .env.example) and restart the dev server: this spec's receiver listens on 127.0.0.1.`);
  }

  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({
        topic: header(req, "x-shopcraft-topic") ?? "",
        signature: header(req, "x-shopcraft-hmac-sha256") ?? "",
        eventId: header(req, "x-shopcraft-event-id") ?? "",
        attempt: header(req, "x-shopcraft-attempt") ?? "",
        test: header(req, "x-shopcraft-test"),
        body,
      });
      res.writeHead(status, { "content-type": "text/plain" });
      res.end(status === 200 ? "ok" : "the receiver is having a bad day");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  sql(`delete from organization where slug = '${STORE.handle}'`);
  sql(`delete from "user" where email = '${EMAIL}'`);
});

/** Create a product through the admin, which is the write the endpoint is subscribed to. */
async function saveProduct(page: Page, title: string) {
  await page.goto(`/store/${STORE.handle}/products/new`);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Product created")).toBeVisible({ timeout: 60_000 });
}

const deliveryCount = () => Number(sql(`select count(*) from "WebhookDelivery" d join organization o on o.id = d."storeId" where o.slug = '${STORE.handle}'`));

test("webhooks: nothing until an endpoint exists, one signed POST once it does, and nothing again after it goes", async ({ page }) => {
  test.setTimeout(300_000);
  const endpoint = `http://127.0.0.1:${port}/hook`;

  // ── a store of its own ──
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Webhooks Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  // ── before any endpoint exists, a product save sends nothing at all ──
  await saveProduct(page, "Before Webhooks");
  expect(received).toHaveLength(0);
  expect(deliveryCount()).toBe(0);

  await page.goto(`/store/${STORE.handle}/settings/webhooks`);
  await expect(page.getByRole("heading", { name: "Webhooks", level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("No endpoints yet")).toBeVisible();

  // ── an address the guard refuses ──
  await page.getByRole("button", { name: "Add endpoint" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("URL").fill("notaurl");
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  await expect(dialog.getByText("Start with https://")).toBeVisible();

  // ── and the receiver this spec is running ──
  await dialog.getByLabel("Event").selectOption("PRODUCTS_CREATE");
  await dialog.getByLabel("URL").fill(endpoint);
  await dialog.getByRole("button", { name: "Add endpoint" }).click();

  // the signing secret is shown once, here
  const secret = (await page.getByTestId("webhook-secret").innerText()).trim();
  expect(secret).toMatch(/^whsec_/);
  const last4 = secret.slice(-4);

  // and after a reload only its last four characters are left
  await page.reload();
  await expect(page.getByText(`signing secret ends in ${last4}`)).toBeVisible();
  await expect(page.getByTestId("webhook-secret")).toHaveCount(0);
  expect(await page.content()).not.toContain(secret);

  // ── Send test goes through the same queue, signature and headers ──
  await page.getByRole("button", { name: "Send test" }).click();
  await expect.poll(() => received.filter((r) => r.test === "true").length, { message: "the test delivery arrives", timeout: 60_000 }).toBe(1);
  await page.reload();
  const deliveries = page.getByRole("table", { name: "Recent deliveries" });
  await expect(deliveries.getByText("Succeeded").first()).toBeVisible({ timeout: 60_000 });

  // ── the "done when": one product save, exactly one signed POST ──
  received = [];
  await saveProduct(page, "Webhook Tee");
  await expect.poll(() => received.length, { message: "products/create reaches the receiver", timeout: 60_000 }).toBe(1);

  const [delivered] = received;
  expect(delivered.topic).toBe("products/create");
  expect(delivered.attempt).toBe("1");
  expect(delivered.test).toBeUndefined();
  // the signature recomputes from the raw body with the secret that was shown once
  expect(delivered.signature).toBe(createHmac("sha256", secret).update(delivered.body, "utf8").digest("base64"));
  const envelope = JSON.parse(delivered.body);
  expect(envelope.apiVersion).toBe("2026-09");
  expect(envelope.topic).toBe("products/create");
  expect(envelope.shop.handle).toBe(STORE.handle);
  expect(envelope.data.title).toBe("Webhook Tee");

  await page.goto(`/store/${STORE.handle}/settings/webhooks`);
  const succeeded = page.getByRole("table", { name: "Recent deliveries" }).locator("tr", { hasText: "products/create" }).first();
  await expect(succeeded.getByText("Succeeded")).toBeVisible({ timeout: 60_000 });
  await expect(succeeded.getByText("200")).toBeVisible();

  // ── a receiver having a bad day ──
  status = 500;
  received = [];
  await saveProduct(page, "Five Hundred Tee");
  await expect.poll(() => received.length, { message: "the failing attempt is made", timeout: 60_000 }).toBeGreaterThan(0);

  await page.goto(`/store/${STORE.handle}/settings/webhooks`);
  await page.getByRole("link", { name: endpoint }).first().click();
  await expect(page.getByRole("heading", { name: "products/create", level: 1 })).toBeVisible({ timeout: 60_000 });

  // the delivery that couldn't get through, with what the receiver said and what we sent
  const failing = page.locator("li", { hasText: "HTTP 500" }).first();
  await expect(failing).toBeVisible({ timeout: 60_000 });
  await expect(failing.getByText("The endpoint answered 500.")).toBeVisible();
  await expect(failing.getByText(/attempts? \d+/)).toBeVisible();
  await failing.getByRole("button", { name: "Details" }).click();
  await expect(page.getByText("the receiver is having a bad day")).toBeVisible();
  await expect(page.getByText('"title": "Five Hundred Tee"')).toBeVisible();

  // ── Retry, which is offered on anything that hasn't succeeded, against a healthy receiver ──
  status = 200;
  received = [];
  await failing.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => received.filter((r) => r.body.includes("Five Hundred Tee")).length, { message: "the retry is delivered", timeout: 60_000 }).toBeGreaterThan(0);
  expect(received[0].signature).toBe(createHmac("sha256", secret).update(received[0].body, "utf8").digest("base64"));
  await expect
    .poll(() => sql(`select d.status from "WebhookDelivery" d join organization o on o.id = d."storeId" where o.slug = '${STORE.handle}' and d.payload::text like '%Five Hundred Tee%'`), {
      message: "the retried delivery is recorded as succeeded",
      timeout: 60_000,
    })
    .toBe("SUCCEEDED");

  // and the log agrees: nothing is left waiting or failed
  await page.reload();
  await page.getByRole("button", { name: "Failed", exact: true }).click();
  await expect(page.getByText("No deliveries with that status")).toBeVisible();
  await page.getByRole("button", { name: "Retrying", exact: true }).click();
  await expect(page.getByText("No deliveries with that status")).toBeVisible();

  // ── and with the endpoint gone, the store goes quiet again ──
  await page.goto(`/store/${STORE.handle}/settings/webhooks`);
  await page.getByRole("button", { name: "Delete" }).first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No endpoints yet")).toBeVisible({ timeout: 60_000 });

  received = [];
  await saveProduct(page, "After Webhooks");
  await page.waitForTimeout(3_000);
  expect(received).toHaveLength(0);
  expect(deliveryCount()).toBe(0);
});
