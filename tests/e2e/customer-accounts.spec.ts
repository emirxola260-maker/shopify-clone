import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync, execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { APP_URL, storefrontUrl } from "./urls";

/**
 * Phase 3 "done when" (customer accounts): a customer logs in on the storefront with a one-time
 * code from the mail inbox and sees their orders; they manage their address book and profile and
 * log out. Wrong and expired codes, a disabled customer and a signed-out visit are refused.
 * Also: a session belongs to one store (a second, throwaway store stays signed out and keeps its
 * own records), and the admin's customer record is the account (one customer per email; an email
 * changed by staff moves the login).
 *
 * Only customers/users/orders/stores made here are touched (and removed afterwards); no demo-store
 * setting changes.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });
const STOREFRONT = storefrontUrl("demo");
const MAIL_DIR = path.join(process.cwd(), ".data", "mail");

type PlacedOrder = { orderId: string; name: string; statusPageToken: string; totalPrice: number };
type Mail = { to: string[]; subject: string };

function sql(query: string) {
  const url = process.env.DATABASE_URL!;
  return execSync(`psql "${url}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}

/** Run a TypeScript snippet with the app's modules (react-server condition), passing JSON args in the environment. */
function runTs(code: string, args: object): string {
  return execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "-e", code], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, E2E_ARGS: JSON.stringify(args) },
  });
}

/** A paid order through the real order writer; its email becomes the order's (store) customer. */
function placeOrder(email: string): PlacedOrder {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "scripts/create-test-order.ts", JSON.stringify({ handle: "demo", payment: "paid", email })], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const order: PlacedOrder = JSON.parse(out.trim().split("\n").pop()!);
  placed.push(order.orderId);
  return order;
}

/** Cancel (restocking) and delete orders placed here. */
const ORDER_CLEANUP = `
import("dotenv").then(async (dotenv) => {
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const { ids } = JSON.parse(process.env.E2E_ARGS);
  const { db } = await import("./src/server/db");
  const { cancelOrder } = await import("./src/server/modules/orders/operations");
  const orders = await db.order.findMany({ where: { id: { in: ids } }, select: { id: true, storeId: true, cancelledAt: true, billingAddressId: true, shippingAddressId: true } });
  for (const o of orders) {
    // releases the committed stock; the rows are deleted even if cancelling fails
    if (!o.cancelledAt) await cancelOrder(o.storeId, o.id, { reason: "OTHER", refund: false, restock: true, notifyCustomer: false }, null).catch((e) => console.error("cancel failed:", e && e.message));
    await db.job.deleteMany({ where: { OR: [{ uniqueKey: { in: ["order-confirmation:" + o.id, "staff-new-order:" + o.id] } }, { payload: { path: ["orderId"], equals: o.id } }] } });
    await db.event.deleteMany({ where: { storeId: o.storeId, subjectType: "ORDER", subjectId: o.id } });
    await db.order.delete({ where: { id: o.id } });
    await db.mailingAddress.deleteMany({ where: { id: { in: [o.billingAddressId, o.shippingAddressId].filter(Boolean) } } });
  }
  await db.$disconnect();
});
`;

/** Create or edit a demo-store customer through the admin customers service (what the customers admin calls). */
const CUSTOMERS_SERVICE = `
import("dotenv").then(async (dotenv) => {
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const args = JSON.parse(process.env.E2E_ARGS);
  const { db } = await import("./src/server/db");
  const mod = await import("./src/server/modules/customers");
  const customers = mod.createCustomer ? mod : mod.default; // the barrel's re-exports arrive as a CommonJS default here
  const { id: storeId } = await db.organization.findUniqueOrThrow({ where: { slug: "demo" }, select: { id: true } });
  const out =
    args.op === "create"
      ? await customers.createCustomer(storeId, { firstName: args.firstName, lastName: null, email: args.email, phone: null, note: null, tags: [], taxExempt: false, acceptsMarketing: false, address: null }, null)
      : await customers.updateCustomer(storeId, args.id, { email: args.email }, null);
  process.stdout.write(JSON.stringify(out) + "\\n");
  await db.$disconnect();
});
`;
const customersService = (args: { op: "create"; email: string; firstName: string } | { op: "update"; id: string; email: string }) => JSON.parse(runTs(CUSTOMERS_SERVICE, args).trim().split("\n").pop()!);

/** Login codes emailed to an address since a moment, newest first (only a given store's, when named). */
function loginCodes(email: string, since: number, storeName?: string) {
  const codes: string[] = [];
  const files = readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse();
  for (const f of files) {
    let mail: Mail;
    try {
      mail = JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8"));
    } catch {
      continue; // still being written
    }
    const match = mail.to.includes(email) ? /^(\d{6}) is your (.+) login code$/.exec(mail.subject) : null;
    if (match && (!storeName || match[2] === storeName)) codes.push(match[1]!);
  }
  return codes;
}

async function waitForCode(email: string, since: number, alreadySeen: number, storeName?: string) {
  let codes: string[] = [];
  await expect.poll(() => (codes = loginCodes(email, since, storeName)).length, { message: `login code email to ${email}` }).toBeGreaterThan(alreadySeen);
  return codes[0]!;
}

const uniqueEmail = (tag: string) => `acct-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
const money = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);

const created: string[] = [];
const placed: string[] = [];
const stores: { handle: string; owner: string }[] = [];
test.afterEach(() => {
  const orderIds = placed.splice(0);
  if (orderIds.length) {
    try {
      runTs(ORDER_CLEANUP, { ids: orderIds });
    } catch (e) {
      console.error("order cleanup failed:", e);
    }
  }
  for (const { handle, owner } of stores.splice(0)) {
    if (!/^acct-iso-[a-z0-9]+$/.test(handle) || !/^acct-owner-[a-z0-9]+@example\.com$/.test(owner)) continue;
    sql(`delete from organization where slug = '${handle}'`); // the store and everything in it cascade
    sql(`delete from "user" where email = '${owner}'`);
  }
  for (const email of created.splice(0)) {
    if (!/^acct-[a-z]+-\d+-[a-z0-9]+@example\.com$/.test(email)) continue;
    sql(`delete from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" in (select id from "Customer" where email = '${email}')`);
    sql(`delete from "Customer" where email = '${email}'`); // addresses cascade (the orders went above)
    sql(`delete from "user" where email = '${email}'`); // sessions and accounts cascade
    sql(`delete from verification where identifier = 'sign-in-otp-${email}'`);
  }
});

async function requestCode(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(`We sent a code to ${email.toLowerCase()}`)).toBeVisible();
}

async function submitCode(page: Page, code: string) {
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
}

const alert = (page: Page, text: RegExp | string) => page.getByRole("alert").filter({ hasText: text });

async function fillAddress(form: Locator, a: { first: string; last: string; address1: string; city: string; state: string; zip: string }) {
  await form.getByLabel("Country/Region").selectOption("US");
  await form.getByLabel("First name").fill(a.first);
  await form.getByLabel("Last name").fill(a.last);
  await form.getByLabel("Address", { exact: true }).fill(a.address1);
  await form.getByLabel("City").fill(a.city);
  await form.getByLabel("State", { exact: true }).selectOption(a.state);
  await form.getByLabel("Postal code").fill(a.zip);
}

test("a customer logs in with an emailed code, sees their orders and manages addresses and profile", async ({ page }) => {
  test.setTimeout(150_000);
  const email = uniqueEmail("main");
  created.push(email);
  const order = placeOrder(email);
  const since = Date.now() - 1000;
  await page.clock.install();

  // the header's account icon leads a signed-out visitor to the login page
  await page.goto(`${STOREFRONT}/`);
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await page.waitForURL(`${STOREFRONT}/account/login?next=%2Faccount`);
  await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();

  // an invalid email is refused before any code is sent
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(alert(page, "Enter a valid email address.")).toBeVisible();

  // emails are matched case-insensitively
  await requestCode(page, email.replace("acct-", "Acct-"));
  const resend = page.getByRole("button", { name: /^Resend code/ });
  await expect(resend).toBeDisabled();
  await expect(resend).toHaveText(/^Resend code in \d+s$/);
  const first = await waitForCode(email, since, 0);

  // a wrong code shows an error
  await submitCode(page, first === "000000" ? "111111" : "000000");
  await expect(alert(page, "Incorrect code")).toBeVisible();

  // an expired code shows an error; after the cooldown a new code can be requested
  // (a fixed past date: the column holds UTC without a zone, so now() would shift by the psql session's zone)
  expect(sql(`update verification set "expiresAt" = '2000-01-01' where identifier = 'sign-in-otp-${email}' returning 1`)).toContain("1");
  await submitCode(page, first);
  await expect(alert(page, "This code has expired")).toBeVisible();
  await page.clock.fastForward(31_000);
  await expect(resend).toHaveText("Resend code");
  await resend.click();
  await expect(page.getByText(`We sent a new code to ${email}.`)).toBeVisible();
  const second = await waitForCode(email, since, 1);

  await submitCode(page, second);
  await page.waitForURL(`${STOREFRONT}/account`);
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  expect(sql(`select ("userId" is not null) || '|' || ("lastLoginAt" is not null) || '|' || "verifiedEmail" from "Customer" where email = '${email}'`)).toBe("true|true|true");

  // the order placed with this email, with its total and statuses, links to its status page
  const row = page.getByRole("row").filter({ hasText: order.name });
  await expect(row).toContainText(money(order.totalPrice));
  await expect(row).toContainText("Paid");
  await expect(row).toContainText("Unfulfilled");
  await row.getByRole("link", { name: order.name }).click();
  await page.waitForURL(`${STOREFRONT}/orders/${order.statusPageToken}`);
  await expect(page.getByText(`Order ${order.name}`)).toBeVisible();

  // ── address book ──
  await page.goto(`${STOREFRONT}/account/addresses`);
  await expect(page.getByRole("heading", { name: "Addresses" })).toBeVisible();
  await expect(page.getByText("You haven't saved any addresses yet.")).toBeVisible();

  await page.getByRole("button", { name: "Add address" }).click();
  const newForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Save address" }) });
  // missing required fields are flagged before anything is sent
  await newForm.getByRole("button", { name: "Save address" }).click();
  await expect(newForm.getByText("Enter a last name")).toBeVisible();
  await expect(newForm.getByText("Enter an address")).toBeVisible();
  await fillAddress(newForm, { first: "Ada", last: "Lovelace", address1: "12 Market St", city: "Springfield", state: "IL", zip: "62701" });
  await newForm.getByRole("button", { name: "Save address" }).click();

  const cards = page.getByRole("list", { name: "Saved addresses" }).getByRole("listitem");
  const home = cards.filter({ hasText: "12 Market St" });
  await expect(home).toContainText("Default address"); // the first address becomes the default
  await expect(home).toContainText("Springfield IL 62701");

  await page.getByRole("button", { name: "Add address" }).click();
  await fillAddress(newForm, { first: "Ada", last: "Lovelace", address1: "400 Lake St", city: "Chicago", state: "IL", zip: "60601" });
  await newForm.getByRole("button", { name: "Save address" }).click();
  const office = cards.filter({ hasText: "Chicago" });
  await expect(office).toBeVisible();
  await expect(office).not.toContainText("Default address");
  await expect(cards).toHaveCount(2);

  // edit
  await office.getByRole("button", { name: /^Edit/ }).click();
  const editForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Save address" }) });
  await expect(editForm.getByLabel("Address", { exact: true })).toHaveValue("400 Lake St");
  await editForm.getByLabel("Address", { exact: true }).fill("500 Lake Shore Dr");
  await editForm.getByRole("button", { name: "Save address" }).click();
  await expect(office).toContainText("500 Lake Shore Dr");
  await expect(cards.filter({ hasText: "400 Lake St" })).toHaveCount(0);

  // set default
  await office.getByRole("button", { name: /^Set as default/ }).click();
  await expect(office).toContainText("Default address");
  await expect(home).not.toContainText("Default address");

  // delete (with a confirmation step)
  await home.getByRole("button", { name: /^Delete/ }).click();
  await expect(home).toContainText("Delete this address?");
  await home.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("500 Lake Shore Dr");
  expect(
    sql(`select count(a.id) || '|' || (c."defaultAddressId" = max(a.id)) from "Customer" c join "CustomerAddress" a on a."customerId" = c.id where c.email = '${email}' group by c."defaultAddressId"`),
  ).toBe("1|true");

  // ── profile ──
  await page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Profile" }).click();
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
  const profile = page.locator("form").filter({ has: page.getByRole("button", { name: "Save", exact: true }) });
  await expect(profile.getByText(email, { exact: true })).toBeVisible();
  await profile.getByLabel("First name").fill("Grace");
  await profile.getByLabel("Last name").fill("Hopper");
  await profile.getByLabel("Email me with news and offers").check();
  await profile.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Your profile was updated.")).toBeVisible();
  await expect(page.getByText("Hi, Grace").filter({ visible: true })).toBeVisible();
  expect(sql(`select "firstName" || '|' || "lastName" || '|' || "emailMarketingState" from "Customer" where email = '${email}'`)).toBe("Grace|Hopper|SUBSCRIBED");

  // ── log out ──
  await page.getByRole("button", { name: "Log out" }).click();
  await page.waitForURL(`${STOREFRONT}/`);
  expect(sql(`select count(*) from session s join "user" u on u.id = s."userId" where u.email = '${email}'`)).toBe("0");
  await page.goto(`${STOREFRONT}/account`);
  await page.waitForURL(`${STOREFRONT}/account/login?next=%2Faccount`);
  await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
  // every account page is behind the login, and comes back after it
  await page.goto(`${STOREFRONT}/account/addresses`);
  await page.waitForURL(`${STOREFRONT}/account/login?next=%2Faccount%2Faddresses`);
});

test("a disabled customer can't log in, and platform-host visits go to the store's own host", async ({ page }) => {
  test.setTimeout(120_000);
  const email = uniqueEmail("disabled");
  created.push(email);
  placeOrder(email);
  sql(`update "Customer" set state = 'DISABLED' where email = '${email}'`);
  const since = Date.now() - 1000;

  // /s/{handle}/account on the platform host (staff sessions live there) redirects to the store's host
  await page.goto(`${APP_URL}/s/demo/account`);
  await page.waitForURL(`${STOREFRONT}/account/login?next=%2Faccount`);

  await requestCode(page, email);
  await submitCode(page, await waitForCode(email, since, 0));
  await expect(alert(page, "This account has been disabled")).toBeVisible();
  await expect(page).toHaveURL(`${STOREFRONT}/account/login?next=%2Faccount`);
  // the session the code created was ended again
  expect(sql(`select count(*) from session s join "user" u on u.id = s."userId" where u.email = '${email}'`)).toBe("0");
  await page.goto(`${STOREFRONT}/account`);
  await page.waitForURL(`${STOREFRONT}/account/login?next=%2Faccount`);
});

test("a customer session belongs to one store: another store stays signed out and keeps its own records", async ({ browser, page }) => {
  test.setTimeout(180_000);
  const email = uniqueEmail("iso");
  created.push(email);
  const order = placeOrder(email);

  // a second store, made through the platform like any merchant would (removed again afterwards)
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const other = { name: `Isolation ${tag}`, handle: `acct-iso-${tag}`, owner: `acct-owner-${tag}@example.com` };
  stores.push({ handle: other.handle, owner: other.owner });
  const ownerContext = await browser.newContext();
  try {
    const admin = await ownerContext.newPage();
    await admin.goto(`${APP_URL}/signup`);
    await admin.getByLabel("Full name").fill("Isolation Owner");
    await admin.getByLabel("Email").fill(other.owner);
    await admin.getByLabel("Password").fill(`pw-${tag}-Aa1!`);
    await admin.getByRole("button", { name: "Create account" }).click();
    await admin.waitForURL(`${APP_URL}/stores`);
    await admin.goto(`${APP_URL}/stores/new`);
    await admin.getByLabel("Store name").fill(other.name);
    await admin.getByLabel("Store address").fill(other.handle);
    await admin.getByRole("button", { name: "Create store" }).click();
    await admin.waitForURL(`${APP_URL}/store/${other.handle}`);
  } finally {
    await ownerContext.close();
  }
  // the other store already knows this email: its own customer record with its own address
  const otherStoreId = sql(`select id from organization where slug = '${other.handle}'`);
  const otherCustomerId = sql(`insert into "Customer" (id, "storeId", email, "firstName", "updatedAt") values (gen_random_uuid(), '${otherStoreId}', '${email}', 'Otto', now()) returning id`).split("\n")[0]!;
  sql(
    `insert into "CustomerAddress" (id, "storeId", "customerId", "lastName", address1, city, "countryCode", country, "updatedAt") values (gen_random_uuid(), '${otherStoreId}', '${otherCustomerId}', 'Other', '99 Other St', 'Elsewhere', 'US', 'United States', now())`,
  );
  const OTHER = storefrontUrl(other.handle);
  const since = Date.now() - 1000;

  // log in on the demo store: its order is there
  await page.goto(`${STOREFRONT}/account/login`);
  await requestCode(page, email);
  await submitCode(page, await waitForCode(email, since, 0, "Demo Store"));
  await page.waitForURL(`${STOREFRONT}/account`);
  await expect(page.getByRole("row").filter({ hasText: order.name })).toBeVisible();

  // the same browser on the other store: signed out there, and its record wasn't linked by the demo login
  await page.goto(`${OTHER}/account`);
  await page.waitForURL(`${OTHER}/account/login?next=%2Faccount`);
  await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("link", { name: other.name })).toBeVisible();
  await page.goto(`${OTHER}/account/addresses`);
  await page.waitForURL(`${OTHER}/account/login?next=%2Faccount%2Faddresses`);
  expect(sql(`select coalesce("userId", 'none') from "Customer" where id = '${otherCustomerId}'`)).toBe("none");
  // a storefront login is never a platform (staff) session either
  await page.goto(`${APP_URL}/stores`);
  await page.waitForURL(`${APP_URL}/login?next=%2Fstores`);

  // logging in on the other store (its own branded code) shows only that store's records
  await page.goto(`${OTHER}/account/login`);
  await requestCode(page, email);
  await submitCode(page, await waitForCode(email, since, 0, other.name));
  await page.waitForURL(`${OTHER}/account`);
  await expect(page.getByText("Hi, Otto").filter({ visible: true })).toBeVisible();
  await expect(page.getByText("No orders yet")).toBeVisible();
  await expect(page.getByText(order.name)).toHaveCount(0);
  await page.goto(`${OTHER}/account/addresses`);
  await expect(page.getByRole("list", { name: "Saved addresses" })).toContainText("99 Other St");
  // one person (user), one customer per store
  expect(sql(`select count(distinct id) || '|' || count(distinct "userId") from "Customer" where email = '${email}' and "userId" is not null`)).toBe("2|1");

  // back on the demo store: still its own orders, and none of the other store's addresses
  await page.goto(`${STOREFRONT}/account/addresses`);
  await expect(page.getByText("You haven't saved any addresses yet.")).toBeVisible();
  await expect(page.getByText("99 Other St")).toHaveCount(0);
  await page.goto(`${STOREFRONT}/account`);
  await expect(page.getByRole("row").filter({ hasText: order.name })).toBeVisible();
});

test("the admin's customer record is the account: one customer per email, and an email changed by staff moves the login", async ({ page }) => {
  test.setTimeout(120_000);
  const email = uniqueEmail("link");
  const moved = uniqueEmail("moved");
  created.push(email, moved);
  // staff added the customer in the admin before they ever logged in
  const { id } = customersService({ op: "create", email, firstName: "Linda" }) as { id: string };
  const since = Date.now() - 1000;

  await page.goto(`${STOREFRONT}/account/login`);
  await requestCode(page, email.toUpperCase());
  await submitCode(page, await waitForCode(email, since, 0));
  await page.waitForURL(`${STOREFRONT}/account`);
  await expect(page.getByText("Hi, Linda").filter({ visible: true })).toBeVisible();
  // the login linked the admin's record instead of making a second customer
  expect(sql(`select count(*) || '|' || bool_and(id = '${id}') || '|' || bool_and("userId" is not null) from "Customer" where lower(email) = '${email}'`)).toBe("1|true|true");

  // staff change the email: the old login is disconnected from the record right away
  customersService({ op: "update", id, email: moved });
  expect(sql(`select coalesce("userId", 'none') || '|' || "verifiedEmail" from "Customer" where id = '${id}'`)).toBe("none|false");
  expect(sql(`select message from "Event" where "subjectType" = 'CUSTOMER' and "subjectId" = '${id}' and action = 'account_disconnected'`)).toBe(
    "Customer account disconnected because the email changed. The customer can log in with the new email.",
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(page.getByText("Hi, Linda")).toHaveCount(0);
  await expect(page.getByText(moved)).toHaveCount(0);

  // the new address logs in to the record staff edited
  await page.getByRole("button", { name: "Log out" }).click();
  await page.waitForURL(`${STOREFRONT}/`);
  await page.goto(`${STOREFRONT}/account/login`);
  await requestCode(page, moved);
  await submitCode(page, await waitForCode(moved, since, 0));
  await page.waitForURL(`${STOREFRONT}/account`);
  await expect(page.getByText("Hi, Linda").filter({ visible: true })).toBeVisible();
  expect(sql(`select ("userId" is not null)::text from "Customer" where id = '${id}'`)).toBe("true");
});
