import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { DEV_MAIL_DIR } from "@/server/email";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderPayment } from "@/server/modules/orders/place";
import { cancelOrder } from "@/server/modules/orders/operations";
import {
  deleteReviews,
  knownStoreId,
  listReviewsForAdmin,
  moderateReviews,
  publishedReviewsFor,
  replyToReview,
  reviewSummaryFor,
  submitReview,
  verifiedPurchaseOrderId,
} from "@/server/modules/reviews";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

/**
 * Product reviews against the real database (docs/PLAN.md Appendix S).
 *
 * What it is here to prove: nothing a stranger writes reaches the storefront reads before staff
 * publish it; "verified purchase" follows an order of the signed-in customer and nothing else; the
 * second review a customer writes is refused with a sentence rather than a P2002; and every write
 * leaves a PRODUCT event and a store-scoped list behind. Services only — the cached wrappers in
 * src/server/storefront/reviews.ts call cacheLife(), which throws outside a Next render.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
/** A store of its own for the list tests, whose whole-store counts are the point of the assertion. */
let listing: Awaited<ReturnType<typeof createTestStore>>;
/** The staff member the moderation tests act as. Made once, so a failing case cannot leak the row. */
let moderator: { id: string };
/** Read before anything has been sent, so the sweep at the end need not read the whole directory. */
const startedAt = Date.now() - 1;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Reviews");
  other = await createTestStore("Other Reviews");
  listing = await createTestStore("Listed Reviews");
  const id = `u-${Date.now().toString(36)}`;
  moderator = await db.user.create({ data: { id, name: "Moderator", email: `mod-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }, select: { id: true } });
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id, listing.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
  await listing.cleanup();
  // the moderator hangs off no organization, so nothing above cascades to it
  await db.user.deleteMany({ where: { id: moderator.id } });
  // staff notifications go to each store's own address, which is this file's and nobody else's
  const ours = new Set([ctx.store.email, other.store.email, listing.store.email]);
  sweepDevMail(startedAt, (to) => to.some((address) => ours.has(address)));
});

// ───────────── builders ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "CONTINUE",
  tracked: false,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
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

let n = 0;
/** An ACTIVE, published product of `store`. `saveProduct` publishes what it sets ACTIVE. */
async function makeProduct(over: Partial<ProductInput> = {}, store = storeId()) {
  const { id } = await saveProduct(store, null, productInput({ title: `Item ${++n}`, ...over }));
  return db.product.findUniqueOrThrow({ where: { id }, include: { variants: { include: { inventoryItem: true } } } });
}
type MadeProduct = Awaited<ReturnType<typeof makeProduct>>;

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

function orderLine(p: MadeProduct, quantity = 1): PlaceOrderLine {
  const v = p.variants[0];
  return {
    key: v.id,
    variantId: v.id,
    productId: p.id,
    title: p.title,
    variantTitle: null,
    sku: v.sku,
    vendor: p.vendor,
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
  };
}

const PAID: PlaceOrderPayment = { kind: "paid", gatewayName: "Manual" };
const UNPAID: PlaceOrderPayment = { kind: "manual", providerId: null, gatewayName: "Cash on delivery" };

async function place(p: MadeProduct, opts: { customerId?: string | null; payment?: PlaceOrderPayment; store?: string } = {}) {
  const input: PlaceOrderInput = {
    storeId: opts.store ?? storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    customerId: opts.customerId ?? null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines: [orderLine(p)],
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: opts.payment ?? PAID,
    sourceName: "web",
    paymentTaken: false,
    notifyCustomer: false,
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

let customerN = 0;
async function makeCustomer(store = storeId()) {
  return db.customer.create({ data: { storeId: store, email: `reviewer-${++customerN}-${Date.now().toString(36)}@example.com`, state: "ENABLED" } });
}

const submission = (over: Record<string, unknown> = {}) => ({ rating: 5, title: "Lovely", body: "Exactly as described.", authorName: "Ada", email: "ada@example.com", ...over });

/** The product's review events, in order. saveProduct writes a "create" event of its own first. */
const eventsFor = async (productId: string) =>
  (await db.event.findMany({ where: { storeId: storeId(), subjectType: "PRODUCT", subjectId: productId }, orderBy: { createdAt: "asc" } })).filter((e) => e.action.startsWith("review_"));

// ───────────── tests ─────────────

describe("submitting a review", () => {
  it("lands PENDING, invisible to the storefront reads until staff publish it", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission({ rating: 4 }));

    const row = await db.review.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("PENDING");
    expect(row.publishedAt).toBeNull();
    expect(row.verifiedPurchase).toBe(false);
    expect(row.customerId).toBeNull();
    expect(await publishedReviewsFor(storeId(), product.id)).toEqual([]);
    expect(await reviewSummaryFor(storeId(), product.id)).toMatchObject({ count: 0, average: null });
  });

  it("writes a PRODUCT event the online store owns, not a staff member", async () => {
    const product = await makeProduct();
    await submitReview(storeId(), product.id, submission());
    const [event] = await eventsFor(product.id);
    expect(event).toMatchObject({ action: "review_submitted", attributeToApp: true, appTitle: "Online Store", userId: null, attributeToUser: false });
    expect(event.message).toContain("waiting to be approved");
  });

  it("arms the staff notification inside the same transaction as the row", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission());
    const job = await db.job.findUniqueOrThrow({ where: { uniqueKey: `staff-new-review:${id}` } });
    expect(job.type).toBe("SEND_EMAIL");
    expect(job.storeId).toBe(storeId());
    expect(job.payload).toMatchObject({ kind: "STAFF_NEW_REVIEW", reviewId: id });
  });

  it("refuses a product of another store, a draft one and an unpublished one — and queues nothing", async () => {
    const elsewhere = await makeProduct({}, other.store.id);
    const draft = await makeProduct({ status: "DRAFT" });
    const unpublished = await makeProduct();
    await db.product.update({ where: { id: unpublished.id }, data: { publishedAt: null } });

    const before = await db.job.count({ where: { storeId: storeId(), type: "SEND_EMAIL" } });
    for (const id of [elsewhere.id, draft.id, unpublished.id, "no-such-product"]) {
      await expect(submitReview(storeId(), id, submission())).rejects.toBeInstanceOf(UserError);
    }
    expect(await db.review.count({ where: { storeId: storeId(), productId: { in: [elsewhere.id, draft.id, unpublished.id] } } })).toBe(0);
    expect(await db.job.count({ where: { storeId: storeId(), type: "SEND_EMAIL" } })).toBe(before);
  });

  it("refuses a second review from the same signed-in customer, with a sentence rather than a P2002", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    await submitReview(storeId(), product.id, submission(), { customerId: customer.id });
    await expect(submitReview(storeId(), product.id, submission({ body: "Second thoughts." }), { customerId: customer.id })).rejects.toThrow(/already reviewed/i);
    expect(await db.review.count({ where: { productId: product.id } })).toBe(1);
  });

  it("lets two guests using the same typed address both write one: the slot follows a session, never an email", async () => {
    const product = await makeProduct();
    await submitReview(storeId(), product.id, submission({ email: "ada@example.com" }));
    await submitReview(storeId(), product.id, submission({ email: "ADA@example.com", authorName: "Someone else" }));
    expect(await db.review.count({ where: { productId: product.id } })).toBe(2);
  });

  it("ignores a customerId that belongs to another store", async () => {
    const product = await makeProduct();
    const stranger = await makeCustomer(other.store.id);
    const { id } = await submitReview(storeId(), product.id, submission(), { customerId: stranger.id });
    expect((await db.review.findUniqueOrThrow({ where: { id } })).customerId).toBeNull();
  });
});

describe("verified purchase", () => {
  it("is set, with the order recorded, for a customer whose paid order has a line for the product", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    const order = await place(product, { customerId: customer.id });

    expect(await verifiedPurchaseOrderId(db, storeId(), product.id, customer.id)).toBe(order.orderId);
    const { id } = await submitReview(storeId(), product.id, submission(), { customerId: customer.id });
    const row = await db.review.findUniqueOrThrow({ where: { id } });
    expect(row.verifiedPurchase).toBe(true);
    expect(row.orderId).toBe(order.orderId);
  });

  it("is not set for the same address with no customer row behind it", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    await place(product, { customerId: customer.id });
    const { id } = await submitReview(storeId(), product.id, submission({ email: customer.email }));
    expect((await db.review.findUniqueOrThrow({ where: { id } })).verifiedPurchase).toBe(false);
  });

  it("is not set by a cancelled order, an unpaid one, or an order for a different product", async () => {
    const product = await makeProduct();
    const otherProduct = await makeProduct();

    const cancelledBuyer = await makeCustomer();
    const cancelled = await place(product, { customerId: cancelledBuyer.id });
    await cancelOrder(storeId(), cancelled.orderId, { reason: "CUSTOMER", refund: false, restock: false, notifyCustomer: false }, null);
    expect(await verifiedPurchaseOrderId(db, storeId(), product.id, cancelledBuyer.id)).toBeNull();

    // an order whose money never moved: placing a cash-on-delivery order must not earn the badge
    const unpaidBuyer = await makeCustomer();
    await place(product, { customerId: unpaidBuyer.id, payment: UNPAID });
    expect(await verifiedPurchaseOrderId(db, storeId(), product.id, unpaidBuyer.id)).toBeNull();

    const wrongItemBuyer = await makeCustomer();
    await place(otherProduct, { customerId: wrongItemBuyer.id });
    expect(await verifiedPurchaseOrderId(db, storeId(), product.id, wrongItemBuyer.id)).toBeNull();
    expect(await verifiedPurchaseOrderId(db, storeId(), otherProduct.id, wrongItemBuyer.id)).not.toBeNull();
  });

  it("never looks at another store's orders, and never at nobody", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    await place(product, { customerId: customer.id });
    expect(await verifiedPurchaseOrderId(db, other.store.id, product.id, customer.id)).toBeNull();
    expect(await verifiedPurchaseOrderId(db, storeId(), product.id, null)).toBeNull();
  });
});

describe("moderation", () => {
  it("publishing puts a review in both storefront reads and stamps publishedAt; hiding takes it back out", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission({ rating: 4 }));

    expect(await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, null)).toEqual({ count: 1 });
    const published = await db.review.findUniqueOrThrow({ where: { id } });
    expect(published.status).toBe("PUBLISHED");
    expect(published.publishedAt).not.toBeNull();
    expect((await publishedReviewsFor(storeId(), product.id)).map((r) => r.id)).toEqual([id]);
    expect(await reviewSummaryFor(storeId(), product.id)).toMatchObject({ count: 1, average: 4 });

    await moderateReviews(storeId(), { ids: [id], status: "HIDDEN" }, null);
    const hidden = await db.review.findUniqueOrThrow({ where: { id } });
    expect(hidden.status).toBe("HIDDEN");
    // publishedAt says exactly what PUBLISHED says — the CHECK in the migration insists on it
    expect(hidden.publishedAt).toBeNull();
    expect(await publishedReviewsFor(storeId(), product.id)).toEqual([]);
    expect(await reviewSummaryFor(storeId(), product.id)).toMatchObject({ count: 0, average: null });
  });

  it("publishes what the reviewer wrote and never the address they left", async () => {
    const product = await makeProduct();
    const email = `private-${Date.now().toString(36)}@example.com`;
    const { id } = await submitReview(storeId(), product.id, submission({ email }));
    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, null);

    // the one privacy promise of the feature: an address a shopper typed is for the store alone
    const [shown] = await publishedReviewsFor(storeId(), product.id);
    expect(shown).not.toHaveProperty("email");
    expect(JSON.stringify(shown)).not.toContain(email);
    // the admin is where it does show, so staff can answer the person who wrote
    expect((await listReviewsForAdmin(storeId(), { productId: product.id })).rows[0].email).toBe(email);
  });

  it("averages only what is published", async () => {
    const product = await makeProduct();
    const ids: string[] = [];
    for (const rating of [5, 4, 4]) ids.push((await submitReview(storeId(), product.id, submission({ rating }))).id);
    await moderateReviews(storeId(), { ids: ids.slice(0, 2), status: "PUBLISHED" }, null);

    const summary = await reviewSummaryFor(storeId(), product.id);
    expect(summary).toMatchObject({ count: 2, average: 4.5 });
    expect(summary.counts).toMatchObject({ 5: 1, 4: 1, 3: 0 });
  });

  it("writes an event per step, attributed to the staff member who took it", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission());

    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, moderator.id);
    await replyToReview(storeId(), id, { body: "Thanks, Ada!" }, moderator.id);
    await moderateReviews(storeId(), { ids: [id], status: "HIDDEN" }, moderator.id);
    await deleteReviews(storeId(), { ids: [id] }, moderator.id);

    const events = await eventsFor(product.id);
    expect(events.map((e) => e.action)).toEqual(["review_submitted", "review_published", "review_replied", "review_hidden", "review_deleted"]);
    for (const e of events.slice(1)) expect(e).toMatchObject({ userId: moderator.id, attributeToUser: true });
    expect(await db.review.count({ where: { id } })).toBe(0);
  });

  it("does nothing, and writes nothing, when the review is already in that state", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission());
    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, null);
    expect(await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, null)).toEqual({ count: 0 });
    expect((await eventsFor(product.id)).filter((e) => e.action === "review_published")).toHaveLength(1);
  });

  it("takes only this store's rows out of a mixed batch, and counts only those", async () => {
    const mine = await submitReview(storeId(), (await makeProduct()).id, submission());
    const theirs = await submitReview(other.store.id, (await makeProduct({}, other.store.id)).id, submission({ authorName: "Stranger" }));

    // the count is the count of what changed here, never of what was asked for
    expect(await moderateReviews(storeId(), { ids: [mine.id, theirs.id], status: "PUBLISHED" }, null)).toEqual({ count: 1 });
    expect((await db.review.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("PENDING");

    expect(await deleteReviews(storeId(), { ids: [mine.id, theirs.id] }, null)).toEqual({ count: 1 });
    expect(await db.review.count({ where: { id: mine.id } })).toBe(0);
    expect(await db.review.count({ where: { id: theirs.id } })).toBe(1);
  });

  it("refuses to touch another store's reviews", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission());
    await expect(moderateReviews(other.store.id, { ids: [id], status: "PUBLISHED" }, null)).rejects.toBeInstanceOf(UserError);
    await expect(deleteReviews(other.store.id, { ids: [id] }, null)).rejects.toBeInstanceOf(UserError);
    await expect(replyToReview(other.store.id, id, { body: "hello" }, null)).rejects.toBeInstanceOf(UserError);
    expect((await db.review.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
  });
});

describe("staff replies", () => {
  it("sets the body and the moment together, and clears both together", async () => {
    const product = await makeProduct();
    const { id } = await submitReview(storeId(), product.id, submission());
    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, null);

    await replyToReview(storeId(), id, { body: "  Thanks for writing!  " }, null);
    const replied = await db.review.findUniqueOrThrow({ where: { id } });
    expect(replied.replyBody).toBe("Thanks for writing!");
    expect(replied.repliedAt).not.toBeNull();
    expect((await publishedReviewsFor(storeId(), product.id))[0].reply?.body).toBe("Thanks for writing!");

    // the Review_reply_pair CHECK would reject either column moving on its own
    await replyToReview(storeId(), id, { body: null }, null);
    const cleared = await db.review.findUniqueOrThrow({ where: { id } });
    expect(cleared.replyBody).toBeNull();
    expect(cleared.repliedAt).toBeNull();
    expect((await publishedReviewsFor(storeId(), product.id))[0].reply).toBeNull();
  });
});

describe("the admin list", () => {
  it("counts its tabs under the same filter as its rows, and keeps to one store", async () => {
    const shop = listing.store.id;
    const product = await makeProduct({ title: "Reviewed Kettle" }, shop);
    const another = await makeProduct({ title: "Unreviewed Lamp" }, shop);
    const elsewhere = await makeProduct({ title: "Someone Else's Kettle" }, other.store.id);
    await submitReview(other.store.id, elsewhere.id, submission({ authorName: "Stranger" }));

    const pending = await submitReview(shop, product.id, submission({ authorName: "Ada", rating: 5 }));
    const toPublish = await submitReview(shop, product.id, submission({ authorName: "Grace", rating: 3 }));
    await submitReview(shop, another.id, submission({ authorName: "Katherine", rating: 2 }));
    await moderateReviews(shop, { ids: [toPublish.id], status: "PUBLISHED" }, null);

    const all = await listReviewsForAdmin(shop, {});
    expect(all.counts.all).toBe(3);
    expect(all.counts.PENDING).toBe(2);
    expect(all.counts.PUBLISHED).toBe(1);
    expect(all.rows.every((r) => r.authorName !== "Stranger")).toBe(true);

    const published = await listReviewsForAdmin(shop, { status: "published" });
    expect(published.rows.map((r) => r.id)).toEqual([toPublish.id]);
    // the tab counts stay the unfiltered ones, so the tabs do not move when you click one
    expect(published.counts.PENDING).toBe(2);

    const oneProduct = await listReviewsForAdmin(shop, { productId: product.id });
    expect(oneProduct.total).toBe(2);
    expect(oneProduct.counts.all).toBe(2);
    expect(oneProduct.rows.map((r) => r.id).sort()).toEqual([pending.id, toPublish.id].sort());

    const searched = await listReviewsForAdmin(shop, { q: "katherine" });
    expect(searched.rows.map((r) => r.authorName)).toEqual(["Katherine"]);
    expect(searched.counts.all).toBe(1);
    expect((await listReviewsForAdmin(shop, { q: "Unreviewed Lamp" })).rows.map((r) => r.product.title)).toEqual(["Unreviewed Lamp"]);
  });

  it("pages, newest first", async () => {
    const product = await makeProduct();
    for (const authorName of ["One", "Two", "Three"]) await submitReview(storeId(), product.id, submission({ authorName }));
    const first = await listReviewsForAdmin(storeId(), { productId: product.id, pageSize: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.total).toBe(3);
    expect(first.rows[0].authorName).toBe("Three");
    const second = await listReviewsForAdmin(storeId(), { productId: product.id, pageSize: 2, page: 2 });
    expect(second.rows.map((r) => r.authorName)).toEqual(["One"]);
  });

  it("shows the order behind a verified purchase so staff can name it", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    const order = await place(product, { customerId: customer.id });
    await submitReview(storeId(), product.id, submission(), { customerId: customer.id });
    const [row] = (await listReviewsForAdmin(storeId(), { productId: product.id })).rows;
    expect(row.verifiedPurchase).toBe(true);
    expect(row.order).toMatchObject({ id: order.orderId, name: order.name });
  });
});

describe("the store id the form posts", () => {
  it("is proved against the database before anything is keyed or cached on it", async () => {
    // submitProductReviewAction takes the store id as a Server Action argument, and both of the
    // things downstream of it remember what they were given: a rate-limit key becomes a row in
    // ApiRateWindow, and getTheme() is a "use cache" read. Keyed on an unproved id, an anonymous
    // caller picks a fresh bucket every request — so neither window can ever fire — and leaves a row
    // and a cache entry of its own invention behind each time.
    expect(await knownStoreId(storeId())).toBe(storeId());
    expect(await knownStoreId(`${storeId()}-nope`)).toBeNull();
    expect(await knownStoreId("forged-store-1")).toBeNull();
    // and another store's id is a real id: this check is existence, not tenancy, which is what the
    // template and password gates below it answer for
    expect(await knownStoreId(other.store.id)).toBe(other.store.id);
  });
});

describe("the staff notification", () => {
  /** Emails the file transport wrote since `since`, newest first. */
  const mailSince = (since: number) =>
    readdirSync(DEV_MAIL_DIR)
      .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
      .sort()
      .reverse()
      .map((f) => JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, f), "utf8")) as { to: string[]; subject: string; html: string });

  /**
   * Drain exactly one job. runJobs() claims across the whole database, so everything else is parked
   * two days out (past any session offset) first, RUNNING rows included — its stale-job recovery
   * would otherwise claim those too.
   */
  async function drainOnly(jobId: string) {
    const parked = await db.job.findMany({ where: { status: { in: ["PENDING", "RUNNING"] }, id: { not: jobId } }, select: { id: true, runAt: true } });
    await db.job.updateMany({ where: { id: { in: parked.map((j) => j.id) } }, data: { runAt: new Date(Date.now() + 2 * 86_400_000) } });
    registerAllJobHandlers();
    try {
      return await runJobs({ maxJobs: 5, budgetMs: 15_000 });
    } finally {
      for (const job of parked) await db.job.update({ where: { id: job.id }, data: { runAt: job.runAt } });
    }
  }

  it("reaches the store's address when the queue runs the job the submission armed", async () => {
    const product = await makeProduct({ title: "Notified Kettle" });
    const since = Date.now() - 1;
    const { id } = await submitReview(storeId(), product.id, submission({ rating: 4, authorName: "Ada" }));
    const ours = await db.job.findUniqueOrThrow({ where: { uniqueKey: `staff-new-review:${id}` }, select: { id: true } });
    expect((await drainOnly(ours.id)).processed).toBe(1);

    const delivery = await db.notificationDelivery.findFirstOrThrow({ where: { storeId: storeId(), kind: "STAFF_NEW_REVIEW" } });
    expect(delivery.status).toBe("SENT");
    // the store has no staff notification recipients, so it falls back to its own address, as STAFF_NEW_ORDER does
    expect(delivery.recipient).toBe(ctx.store.email);

    const mail = mailSince(since).find((m) => m.subject.includes("Notified Kettle"));
    expect(mail, "a STAFF_NEW_REVIEW email in .data/mail").toBeTruthy();
    expect(mail!.subject).toContain("New 4-star review of Notified Kettle");
    expect(mail!.to).toContain(ctx.store.email);
    expect(mail!.html).toContain("Ada");
    expect(mail!.html).toContain("Moderate reviews");
  });

  it("finishes rather than retrying when the review is deleted before the queue drains", async () => {
    // The job is armed inside the review's own transaction, and staff may delete a PENDING review at
    // any moment — clearing spam out of the moderation queue is the ordinary way to reach this.
    // Looking the review up with findUniqueOrThrow threw in prepare(), which is not a UserError and
    // not retryable in any useful sense: the queue spent all eight attempts over four hours of
    // backoff and landed FAILED, for an email that had nobody to be about.
    const product = await makeProduct({ title: "Deleted Kettle" });
    const before = await db.notificationDelivery.count({ where: { storeId: storeId(), kind: "STAFF_NEW_REVIEW" } });
    const { id } = await submitReview(storeId(), product.id, submission({ rating: 1, authorName: "Spammer" }));
    const ours = await db.job.findUniqueOrThrow({ where: { uniqueKey: `staff-new-review:${id}` }, select: { id: true } });
    await deleteReviews(storeId(), { ids: [id] }, null);

    expect((await drainOnly(ours.id)).processed).toBe(1);

    const job = await db.job.findUniqueOrThrow({ where: { id: ours.id } });
    expect(job.status).toBe("SUCCEEDED");
    expect(job.attempts).toBe(1);
    expect(job.lastError).toBeNull();
    // and nothing was logged as sent or suppressed: there was no email to have an outcome
    expect(await db.notificationDelivery.count({ where: { storeId: storeId(), kind: "STAFF_NEW_REVIEW" } })).toBe(before);
  });
});
