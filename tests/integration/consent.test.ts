import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Email marketing consent has four write surfaces — the admin's consent control, the unsubscribe
 * link, the customer's own account page and the opt-in checkbox at checkout — and this file is
 * about them agreeing. Whoever asks, a change writes the customer, one `email_marketing_consent`
 * entry on the timeline with `from`/`to` arguments, and one `customers/update`; a non-change writes
 * nothing at all.
 *
 * It also pins the invariant underneath: one address is one customer per store whatever case it was
 * typed in. The index that enforces it is over `lower("email")`, so every writer folds on the way
 * in through normalizeEmail() and every lookup compares the folded value — never Prisma's
 * `mode: "insensitive"`, which is ILIKE and would read `_` and `%` in an address as wildcards.
 *
 * Its own file rather than checkout.test.ts or webhooks.test.ts, which other items hold this wave.
 */

import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { customerCreateSchema, type CustomerCreateInput } from "@/lib/customers/schemas";
import { createCustomer, updateCustomer, updateMarketingConsent } from "@/server/modules/customers/mutations";
import { findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { updateCustomerProfile } from "@/server/modules/customer-accounts/profile";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { saveProduct } from "@/server/modules/products";
import { clearWebhookCache, createSubscription } from "@/server/modules/webhooks";
import { topicWire } from "@/server/modules/webhooks/topics";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  // the endpoint is never called: nothing here delivers, it only reads what was queued
  process.env.WEBHOOK_ALLOW_HTTP = "1";
  process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
  process.env.WEBHOOK_SECRET ||= "integration-webhook-secret";
  ctx = await createTestStore("Consent");
});

afterAll(async () => {
  await db.order.deleteMany({ where: { storeId: storeId() } });
  await ctx.cleanup();
});

beforeEach(async () => {
  await db.webhookDelivery.deleteMany({ where: { storeId: storeId() } });
  await db.webhookSubscription.deleteMany({ where: { storeId: storeId() } });
  await db.job.deleteMany({ where: { storeId: storeId() } });
  clearWebhookCache();
});

// ───────────── helpers ─────────────

const subscribe = (topic: "CUSTOMERS_UPDATE" | "CUSTOMERS_CREATE", path = "/hook") =>
  createSubscription(storeId(), { topic, uri: `http://127.0.0.1:9/${path.replace(/^\//, "")}`, enabled: true });

/** Every delivery queued for this store, newest last, then clear the log for the next assertion. */
async function queuedTopics() {
  const rows = await db.webhookDelivery.findMany({ where: { storeId: storeId() }, orderBy: { createdAt: "asc" } });
  await db.webhookDelivery.deleteMany({ where: { storeId: storeId() } });
  return rows.map((r) => topicWire(r.topic));
}

const consentEvents = (customerId: string) =>
  db.event.findMany({
    where: { storeId: storeId(), subjectType: "CUSTOMER", subjectId: customerId, action: "email_marketing_consent" },
    orderBy: { createdAt: "asc" },
  });

/** Fail loudly instead of sitting in a lock wait until the suite times out. */
async function within<T>(label: string, work: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms}ms — it is waiting on a lock`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const freshEmail = (local = "ada") => `${local}-${randomUUID().slice(0, 8)}@example.com`;

/** The new-customer form as the admin screens and the Admin API send it, before the shared schema. */
const adminForm = (over: { email?: string; acceptsMarketing?: boolean } = {}) =>
  customerCreateSchema.parse({
    firstName: "Ada",
    lastName: "Lovelace",
    email: freshEmail(),
    phone: "",
    note: "",
    tags: [],
    taxExempt: false,
    acceptsMarketing: false,
    address: null,
    ...over,
  });

// product / order builders, the same shapes tests/integration/webhooks.test.ts uses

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

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Item",
  handle: "",
  descriptionHtml: "",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "",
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

async function makeVariant(title: string, available = 10) {
  const { id } = await saveProduct(storeId(), null, product({ title, variants: [variant({ inventory: [{ locationId: ctx.location.id, available }] })] }));
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

const line = (v: Variant, quantity: number): PlaceOrderLine => ({
  key: v.id,
  variantId: v.id,
  productId: v.productId,
  title: v.product.title,
  variantTitle: null,
  sku: v.sku,
  vendor: v.product.vendor,
  imageUrl: null,
  quantity,
  unitPrice: v.price,
  discountedTotal: v.price * quantity,
  taxable: true,
  requiresShipping: true,
  weightGrams: 200,
  inventoryItemId: v.inventoryItemId,
  tracked: v.inventoryItem.tracked,
  inventoryPolicy: v.inventoryPolicy,
});

const address = {
  firstName: "Test",
  lastName: "Buyer",
  company: null,
  address1: "1 Main St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: "United States",
  countryCode: "US",
  zip: "62701",
  phone: null,
};

function orderInput(over: Partial<PlaceOrderInput> & Pick<PlaceOrderInput, "lines">): PlaceOrderInput {
  return {
    storeId: storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
}

const place = (input: PlaceOrderInput) => db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });

// ───────────── checkout ─────────────

describe("the opt-in checkbox at checkout", () => {
  it("records a brand-new buyer's consent the way every other surface does", async () => {
    await subscribe("CUSTOMERS_UPDATE");
    const email = freshEmail("optin");
    const v = await makeVariant("Opt-in Tee");

    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));

    const customer = await db.customer.findFirstOrThrow({ where: { storeId: storeId(), email } });
    expect(customer.emailMarketingState).toBe("SUBSCRIBED");
    expect(customer.emailMarketingOptInLevel).toBe("SINGLE_OPT_IN");
    expect(customer.emailMarketingUpdatedAt).not.toBeNull();

    const events = await consentEvents(customer.id);
    expect(events).toHaveLength(1);
    expect(events[0].arguments).toMatchObject({
      from: { state: "NOT_SUBSCRIBED", optInLevel: "UNKNOWN" },
      to: { state: "SUBSCRIBED", optInLevel: "SINGLE_OPT_IN" },
    });
    expect(events[0].message).toContain("Subscribed");
    // checkout is not a staff member: the entry is attributed to nobody
    expect(events[0].userId).toBeNull();
    expect(events[0].attributeToUser).toBe(false);

    expect(await queuedTopics()).toEqual(["customers/update"]);
  });

  it("says nothing the second time, and never downgrades", async () => {
    await subscribe("CUSTOMERS_UPDATE");
    const email = freshEmail("repeat");
    const v = await makeVariant("Repeat Tee", 20);

    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));
    const customer = await db.customer.findFirstOrThrow({ where: { storeId: storeId(), email } });
    expect(await queuedTopics()).toEqual(["customers/update"]);

    // a second order from a buyer who is already subscribed
    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));
    expect(await consentEvents(customer.id)).toHaveLength(1);
    expect(await queuedTopics()).toEqual([]);

    // and one with the box unticked takes nothing away
    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: false }));
    expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).emailMarketingState).toBe("SUBSCRIBED");
    expect(await consentEvents(customer.id)).toHaveLength(1);
    expect(await queuedTopics()).toEqual([]);

    // a buyer who confirmed by email keeps that: ticking a checkbox is not the proof a double opt-in is
    await updateMarketingConsent(storeId(), customer.id, { state: "SUBSCRIBED", optInLevel: "CONFIRMED_OPT_IN" }, null);
    expect(await queuedTopics()).toEqual(["customers/update"]);
    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));
    expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).emailMarketingOptInLevel).toBe("CONFIRMED_OPT_IN");
    expect(await consentEvents(customer.id)).toHaveLength(2);
    expect(await queuedTopics()).toEqual([]);
  });

  /**
   * A signed-in buyer reaches findOrCreateCustomer by id, not by email (checkout puts the cart's
   * customerId in the snapshot). That branch used to return the row untouched, so their tick of the
   * box was the one opt-in the store never heard about.
   */
  /**
   * The create half of the trail. A receiver subscribed to customers/create is how a store syncs new
   * customers into an email tool; before this, the one new subscriber of the day — the guest who
   * ticked the box at checkout — arrived as a customers/update for an id that receiver had never
   * seen, and was dropped.
   */
  it("announces a customer it created, not only the consent change", async () => {
    await subscribe("CUSTOMERS_CREATE");
    await subscribe("CUSTOMERS_UPDATE", "/hook-update");
    const email = freshEmail("announced");
    const v = await makeVariant("Announced Tee", 20);

    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));

    // sorted: both are queued inside one transaction, so they share a createdAt and their order in
    // the delivery log is not a thing to assert
    expect((await queuedTopics()).sort()).toEqual(["customers/create", "customers/update"]);

    // a second order finds the customer that is already there: nothing is created, nothing announced
    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));
    expect(await queuedTopics()).toEqual([]);
  });

  /**
   * The customers/update is queued inside placeOrder's transaction, so *when* it is queued decides
   * what a receiver is told. Queued where the consent used to be written — before the order existed
   * — its payload carried the counters from before this order, and a customer created at checkout
   * was announced as "0 orders, 0 spent" with nothing ever correcting it.
   */
  it("announces the customer as this order left them, not as they were before it", async () => {
    await subscribe("CUSTOMERS_UPDATE");
    const email = freshEmail("counted");
    const v = await makeVariant("Counted Tee", 20);

    await place(orderInput({ lines: [line(v, 1)], email, acceptsMarketing: true }));

    const delivery = await db.webhookDelivery.findFirstOrThrow({ where: { storeId: storeId(), topic: "CUSTOMERS_UPDATE" } });
    const payload = (delivery.payload as { data: { numberOfOrders: number; amountSpent: number } }).data;
    expect(payload.numberOfOrders).toBe(1);
    expect(payload.amountSpent).toBe(2500);
  });

  it("records a signed-in buyer's consent too, not only a new one's", async () => {
    await subscribe("CUSTOMERS_UPDATE");
    const email = freshEmail("signedin");
    const { id } = await createCustomer(storeId(), adminForm({ email }), null);
    expect((await db.customer.findUniqueOrThrow({ where: { id } })).emailMarketingState).toBe("NOT_SUBSCRIBED");
    await queuedTopics();

    const v = await makeVariant("Signed-in Tee", 20);
    await place(orderInput({ lines: [line(v, 1)], email, customerId: id, acceptsMarketing: true }));

    const customer = await db.customer.findUniqueOrThrow({ where: { id } });
    expect(customer.emailMarketingState).toBe("SUBSCRIBED");
    expect(customer.numberOfOrders).toBe(1);
    expect(await consentEvents(id)).toHaveLength(1);
    expect(await queuedTopics()).toEqual(["customers/update"]);
  });
});

// ───────────── the customer's own account page ─────────────

describe("the account page", () => {
  it("flips consent both ways without deadlocking, and announces each real change once", async () => {
    await subscribe("CUSTOMERS_UPDATE");
    const { id } = await createCustomer(storeId(), adminForm({ email: freshEmail("account") }), null);
    expect(await queuedTopics()).toEqual([]); // only customers/create is emitted there, and nobody subscribed to it

    const profile = (acceptsMarketing: boolean) => ({ firstName: "Ada", lastName: "Lovelace", acceptsMarketing });

    await within("subscribing from the account page", updateCustomerProfile(storeId(), id, profile(true)));
    expect((await db.customer.findUniqueOrThrow({ where: { id } })).emailMarketingState).toBe("SUBSCRIBED");
    expect(await consentEvents(id)).toHaveLength(1);
    expect(await queuedTopics()).toEqual(["customers/update"]);

    await within("unsubscribing from the account page", updateCustomerProfile(storeId(), id, profile(false)));
    const after = await db.customer.findUniqueOrThrow({ where: { id } });
    expect(after.emailMarketingState).toBe("UNSUBSCRIBED");
    // unsubscribing says nothing about how they originally said yes
    expect(after.emailMarketingOptInLevel).toBe("SINGLE_OPT_IN");
    const events = await consentEvents(id);
    expect(events).toHaveLength(2);
    expect(events[1].arguments).toMatchObject({ from: { state: "SUBSCRIBED" }, to: { state: "UNSUBSCRIBED" } });
    expect(await queuedTopics()).toEqual(["customers/update"]);

    // saving the same form again changes nothing, so it announces nothing
    await within("saving the profile unchanged", updateCustomerProfile(storeId(), id, profile(false)));
    expect(await consentEvents(id)).toHaveLength(2);
    expect(await queuedTopics()).toEqual([]);
  });
});

// ───────────── one address, one customer ─────────────

describe("the email fold", () => {
  it("refuses a second customer that differs only by case, even from a writer that skips the fold", async () => {
    const local = `ann-${randomUUID().slice(0, 8)}`;
    await createCustomer(storeId(), adminForm({ email: `Ann@${local}.com` }), null);

    // the direct create is the point: it is the writer that bypasses the zod fold
    await expect(db.customer.create({ data: { storeId: storeId(), email: `ANN@${local}.com` } })).rejects.toMatchObject({ code: "P2002" });
    expect(await db.customer.count({ where: { storeId: storeId(), email: { contains: local } } })).toBe(1);
  });

  /**
   * The fold has to live in the service, not only in the zod schema every admin form happens to go
   * through: createCustomer and updateCustomer are also the Admin API's writers and are called with
   * plain objects elsewhere in this codebase. These two assertions are the only ones that reach the
   * service-level fold — every other case in this file builds its input with customerCreateSchema,
   * which folds before the service sees it, so the service could stop folding and stay green.
   */
  it("stores one folded spelling whoever assembled the input", async () => {
    const local = `raw-${randomUUID().slice(0, 8)}`;
    // a raw object, not adminForm(): the service's own input, with no zod transform in front of it
    const rawInput = (email: string): CustomerCreateInput => ({ firstName: "Ann", lastName: "Raw", email, phone: null, note: null, tags: [], taxExempt: false, acceptsMarketing: false, address: null });

    const created = await createCustomer(storeId(), rawInput(`Ann@${local}.com`), null);
    expect((await db.customer.findUniqueOrThrow({ where: { id: created.id } })).email).toBe(`ann@${local}.com`);

    const moved = await createCustomer(storeId(), rawInput(`old-${local}@example.com`), null);
    await updateCustomer(storeId(), moved.id, { email: `Fresh@${local}.MiXeD.com` }, null);
    expect((await db.customer.findUniqueOrThrow({ where: { id: moved.id } })).email).toBe(`fresh@${local}.mixed.com`);
  });

  it("finds the customer that is already there, on every surface", async () => {
    const local = `folded-${randomUUID().slice(0, 8)}`;
    const lower = `${local}@example.com`;
    const mixed = `${local.toUpperCase()}@Example.COM`;
    const { id } = await createCustomer(storeId(), adminForm({ email: lower }), null);

    // the admin's own create, and the Admin API, both go through the shared service's input schema
    await expect(createCustomer(storeId(), adminForm({ email: mixed }), null)).rejects.toMatchObject({
      fieldErrors: { email: ["A customer with this email already exists"] },
    });

    // the admin's update, moving another customer onto the same address
    const other = await createCustomer(storeId(), adminForm({ email: freshEmail("other") }), null);
    await expect(updateCustomer(storeId(), other.id, { email: mixed }, null)).rejects.toMatchObject({
      fieldErrors: { email: ["A customer with this email already exists"] },
    });

    // and checkout attaches the order to the customer that is already there
    const v = await makeVariant("Folded Tee", 20);
    await place(orderInput({ lines: [line(v, 1)], email: lower }));
    await place(orderInput({ lines: [line(v, 1)], email: mixed }));

    const rows = await db.customer.findMany({ where: { storeId: storeId(), email: { contains: local, mode: "insensitive" } } });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id);
    expect(rows[0].numberOfOrders).toBe(2);
    expect(rows[0].email).toBe(lower);
  });

  /**
   * The direction matters, and it is the opposite of the obvious one. Prisma's
   * `{ equals, mode: "insensitive" }` compiles to `"email" ILIKE $1` with the *searched* address as
   * the pattern — so the hazard is a buyer whose own address contains `_` or `%`, matching a
   * customer already in the store who is not them. Comparing `lower("email")` has no patterns in it
   * at all.
   */
  /**
   * `findCustomerIdByEmail` is that fold with a name: one query for the five surfaces that each used
   * to spell their own lookup. It is added here with no call site yet — the rewiring is its own item
   * — so this case is the only thing holding it to the contract. The two halves are the whole
   * contract: `_` is a character (an ILIKE lookup would answer with the store's lookalike), and case
   * is not (a case-sensitive lookup would miss the customer who is already there).
   */
  it("findCustomerIdByEmail folds case and reads _ as a character", async () => {
    const local = `helper-${randomUUID().slice(0, 8)}`;
    const stored = `john${local}@example.com`;
    const { id } = await createCustomer(storeId(), adminForm({ email: stored }), null);

    expect(await findCustomerIdByEmail(db, storeId(), `j_hn${local}@example.com`)).toBeNull();
    expect(await findCustomerIdByEmail(db, storeId(), `JOHN${local}@Example.COM`)).toBe(id);
    expect(await findCustomerIdByEmail(db, storeId(), `  ${stored.toUpperCase()}  `)).toBe(id);
    expect(await findCustomerIdByEmail(db, storeId(), stored)).toBe(id);
    // a blank address is not a question, and another store's customer is not this store's answer
    expect(await findCustomerIdByEmail(db, storeId(), "")).toBeNull();
    expect(await findCustomerIdByEmail(db, randomUUID(), stored)).toBeNull();
    // and it reads its caller's own transaction, which is why the client comes first
    const rolledBack = db.$transaction(async (tx) => {
      const inside = await tx.customer.create({ data: { storeId: storeId(), email: `tx-${local}@example.com` } });
      expect(await findCustomerIdByEmail(tx, storeId(), `TX-${local}@Example.com`)).toBe(inside.id);
      throw new Error("rollback");
    });
    await expect(rolledBack).rejects.toThrow("rollback");
    expect(await findCustomerIdByEmail(db, storeId(), `tx-${local}@example.com`)).toBeNull();
  });

  it("treats _ and % in a searched address as characters, not wildcards", async () => {
    const local = `wild-${randomUUID().slice(0, 8)}`;
    const underscored = { stored: `axb${local}@example.com`, searched: `a_b${local}@example.com` };
    const percented = { stored: `apqb${local}@example.com`, searched: `a%b${local}@example.com` };
    const first = await createCustomer(storeId(), adminForm({ email: underscored.stored }), null);
    const second = await createCustomer(storeId(), adminForm({ email: percented.stored }), null);

    // the admin's own pre-check: neither searched address is a duplicate of the row it matches under ILIKE
    const third = await createCustomer(storeId(), adminForm({ email: underscored.searched }), null);
    expect(third.id).not.toBe(first.id);

    // and checkout gives the order its own customer rather than the store's lookalike
    const v = await makeVariant("Wildcard Tee", 20);
    await place(orderInput({ lines: [line(v, 1)], email: percented.searched }));

    const byEmail = new Map((await db.customer.findMany({ where: { storeId: storeId(), email: { contains: local } } })).map((c) => [c.email, c]));
    expect([...byEmail.keys()].sort()).toEqual([percented.searched, percented.stored, underscored.searched, underscored.stored].sort());
    expect(byEmail.get(percented.stored)!.id).toBe(second.id);
    expect(byEmail.get(percented.stored)!.numberOfOrders).toBe(0);
    expect(byEmail.get(percented.searched)!.numberOfOrders).toBe(1);
  });
});
