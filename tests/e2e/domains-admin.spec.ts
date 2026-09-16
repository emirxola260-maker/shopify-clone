import { execSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { expect, test } from "@playwright/test";
import { ROOT_DOMAIN, storefrontUrl } from "./urls";

/**
 * Settings › Domains: connect a domain, read the DNS records it asks for, watch verification fail
 * while those records don't exist, and — once the domain is marked verified — see the store answer
 * on it and its Shopcraft address redirect there.
 *
 * Runs against a store of its own: a primary domain changes where every storefront request lands,
 * which is not something to do to the shared demo store. The DNS itself can't exist on a laptop, so
 * the verified state is written directly; everything either side of it goes through the UI.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const run = Date.now().toString(36);
const EMAIL = `e2e-domains-${run}@example.com`;
const PASSWORD = `pw-${run}-Aa1!`;
const STORE = { name: `Domains ${run}`, handle: `domains-${run}` };
const HOST = `shop-${run}.example.test`;
const PORT = ROOT_DOMAIN.split(":")[1] ?? "80";

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
/** Ask the dev server as if the request arrived on `host`. */
function curl(host: string, path = "/") {
  return execSync(`curl -s -i -H "Host: ${host}" "http://localhost:${PORT}${path}"`, { encoding: "utf8" });
}

test.afterAll(() => {
  sql(`delete from organization where slug = '${STORE.handle}'`);
  sql(`delete from "user" where email = '${EMAIL}'`);
});

test("a custom domain: records to add, a failed check, then it serves the store", async ({ page }) => {
  test.setTimeout(240_000);

  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Domains Tester");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
  await page.goto("/stores/new");
  await page.getByLabel("Store name").fill(STORE.name);
  await page.getByLabel("Store address").fill(STORE.handle);
  await page.getByRole("button", { name: "Create store" }).click();
  await expect(page).toHaveURL(new RegExp(`/store/${STORE.handle}$`), { timeout: 60_000 });

  await page.goto(`/store/${STORE.handle}/settings/domains`);
  await expect(page.getByRole("heading", { name: "Domains", level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("No domains connected")).toBeVisible();

  // ── a domain that isn't a domain ──
  await page.getByRole("button", { name: "Connect existing domain" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Domain").fill("not a domain");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByText("Enter a domain like shop.example.com")).toBeVisible();

  // ── and the real one ──
  await dialog.getByLabel("Domain").fill(HOST);
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: HOST })).toBeVisible();
  const records = page.getByRole("table", { name: `DNS records for ${HOST}` });
  const token = sql(`select "verificationToken" from "Domain" where host = '${HOST}'`);
  await expect(records.getByText(`_shopcraft-challenge.${HOST}`)).toBeVisible();
  await expect(records.getByText(token)).toBeVisible();
  await expect(records.getByRole("cell", { name: "CNAME", exact: true })).toBeVisible();

  // ── nothing in DNS, so the check fails and says so ──
  await page.getByRole("button", { name: "Verify connection" }).click();
  await expect(page.getByText(/No _shopcraft-challenge TXT record/).first()).toBeVisible();
  expect(sql(`select "verificationStatus" from "Domain" where host = '${HOST}'`)).toBe("FAILED");

  // ── stand in for the DNS a laptop can't have, then finish in the UI ──
  sql(`update "Domain" set "verificationStatus" = 'VERIFIED', "sslEnabled" = true where host = '${HOST}'`);
  await page.reload();
  await expect(page.getByText("Connected")).toBeVisible();
  await page.getByRole("button", { name: "Make primary" }).click();
  await expect(page.getByText(`${HOST} is now your primary domain`)).toBeVisible();
  const card = page.locator("section.p-card").filter({ has: page.getByText(HOST, { exact: true }) });
  await expect(card.getByText("Primary", { exact: true })).toBeVisible();

  // ── the store answers on it ──
  const onDomain = curl(HOST);
  expect(onDomain).toContain("200 OK");
  expect(onDomain).toContain(STORE.name);

  // ── and its Shopcraft address sends visitors there ──
  const subdomain = storefrontUrl(STORE.handle).replace(/^https?:\/\//, "");
  const onSubdomain = curl(subdomain, "/collections/all");
  expect(onSubdomain).toContain(`url=http://${HOST}:${PORT}/collections/all`);
  await expect(page.getByText(`Sends visitors to ${HOST}.`)).toBeVisible();

  // ── turning the redirect off leaves both addresses working ──
  await page.getByRole("switch", { name: `Redirect ${HOST} to the primary domain` }).click();
  await expect.poll(() => curl(subdomain, "/").includes(`url=http://${HOST}`), { message: "subdomain stops redirecting" }).toBe(false);
  expect(curl(subdomain, "/")).toContain(STORE.name);

  // ── and removing it puts the store back on its Shopcraft address ──
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText(`${HOST} removed`)).toBeVisible();
  expect(sql(`select count(*) from "Domain" where host = '${HOST}'`)).toBe("0");
  expect(curl(HOST)).toContain("404");
});
