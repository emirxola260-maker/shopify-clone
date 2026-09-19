import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { expect, test, type Page } from "@playwright/test";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Phase 3 "done when": a staff member invited with the "limited" role cannot open Settings.
 * The owner invites limited-<run>@example.com, the invitee opens the emailed link, signs up and
 * accepts; as a limited member Settings is hidden and forbidden while orders stay readable. A
 * custom "Catalog editor" role (products view + manage) then replaces it: products can be edited,
 * orders disappear. Finally the owner removes the member and deletes the role.
 * Also covered: resending (same link while valid, a new link once expired), cancelling, editing a
 * role (settings view without staff access hides Users and Roles from the settings navigation)
 * and the activity log. Error paths: inviting an existing member or an invalid address, opening
 * the invitation with the wrong account, expired and cancelled invitation links, saving a role
 * without permissions, deleting a role that is still assigned, and a removed member losing access.
 * Uses the seeded demo store and its seed owner account (local test fixture). Everything this
 * spec creates (the member's account, invitations, the custom role, the product, activity rows)
 * is removed again in afterAll, even when the test fails half way.
 */
loadEnv({ path: [".env.local", ".env"], quiet: true });

const OWNER = { email: "owner@example.com", password: "password123" };
const MAIL_DIR = path.join(process.cwd(), ".data", "mail");
const run = Date.now().toString(36);
const MEMBER = { name: `Lena Limited ${run}`, email: `limited-${run}@example.com`, password: `pw-${run}-Cc3!` };
const LATE_EMAIL = `limited-${run}-late@example.com`;
const ROLE = "Catalog editor";
const PRODUCT = `E2E Staff product ${run}`;
const startedAt = new Date().toISOString();
/** The same instant in milliseconds, for the mail sweep's cheap filename filter. */
const mailSince = Date.parse(startedAt) - 1000;
/** Both invitees this file writes to — the same family cleanup() claims in SQL. */
const OURS = /^limited-[0-9a-z-]+@example\.com$/;

function sql(query: string) {
  return execSync(`psql "${process.env.DATABASE_URL}" -At -F '|' -c "${query.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
}
const demoOrg = () => sql(`select id from organization where slug = 'demo'`);

/** Remove what this spec creates; the demo store's owner, roles and settings are left as they were. */
function cleanup() {
  const org = demoOrg();
  // the member's account: sessions, accounts and memberships (with their staff profile) cascade
  sql(`delete from invitation where "organizationId" = '${org}' and email like 'limited-%@example.com'`);
  sql(`delete from "user" where email like 'limited-%@example.com'`);
  sql(`delete from "organizationRole" where "organizationId" = '${org}' and role = '${ROLE.toLowerCase()}'`);
  sql(`delete from "Product" where "storeId" = '${org}' and title like 'E2E Staff product %'`);
  sql(`delete from "Event" where "storeId" = '${org}' and "createdAt" >= '${startedAt}' and (message like '%limited-${run}%' or message like '%${ROLE}%' or message like '%${PRODUCT}%' or message like '%${MEMBER.name}%')`);
}

test.beforeAll(cleanup);
test.afterAll(() => {
  cleanup();
  // nothing else prunes .data/mail, and the predicate names this file's own addresses and no others
  sweepDevMail(mailSince, (to) => to.some((address) => OURS.test(address)));
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/stores$/, { timeout: 60_000 });
}

type MailFile = { to: string[]; subject: string; html: string };

/** Invitation links emailed to `email` (written to .data/mail by the dev transport), newest first. */
function invitationLinks(email: string): string[] {
  const links: string[] = [];
  const files = readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, 200);
  for (const f of files) {
    let mail: MailFile;
    try {
      mail = JSON.parse(readFileSync(path.join(MAIL_DIR, f), "utf8")) as MailFile;
    } catch {
      continue; // being written right now
    }
    if (!mail.to.includes(email) || !mail.subject.includes("invited you")) continue;
    const link = mail.html.match(/href="([^"]*\/accept-invitation\/[^"]+)"/)?.[1];
    if (link) links.push(link);
  }
  return links;
}

/** Wait until `count` invitation emails reached `email`; returns their links, newest first. */
async function waitForInvitations(email: string, count: number): Promise<string[]> {
  await expect.poll(() => invitationLinks(email).length, { timeout: 15_000 }).toBe(count);
  return invitationLinks(email);
}

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Store navigation" });

async function expectForbidden(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByText("You don't have permission to view that page")).toBeVisible();
  await expect(page).toHaveURL(/\/store\/demo(\?.*)?$/);
}

async function openMemberMenu(page: Page, item: string) {
  await page.getByRole("button", { name: `More actions for ${MEMBER.name}` }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("staff: a limited member can't open settings; a custom role changes what they can do", async ({ browser }) => {
  test.setTimeout(240_000);
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const memberContext = await browser.newContext();
  const member = await memberContext.newPage();

  try {
    await login(owner);

    // ── invite with the limited role ──
    await owner.goto("/store/demo/settings/users");
    await expect(owner.getByRole("heading", { level: 1, name: "Users and permissions" })).toBeVisible();
    await owner.getByRole("button", { name: "Invite staff" }).click();
    const invite = owner.getByRole("dialog", { name: "Invite staff" });
    await invite.getByLabel("Role").selectOption("limited");
    // error paths: an invalid address, then someone who is already staff
    await invite.getByLabel("Email").fill("not-an-email");
    await invite.getByRole("button", { name: "Send invite" }).click();
    await expect(invite.getByText("Enter a valid email address")).toBeVisible();
    await invite.getByLabel("Email").fill(OWNER.email);
    await invite.getByRole("button", { name: "Send invite" }).click();
    await expect(owner.getByText("That person is already a staff member of this store.")).toBeVisible();
    await invite.getByLabel("Email").fill(MEMBER.email);
    await invite.getByRole("button", { name: "Send invite" }).click();
    await expect(owner.getByText(`Invitation sent to ${MEMBER.email}`)).toBeVisible();
    await expect(invite).toBeHidden();
    const pending = owner.getByRole("list", { name: "Pending invitations" });
    const pendingRow = (email: string) => pending.getByRole("listitem").filter({ hasText: email });
    await expect(pendingRow(MEMBER.email)).toContainText("Limited");

    // ── the email links to the invitation page; resending keeps the same link ──
    const [link] = await waitForInvitations(MEMBER.email, 1);
    expect(link).toMatch(/\/accept-invitation\/[^/]+$/);
    await owner.getByRole("button", { name: `Resend invitation to ${MEMBER.email}` }).click();
    await expect(owner.getByText(`Invitation sent again to ${MEMBER.email}`)).toBeVisible();
    expect(await waitForInvitations(MEMBER.email, 2)).toEqual([link, link]);

    // ── an expired invitation: its link says so, resending sends a new link, cancelling kills it ──
    await owner.getByRole("button", { name: "Invite staff" }).click();
    await invite.getByLabel("Email").fill(LATE_EMAIL);
    await invite.getByLabel("Role").selectOption("staff");
    await invite.getByRole("button", { name: "Send invite" }).click();
    await expect(owner.getByText(`Invitation sent to ${LATE_EMAIL}`)).toBeVisible();
    const [lateLink] = await waitForInvitations(LATE_EMAIL, 1);
    // Prisma keeps UTC in timestamp-without-time-zone columns
    sql(`update invitation set "expiresAt" = (now() at time zone 'utc') - interval '1 hour' where email = '${LATE_EMAIL}' and status = 'pending'`);
    await owner.reload();
    await expect(pendingRow(LATE_EMAIL)).toContainText("Expired");
    await member.goto(lateLink);
    await expect(member.getByRole("heading", { name: "Invitation expired" })).toBeVisible();
    await owner.getByRole("button", { name: `Resend invitation to ${LATE_EMAIL}` }).click();
    await expect(owner.getByText(`Invitation sent again to ${LATE_EMAIL}`)).toBeVisible();
    await expect(pendingRow(LATE_EMAIL)).toContainText("Pending");
    const [freshLink] = await waitForInvitations(LATE_EMAIL, 2);
    expect(freshLink).not.toBe(lateLink);
    await member.goto(freshLink);
    await expect(member.getByRole("heading", { name: "Join Demo Store" })).toBeVisible();
    await owner.getByRole("button", { name: `Cancel invitation to ${LATE_EMAIL}` }).click();
    await owner.getByRole("alertdialog", { name: `Cancel the invitation to ${LATE_EMAIL}?` }).getByRole("button", { name: "Cancel invitation" }).click();
    await expect(owner.getByText(`Invitation to ${LATE_EMAIL} cancelled`)).toBeVisible();
    await expect(pendingRow(LATE_EMAIL)).toHaveCount(0);
    await member.reload();
    await expect(member.getByRole("heading", { name: "Invitation cancelled" })).toBeVisible();

    // error path: the owner's own account is not the invited one
    await owner.goto(link);
    await expect(owner.getByRole("heading", { name: "This invitation is for someone else" })).toBeVisible();
    await expect(owner.getByText(`It was sent to ${MEMBER.email}.`)).toBeVisible();

    // ── the invitee signs up and accepts ──
    await member.goto(link);
    await expect(member.getByRole("heading", { name: "Join Demo Store" })).toBeVisible();
    await expect(member.getByLabel("Email")).toHaveValue(MEMBER.email);
    await member.getByLabel("Full name").fill(MEMBER.name);
    await member.getByLabel("Password").fill(MEMBER.password);
    await member.getByRole("button", { name: "Create account" }).click();
    await expect(member.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    await expect(member.getByText("Limited", { exact: true })).toBeVisible();
    await member.getByRole("button", { name: "Accept invitation" }).click();
    await expect(member).toHaveURL(/\/store\/demo$/);

    // ── limited: settings hidden and forbidden, orders readable ──
    await expect(sidebar(member).getByRole("link", { name: "Orders" })).toBeVisible();
    await expect(sidebar(member).getByRole("link", { name: "Products" })).toBeVisible();
    await expect(sidebar(member).getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(sidebar(member).getByRole("link", { name: "Discounts" })).toHaveCount(0);
    await expectForbidden(member, "/store/demo/settings");
    await expectForbidden(member, "/store/demo/settings/users");
    await member.goto("/store/demo/orders");
    await expect(member.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();

    // …but only readable. Every action behind the two return screens needs orders "write", so a
    // read-only member must not get as far as filling one in — or as far as the location list the
    // receive form loads, which nothing else they can open shows them.
    const someOrder = sql(`select id from "Order" where "storeId" = '${demoOrg()}' order by "createdAt" desc limit 1`);
    expect(someOrder).not.toBe("");
    await expectForbidden(member, `/store/demo/orders/${someOrder}/returns/new`);
    await expectForbidden(member, `/store/demo/orders/${someOrder}/returns/receive`);
    await expectForbidden(member, `/store/demo/orders/${someOrder}/edit`);

    // the owner sees the new member with the limited role
    await owner.goto("/store/demo/settings/users");
    const staffList = owner.getByRole("list", { name: "Staff", exact: true });
    await expect(staffList.getByRole("listitem").filter({ hasText: MEMBER.email })).toContainText("Limited");
    await expect(owner.getByRole("list", { name: "Pending invitations" }).getByText(MEMBER.email)).toHaveCount(0);

    // ── a custom role with products view + manage ──
    await owner.goto("/store/demo/settings/roles");
    await owner.getByRole("button", { name: "Create role" }).click();
    const create = owner.getByRole("dialog", { name: "Create role" });
    await create.getByLabel("Role name").fill(ROLE);
    // error path: a role needs at least one permission
    await create.getByRole("button", { name: "Create role" }).click();
    await expect(owner.getByText("Choose at least one permission for this role.")).toBeVisible();
    await create.getByRole("checkbox", { name: "Products: Manage" }).click();
    await expect(create.getByRole("checkbox", { name: "Products: View" })).toBeChecked();
    await expect(create.getByRole("checkbox", { name: "Orders: View" })).not.toBeChecked();
    await create.getByRole("button", { name: "Create role" }).click();
    await expect(owner.getByText("Role created")).toBeVisible();
    const customRoles = owner.getByRole("list", { name: "Custom roles" });
    const roleRow = customRoles.getByRole("listitem").filter({ hasText: ROLE });
    await expect(roleRow).toContainText("Products: View, Manage");
    await expect(roleRow).toContainText("0 staff");

    // ── change the member to the custom role ──
    await owner.goto("/store/demo/settings/users");
    await openMemberMenu(owner, "Change role");
    const change = owner.getByRole("dialog", { name: `Change role for ${MEMBER.name}` });
    await change.getByLabel("Role").selectOption({ label: ROLE });
    await change.getByRole("button", { name: "Save" }).click();
    await expect(owner.getByText(`Role updated for ${MEMBER.name}`)).toBeVisible();
    await expect(owner.getByRole("list", { name: "Staff", exact: true }).getByRole("listitem").filter({ hasText: MEMBER.email })).toContainText(ROLE);

    // ── catalog editor: products editable, orders hidden and forbidden ──
    await member.goto("/store/demo");
    await expect(sidebar(member).getByRole("link", { name: "Products" })).toBeVisible();
    await expect(sidebar(member).getByRole("link", { name: "Orders" })).toHaveCount(0);
    await expect(sidebar(member).getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expectForbidden(member, "/store/demo/orders");
    await member.goto("/store/demo/products/new");
    await member.getByLabel("Title", { exact: true }).fill(PRODUCT);
    await member.getByRole("button", { name: "Save", exact: true }).click();
    await expect(member.getByText("Product created")).toBeVisible();
    await expect(member).toHaveURL(/\/store\/demo\/products\/[0-9a-f-]{36}$/);
    await member.getByRole("button", { name: "Delete product" }).filter({ visible: true }).click();
    await member.getByRole("alertdialog", { name: `Delete ${PRODUCT}?` }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(member.getByText("Product deleted")).toBeVisible();
    await expect(member).toHaveURL(/\/store\/demo\/products$/);

    // ── edit the role: settings view without staff access ──
    await owner.goto("/store/demo/settings/roles");
    await owner.getByRole("button", { name: `Edit ${ROLE}` }).click();
    const edit = owner.getByRole("dialog", { name: `Edit ${ROLE}` });
    await edit.getByRole("checkbox", { name: "Settings: View" }).click();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(owner.getByText("Role saved")).toBeVisible();
    await expect(roleRow).toContainText("Settings: View");

    // the member now reaches settings, but the settings navigation hides Users and Roles
    await member.goto("/store/demo/settings");
    await expect(member.getByRole("heading", { level: 1, name: "General" })).toBeVisible();
    await expect(sidebar(member).getByRole("link", { name: "Settings" })).toBeVisible();
    const settingsNav = member.getByRole("navigation", { name: "Settings", exact: true });
    await expect(settingsNav.getByRole("link", { name: "Store activity log" })).toBeVisible();
    await expect(settingsNav.getByRole("link", { name: "Users and permissions" })).toHaveCount(0);
    await expect(settingsNav.getByRole("link", { name: "Roles", exact: true })).toHaveCount(0);
    // the activity log opens, without links to orders they can't see
    await member.goto("/store/demo/settings/activity?type=order");
    await expect(member.getByRole("heading", { level: 1, name: "Store activity log" })).toBeVisible();
    await expect(member.getByRole("table", { name: "Store activity" }).getByRole("link")).toHaveCount(0);
    await expectForbidden(member, "/store/demo/settings/roles");

    // error path: a role that is still assigned can't be deleted
    await owner.goto("/store/demo/settings/roles");
    await expect(roleRow).toContainText("1 staff");
    await owner.getByRole("button", { name: `More actions for ${ROLE}` }).click();
    await owner.getByRole("menuitem", { name: "Delete role" }).click();
    const blocked = owner.getByRole("alertdialog", { name: `Delete ${ROLE}?` });
    await expect(blocked).toContainText("This role is still used");
    await expect(blocked.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    await blocked.getByRole("button", { name: "Cancel" }).click();

    // ── the owner removes the member ──
    await owner.goto("/store/demo/settings/users");
    await openMemberMenu(owner, "Remove from store");
    const remove = owner.getByRole("alertdialog", { name: `Remove ${MEMBER.name}?` });
    await remove.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(owner.getByText(`${MEMBER.name} was removed`)).toBeVisible();
    await expect(owner.getByRole("list", { name: "Staff", exact: true }).getByText(MEMBER.email)).toHaveCount(0);

    // error path: the removed member lost access (the store is gone from their store list)
    await member.goto("/stores");
    await expect(member.getByRole("heading", { name: "Create your first store" })).toBeVisible();
    await expect(member.getByText("Demo Store")).toHaveCount(0);

    // ── and deletes the now unused role ──
    await owner.goto("/store/demo/settings/roles");
    await expect(roleRow).toContainText("0 staff");
    await owner.getByRole("button", { name: `More actions for ${ROLE}` }).click();
    await owner.getByRole("menuitem", { name: "Delete role" }).click();
    await owner.getByRole("alertdialog", { name: `Delete ${ROLE}?` }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(owner.getByText(`${ROLE} role deleted`)).toBeVisible();
    await expect(owner.getByRole("list", { name: "Custom roles" }).getByRole("listitem").filter({ hasText: ROLE })).toHaveCount(0);

    // ── every step is in the store activity log, linked to the staff page ──
    await owner.goto("/store/demo/settings/activity?type=store");
    const log = owner.getByRole("table", { name: "Store activity" });
    await expect(log.getByRole("link", { name: `Store Owner invited ${MEMBER.email} as Limited` })).toHaveAttribute("href", "/store/demo/settings/users");
    await expect(log.getByText(`${MEMBER.name} (${MEMBER.email}) joined the store as Limited`)).toBeVisible();
    await expect(log.getByText(`Store Owner updated the ${ROLE} role (Products: View, Manage · Settings: View)`)).toBeVisible();
    await expect(log.getByText(`Store Owner cancelled the invitation to ${LATE_EMAIL}`)).toBeVisible();
    await expect(log.getByText(`Store Owner removed ${MEMBER.name} (${MEMBER.email}) from the store`)).toBeVisible();
    await expect(log.getByText(`Store Owner deleted the ${ROLE} role`)).toBeVisible();
  } finally {
    await ownerContext.close();
    await memberContext.close();
  }
});
