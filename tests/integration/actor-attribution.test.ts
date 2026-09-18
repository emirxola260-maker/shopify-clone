import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Who a write is recorded as, end to end against the real database.
 *
 * The shared services the Admin API calls used to take a staff user id and nothing else, so an app
 * holding a token was written down as whoever created that token. They now take an actor, and this
 * suite pins both halves of that: an app lands in `attributeToApp`/`appTitle` with no user id, and
 * the staff calls the admin has always made write exactly the row they wrote before.
 *
 * The Admin API routes now pass `{ kind: "app", title: "<token name> (Admin API)" }` rather than
 * the token's creator; tests/integration/api-tokens.test.ts drives that end to end over the route
 * handlers. What is pinned here is the layer underneath, plus the reads the log does on top.
 */

import { db } from "@/server/db";
import { savePage } from "@/server/modules/content";
import { saveProduct, setProductsStatus } from "@/server/modules/products";
import { createCustomer, updateCustomer } from "@/server/modules/customers";
import { setInventoryAvailable } from "@/server/modules/inventory";
import { listActivity, listActivityApps } from "@/server/modules/staff/activity";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

const APP = { kind: "app", title: "Storefront Sync (Admin API)" } as const;

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let staff: { id: string; name: string };

const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Attribution store");
  // createTestStore() makes no user, and listActivity resolves a staff name from the User table
  const id = randomUUID();
  await db.user.create({ data: { id, name: "Ada Owner", email: `${id}@example.com`, updatedAt: new Date() } });
  staff = { id, name: "Ada Owner" };
});

afterAll(async () => {
  await ctx.cleanup();
  await db.user.delete({ where: { id: staff.id } });
});

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "DENY",
  tracked: true,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const product = (title: string, over: Partial<ProductInput> = {}): ProductInput => ({
  title,
  handle: "",
  descriptionHtml: "<p>Soft</p>",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "Shirts",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

const customerInput = (over: Partial<Parameters<typeof createCustomer>[1]> = {}) => ({
  firstName: "Grace",
  lastName: "Hopper",
  email: `grace-${randomUUID().slice(0, 8)}@example.com`,
  phone: null,
  note: null,
  tags: [],
  taxExempt: false,
  acceptsMarketing: false,
  address: null,
  ...over,
});

const eventsFor = (subjectType: "PRODUCT" | "CUSTOMER", subjectId: string) =>
  db.event.findMany({ where: { storeId: storeId(), subjectType, subjectId }, orderBy: { createdAt: "asc" } });

const itemOf = async (productId: string) =>
  (await db.productVariant.findFirstOrThrow({ where: { productId }, select: { inventoryItemId: true } })).inventoryItemId;

describe("an app writing through a shared service", () => {
  it("records saveProduct as the app, with no staff user id", async () => {
    const { id } = await saveProduct(storeId(), null, product("App Tee"), APP);

    const [created] = await eventsFor("PRODUCT", id);
    expect(created).toMatchObject({
      action: "create",
      message: 'Product "App Tee" was created',
      userId: null,
      attributeToUser: false,
      attributeToApp: true,
      appTitle: APP.title,
    });
  });

  it("records the bulk product writes as the app too", async () => {
    // setProductsStatus writes its events with createMany, which is a different code path
    const { id } = await saveProduct(storeId(), null, product("Bulk Tee"), staff.id);
    await setProductsStatus(storeId(), [id], "DRAFT", APP);

    const status = (await eventsFor("PRODUCT", id)).at(-1);
    expect(status).toMatchObject({ action: "update", message: "Status set to draft", userId: null, attributeToApp: true, appTitle: APP.title });
  });

  it("records updateCustomer as the app", async () => {
    const { id } = await createCustomer(storeId(), customerInput(), staff.id);
    const { changed } = await updateCustomer(storeId(), id, { note: "Called about a return" }, APP);
    expect(changed).toBe(true);

    const note = (await eventsFor("CUSTOMER", id)).find((e) => e.action === "note");
    expect(note).toMatchObject({ message: "Added a note", userId: null, attributeToUser: false, attributeToApp: true, appTitle: APP.title });
    // the create, made by a staff member moments earlier, is untouched
    expect((await eventsFor("CUSTOMER", id))[0]).toMatchObject({ action: "created", userId: staff.id, attributeToUser: true, attributeToApp: false });
  });

  it("leaves the inventory ledger's user column empty for an app, and still moves the stock", async () => {
    const { id } = await saveProduct(storeId(), null, product("Counted Tee"), staff.id);
    const inventoryItemId = await itemOf(id);

    await setInventoryAvailable(storeId(), { inventoryItemId, locationId: ctx.location.id, available: 9, actor: APP });

    const level = await db.inventoryLevel.findFirstOrThrow({ where: { inventoryItemId, locationId: ctx.location.id } });
    expect(level.available).toBe(9);
    // InventoryAdjustment has a user column and no app one, so an app is recorded as nobody
    const ledger = await db.inventoryAdjustment.findMany({ where: { storeId: storeId(), inventoryItemId }, orderBy: { createdAt: "asc" } });
    expect(ledger.at(-1)).toMatchObject({ delta: 9, userId: null });
  });
});

describe("a staff member writing through the same services", () => {
  it("writes the row it wrote before the services took an actor", async () => {
    const { id } = await saveProduct(storeId(), null, product("Staff Tee"), staff.id);

    const [created] = await eventsFor("PRODUCT", id);
    expect(created).toMatchObject({ userId: staff.id, attributeToUser: true, attributeToApp: false, appTitle: null });
  });

  it("still names the staff member on the inventory ledger", async () => {
    const { id } = await saveProduct(storeId(), null, product("Ledger Tee"), staff.id);
    const inventoryItemId = await itemOf(id);

    await setInventoryAvailable(storeId(), { inventoryItemId, locationId: ctx.location.id, available: 4, userId: staff.id });

    const ledger = await db.inventoryAdjustment.findMany({ where: { storeId: storeId(), inventoryItemId }, orderBy: { createdAt: "asc" } });
    expect(ledger.at(-1)).toMatchObject({ delta: 4, userId: staff.id });
  });

  it("writes no actor at all when nobody is passed", async () => {
    const { id } = await saveProduct(storeId(), null, product("Anonymous Tee"), null);

    const [created] = await eventsFor("PRODUCT", id);
    expect(created).toMatchObject({ userId: null, attributeToUser: false, attributeToApp: false, appTitle: null });
  });
});

describe("the settings modules, which pass a whole staff member rather than an id", () => {
  const pageEvent = (action: string, title: string) =>
    db.event.findFirstOrThrow({ where: { storeId: storeId(), subjectType: "STORE", action, message: { contains: title } } });

  it("keeps writing the name it wrote when each module declared its own actor type", async () => {
    const title = `Legacy shape ${randomUUID().slice(0, 6)}`;
    await savePage(storeId(), null, { title, handle: "", body: "<p>Hello</p>", isPublished: false }, { id: staff.id, name: staff.name });

    expect(await pageEvent("page_created", title)).toMatchObject({
      message: `${staff.name} created the page “${title}”`,
      userId: staff.id,
      attributeToUser: true,
      attributeToApp: false,
      appTitle: null,
    });
  });

  it("names an app in the message too, now that they share one type", async () => {
    const title = `App shape ${randomUUID().slice(0, 6)}`;
    await savePage(storeId(), null, { title, handle: "", body: "<p>Hello</p>", isPublished: false }, APP);

    expect(await pageEvent("page_created", title)).toMatchObject({
      message: `${APP.title} created the page “${title}”`,
      userId: null,
      attributeToUser: false,
      attributeToApp: true,
      appTitle: APP.title,
    });
  });
});

describe("the activity log's actor", () => {
  it("tells a staff member, an app and the system apart", async () => {
    const byStaff = await saveProduct(storeId(), null, product("Logged by staff"), staff.id);
    const byApp = await saveProduct(storeId(), null, product("Logged by an app"), APP);
    const bySystem = await saveProduct(storeId(), null, product("Logged by nobody"), null);

    const { rows } = await listActivity(storeId(), { subjectType: "PRODUCT", page: 1 });
    const actorOf = (subjectId: string) => rows.find((r) => r.subjectId === subjectId && r.action === "create")?.actor;

    expect(actorOf(byStaff.id)).toEqual({ kind: "user", id: staff.id, name: staff.name });
    expect(actorOf(byApp.id)).toEqual({ kind: "app", title: APP.title });
    expect(actorOf(bySystem.id)).toBeNull();
  });

  it("keeps userName describing the staff case only, so nothing that reads it changes meaning", async () => {
    const byApp = await saveProduct(storeId(), null, product("Named by an app"), APP);

    const { rows } = await listActivity(storeId(), { subjectType: "PRODUCT", page: 1 });
    const row = rows.find((r) => r.subjectId === byApp.id && r.action === "create");
    expect(row).toMatchObject({ userId: null, userName: null });
    expect(row?.actor).toEqual({ kind: "app", title: APP.title });
  });

  it("still buckets an app under the log's 'system' filter, which selects rows with no user", async () => {
    const byApp = await saveProduct(storeId(), null, product("Filtered app write"), APP);

    const { rows } = await listActivity(storeId(), { subjectType: "PRODUCT", userId: "system", page: 1 });
    expect(rows.map((r) => r.subjectId)).toContain(byApp.id);
    expect(rows.every((r) => r.userId === null)).toBe(true);
  });

  it("narrows to one app by title, which the 'system' bucket cannot do", async () => {
    const other = { kind: "app", title: "Other App (Admin API)" } as const;
    const mine = await saveProduct(storeId(), null, product("Mine alone"), APP);
    const theirs = await saveProduct(storeId(), null, product("Theirs alone"), other);
    const staffWrite = await saveProduct(storeId(), null, product("Staff alone"), staff.id);

    const { rows } = await listActivity(storeId(), { subjectType: "PRODUCT", appTitle: APP.title, page: 1 });
    const subjects = rows.map((r) => r.subjectId);
    expect(subjects).toContain(mine.id);
    expect(subjects).not.toContain(theirs.id);
    expect(subjects).not.toContain(staffWrite.id);
    expect(rows.every((r) => r.actor?.kind === "app" && r.actor.title === APP.title)).toBe(true);
  });

  it("offers every app that has written, and only apps, for that filter", async () => {
    await saveProduct(storeId(), null, product("Listed app write"), APP);
    await saveProduct(storeId(), null, product("Listed staff write"), staff.id);

    const apps = await listActivityApps(storeId());
    expect(apps).toContain(APP.title);
    expect(apps).not.toContain(staff.name);
    // sorted, and each title appears once however many rows carry it
    expect(apps).toEqual([...new Set(apps)].sort((a, b) => a.localeCompare(b)));
  });
});
