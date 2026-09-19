import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { runJobs } from "@/server/jobs";
import { registerAllJobHandlers } from "@/server/jobs/handlers";
import { DEV_MAIL_DIR } from "@/server/email";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { listActivity } from "@/server/modules/staff/activity";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderPayment } from "@/server/modules/orders/place";
import { cancelOrder } from "@/server/modules/orders/operations";
import { listOrders } from "@/server/modules/orders/queries";
import { listReturns } from "@/server/modules/orders/returns";
import { addCustomerAddress, deleteCustomer, redactCustomer, updateCustomer, updateMarketingConsent } from "@/server/modules/customers";
import { audienceWhere, campaignJobKey, createCampaign, runCampaignBatch, sendCampaignNow } from "@/server/modules/campaigns";
import { clearWebhookCache, createSubscription } from "@/server/modules/webhooks";
import { topicWire } from "@/server/modules/webhooks/topics";
import { REASON_NO_RECIPIENT, sendNotification } from "@/server/modules/notifications";
import {
  deleteReviews,
  knownStoreId,
  listReviewsForAdmin,
  moderateReviews,
  myReviews,
  publishedReviewsFor,
  REDACTED_AUTHOR_NAME,
  replyToReview,
  reviewSummaryFor,
  reviseOwnReview,
  submitReview,
  verifiedPurchaseOrderId,
  withdrawOwnReview,
} from "@/server/modules/reviews";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import type { JobRow } from "@/server/jobs";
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
/**
 * A store of its own for the redaction tests: they send a real campaign and read the whole store's
 * webhook log, so a customer any other test left subscribed here would change what they assert.
 */
let redaction: Awaited<ReturnType<typeof createTestStore>>;
/** The staff member the moderation tests act as. Made once, so a failing case cannot leak the row. */
let moderator: { id: string };
/** The storefront login the redacted customer signs in with, so the disconnect has something to cut. */
let accountHolder: { id: string };
/** Read before anything has been sent, so the sweep at the end need not read the whole directory. */
const startedAt = Date.now() - 1;
const storeId = () => ctx.store.id;
/** Every address the redaction tests mail, and no address any other writer of .data/mail uses. */
const REDACTION_ADDRESS = /^redaction-[a-z0-9_.-]+@example\.com$/;

beforeAll(async () => {
  ctx = await createTestStore("Reviews");
  other = await createTestStore("Other Reviews");
  listing = await createTestStore("Listed Reviews");
  redaction = await createTestStore("Redacted Reviews");
  const id = `u-${Date.now().toString(36)}`;
  moderator = await db.user.create({ data: { id, name: "Moderator", email: `mod-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }, select: { id: true } });
  accountHolder = await db.user.create({
    data: { id: `a-${id}`, name: "Shopper", email: `shopper-${id}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    select: { id: true },
  });
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id, listing.store.id, redaction.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
  await listing.cleanup();
  await redaction.cleanup();
  // these two hang off no organization, so nothing above cascades to them
  await db.user.deleteMany({ where: { id: { in: [moderator.id, accountHolder.id] } } });
  // staff notifications go to each store's own address, which is this file's and nobody else's;
  // the campaign the redaction tests send goes to addresses only they ever use
  const ours = new Set([ctx.store.email, other.store.email, listing.store.email, redaction.store.email]);
  sweepDevMail(startedAt, (to) => to.some((address) => ours.has(address) || REDACTION_ADDRESS.test(address)));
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

/** A code discount to put on the order, so it leaves a `DiscountUsage` row carrying the buyer's address. */
type PlacedCode = { discountId: string; code: string; amount: number };

async function place(p: MadeProduct, opts: { customerId?: string | null; payment?: PlaceOrderPayment; store?: string; email?: string; code?: PlacedCode } = {}) {
  const code = opts.code;
  const input: PlaceOrderInput = {
    storeId: opts.store ?? storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: opts.email ?? "buyer@example.com",
    phone: null,
    customerId: opts.customerId ?? null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines: [orderLine(p)],
    applications: code
      ? [
          {
            index: 0,
            type: "DISCOUNT_CODE",
            discountId: code.discountId,
            redeemCodeId: null,
            title: code.code,
            code: code.code,
            discountClass: "ORDER",
            allocationMethod: "ACROSS",
            targetSelection: "ALL",
            targetType: "LINE_ITEM",
            valueType: "FIXED_AMOUNT",
            percentageBps: null,
            amount: code.amount,
          },
        ]
      : [],
    allocations: code ? [{ applicationIndex: 0, lineKey: p.variants[0].id, amount: code.amount }] : [],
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

    // and the activity log reads it as the online store rather than as a blank Staff cell: the row
    // carries no user id, so before the log knew about app actors it was indistinguishable from a
    // cron or checkout write
    const { rows } = await listActivity(storeId(), { subjectType: "PRODUCT", page: 1 });
    const logged = rows.find((r) => r.subjectId === product.id && r.action === "review_submitted");
    expect(logged?.actor).toEqual({ kind: "app", title: "Online Store" });
    expect(logged?.userName).toBeNull();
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

describe("a customer's own review", () => {
  /**
   * The account area's two writes (docs/PLAN.md Appendix W). Ownership is the whole point: the only
   * thing that proves a review is yours is `Review.customerId`, which is set from a session and never
   * from a typed address, so every case below that tries somebody else's review must come back with a
   * sentence and change nothing.
   */

  it("lists this customer's reviews in this store, and nobody else's", async () => {
    const product = await makeProduct();
    const another = await makeProduct();
    const me = await makeCustomer();
    const someoneElse = await makeCustomer();
    const mine = await submitReview(storeId(), product.id, submission({ body: "Mine." }), { customerId: me.id });
    await submitReview(storeId(), another.id, submission({ body: "Also mine." }), { customerId: me.id });
    await submitReview(storeId(), product.id, submission({ body: "Theirs." }), { customerId: someoneElse.id });
    // a guest review of the same product, carrying no customerId at all
    await submitReview(storeId(), product.id, submission({ body: "A stranger's." }));

    const rows = await myReviews(storeId(), me.id);
    expect(rows.map((r) => r.body).sort()).toEqual(["Also mine.", "Mine."]);
    expect(rows.find((r) => r.id === mine.id)?.product).toMatchObject({ id: product.id, title: product.title, handle: product.handle });
    // and the same customer id is worth nothing in another store
    expect(await myReviews(other.store.id, me.id)).toEqual([]);
  });

  it("sends a published review back to PENDING when its author rewrites it, keeping the row it was", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    const { id } = await submitReview(storeId(), product.id, submission({ rating: 5, title: "Lovely", body: "Exactly as described." }), { customerId: customer.id });
    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, moderator.id);
    expect((await publishedReviewsFor(storeId(), product.id)).map((r) => r.id)).toEqual([id]);

    await reviseOwnReview(storeId(), customer.id, id, { rating: 2, title: "  Second thoughts  ", body: "  It broke after a week.  " });

    const row = await db.review.findUniqueOrThrow({ where: { id } });
    expect(row.id).toBe(id);
    expect(row.customerId).toBe(customer.id);
    expect(row.rating).toBe(2);
    expect(row.title).toBe("Second thoughts");
    expect(row.body).toBe("It broke after a week.");
    // the Review_published_pair CHECK requires the two to move together, and staff have to see the
    // new words before the storefront does
    expect(row.status).toBe("PENDING");
    expect(row.publishedAt).toBeNull();
    // the stale badge goes with the status: this row has not been moderated since it changed
    expect(row.moderatedByUserId).toBeNull();
    expect(await publishedReviewsFor(storeId(), product.id)).toEqual([]);
    expect(await reviewSummaryFor(storeId(), product.id)).toMatchObject({ count: 0, average: null });

    // what it never changes: the identity the moderation queue trusts
    expect(row.authorName).toBe("Ada");
    expect(row.email).toBe("ada@example.com");

    // submitted, published, revised — the rewrite is the store's own record that the words changed
    expect((await eventsFor(product.id)).map((e) => e.action)).toEqual(["review_submitted", "review_published", "review_revised"]);
    const revised = (await eventsFor(product.id)).at(-1)!;
    expect(revised).toMatchObject({ action: "review_revised", attributeToApp: true, appTitle: "Online Store", userId: null, attributeToUser: false });
    expect(revised.message).toContain("waiting to be approved");
  });

  it("refuses another customer's review, a guest's, one from another store and one that is gone", async () => {
    const product = await makeProduct();
    const mine = await makeProduct();
    const author = await makeCustomer();
    const stranger = await makeCustomer();
    const { id } = await submitReview(storeId(), product.id, submission({ body: "The author's words." }), { customerId: author.id });
    const guest = await submitReview(storeId(), mine.id, submission({ body: "Nobody's in particular." }));
    const elsewhere = await makeProduct({}, other.store.id);
    const abroad = await submitReview(other.store.id, elsewhere.id, submission({ body: "Another store's." }), { customerId: (await makeCustomer(other.store.id)).id });

    const rewrite = { rating: 1, body: "Rewritten by somebody else." };
    await expect(reviseOwnReview(storeId(), stranger.id, id, rewrite)).rejects.toBeInstanceOf(UserError);
    // a review left while signed out has no customerId to match, so nobody owns it
    await expect(reviseOwnReview(storeId(), stranger.id, guest.id, rewrite)).rejects.toBeInstanceOf(UserError);
    // the same id, read through the wrong store
    await expect(reviseOwnReview(storeId(), author.id, abroad.id, rewrite)).rejects.toBeInstanceOf(UserError);
    await expect(reviseOwnReview(storeId(), author.id, "no-such-review", rewrite)).rejects.toBeInstanceOf(UserError);
    await expect(withdrawOwnReview(storeId(), stranger.id, id)).rejects.toBeInstanceOf(UserError);
    await expect(withdrawOwnReview(storeId(), stranger.id, guest.id)).rejects.toBeInstanceOf(UserError);

    // nothing moved
    expect((await db.review.findUniqueOrThrow({ where: { id } })).body).toBe("The author's words.");
    expect((await db.review.findUniqueOrThrow({ where: { id: guest.id } })).body).toBe("Nobody's in particular.");
    expect((await db.review.findUniqueOrThrow({ where: { id: abroad.id } })).body).toBe("Another store's.");
    expect(await eventsFor(product.id)).toEqual([expect.objectContaining({ action: "review_submitted" })]);
  });

  it("frees the one-per-product slot when its author withdraws it", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    const { id } = await submitReview(storeId(), product.id, submission({ body: "First attempt." }), { customerId: customer.id });
    await moderateReviews(storeId(), { ids: [id], status: "PUBLISHED" }, moderator.id);

    await withdrawOwnReview(storeId(), customer.id, id);
    expect(await db.review.findUnique({ where: { id } })).toBeNull();
    expect(await publishedReviewsFor(storeId(), product.id)).toEqual([]);
    const withdrawn = (await eventsFor(product.id)).at(-1);
    expect(withdrawn).toMatchObject({ action: "review_withdrawn", attributeToApp: true, appTitle: "Online Store", userId: null });

    // the partial unique index is on (productId, customerId), so the deleted row gave the slot back
    const second = await submitReview(storeId(), product.id, submission({ body: "Second attempt." }), { customerId: customer.id });
    expect((await db.review.findUniqueOrThrow({ where: { id: second.id } })).body).toBe("Second attempt.");
    expect(await myReviews(storeId(), customer.id)).toHaveLength(1);
  });

  it("refuses a rewrite that would not have been accepted as a review in the first place", async () => {
    const product = await makeProduct();
    const customer = await makeCustomer();
    const { id } = await submitReview(storeId(), product.id, submission({ body: "Worth keeping." }), { customerId: customer.id });
    for (const bad of [{ rating: 9, body: "Out of range." }, { rating: 4, body: "   " }, { rating: 4, body: "x".repeat(2001) }]) {
      await expect(reviseOwnReview(storeId(), customer.id, id, bad)).rejects.toThrow();
    }
    expect((await db.review.findUniqueOrThrow({ where: { id } })).body).toBe("Worth keeping.");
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

// ───────────── redaction ─────────────

/**
 * Honouring a deletion request for someone who has ordered (docs/PLAN.md Phase 6).
 *
 * deleteCustomer refuses exactly this person — orders are the store's records and they keep their
 * customer — so before redactCustomer there was no erasure path at all for the customers whose data
 * a store actually holds. What these tests pin: the Customer row survives with nothing personal left
 * on it, the order and its address snapshot are untouched, the reviews keep their rating and words
 * while losing the reviewer, and no mailer can reach the person afterwards.
 */
describe("redacting a customer's personal data", () => {
  const shop = () => redaction.store.id;

  let seq = 0;
  const redactionEmail = (local: string) => `redaction-${local}-${Date.now().toString(36)}${seq++}@example.com`;

  /** A customer of the redaction store with everything a deletion request is about. */
  async function makeSubject(local = "target", opts: { userId?: string; email?: string } = {}) {
    const email = opts.email ?? redactionEmail(local);
    const customer = await db.customer.create({
      data: {
        storeId: shop(),
        email,
        firstName: "Ada",
        lastName: "Lovelace",
        // ++seq, not seq: a caller that brings its own address never went through `redactionEmail`,
        // and the phone is unique per store too
        phone: `+1555${String(9_000_000 + ++seq).slice(0, 7)}`,
        note: "Prefers email",
        state: "ENABLED",
        verifiedEmail: Boolean(opts.userId),
        userId: opts.userId ?? null,
        emailMarketingState: "SUBSCRIBED",
        emailMarketingOptInLevel: "SINGLE_OPT_IN",
      },
      select: { id: true },
    });
    const home = await db.customerAddress.create({
      data: { storeId: shop(), customerId: customer.id, firstName: "Ada", lastName: "Lovelace", address1: "12 Analytical Way", city: "London", countryCode: "GB", zip: "EC1A 1AA" },
      select: { id: true },
    });
    await db.customer.update({ where: { id: customer.id }, data: { defaultAddressId: home.id } });
    await db.metafield.create({
      data: { storeId: shop(), ownerType: "CUSTOMER", ownerId: customer.id, namespace: "custom", key: `loyalty-${seq}`, type: "single_line_text_field", value: "gold" },
    });
    return { id: customer.id, email };
  }

  it("keeps the store's records and takes the person out of them", async () => {
    const product = await makeProduct({ title: "Redacted Kettle" }, shop());
    // an underscore in the local part, which is an ordinary character in an address and a
    // single-character wildcard under ILIKE: `lookalike` differs from it only there
    const stamp = `${Date.now().toString(36)}${seq++}`;
    const email = `redaction-ada_b-${stamp}@example.com`;
    const lookalike = `redaction-adaxb-${stamp}@example.com`;
    const { id: customerId } = await makeSubject("target", { userId: accountHolder.id, email });
    // a code redeemed on the order, because `DiscountUsage` copies `Order.email` onto a row of its
    // own (src/server/modules/orders/place.ts) that nothing displays and no sweep ages out
    const discount = await db.discount.create({
      data: { storeId: shop(), title: "REDACT5", method: "CODE", type: "BASIC", discountClass: "ORDER", valueType: "FIXED_AMOUNT", amount: 500 },
      select: { id: true },
    });
    const code = { discountId: discount.id, code: "REDACT5", amount: 500 };
    const order = await place(product, { customerId, store: shop(), email, code });
    // one email the store really sent them about it: `NotificationDelivery.recipient` is the same
    // shape of leftover, kept for 90 days by the retention sweep
    await sendNotification({ kind: "ORDER_CONFIRMATION", orderId: order.orderId }, null);
    expect((await db.notificationDelivery.findMany({ where: { storeId: shop(), customerId }, select: { recipient: true } })).map((d) => d.recipient)).toEqual([email]);
    // …and one the store sent *itself* about the same order. It carries this buyer's customerId (the
    // staff kinds share `refs` with the confirmation) while addressing the store's own notification
    // recipients, and its default subject prints the buyer's address. Both halves are asserted below:
    // the recipient is the store's and must survive, the subject is the buyer's and must not.
    await sendNotification({ kind: "STAFF_NEW_ORDER", orderId: order.orderId }, null);
    const staffMail = await db.notificationDelivery.findFirstOrThrow({ where: { storeId: shop(), customerId, kind: "STAFF_NEW_ORDER" }, select: { id: true, recipient: true, subject: true } });
    expect(staffMail.recipient, "the staff alert goes to the store, not the buyer").not.toBe(email);
    expect(staffMail.recipient.length).toBeGreaterThan(0);
    expect(staffMail.subject, "the staff alert names the buyer in its subject").toContain(email);

    // a second customer, whose own address differs from theirs only where the underscore is…
    const { id: neighbourId } = await makeSubject("neighbour", { email: lookalike });
    const neighbourOrder = await place(product, { customerId: neighbourId, store: shop(), email: lookalike, code });
    await sendNotification({ kind: "ORDER_CONFIRMATION", orderId: neighbourOrder.orderId }, null);
    // …and one order of that second customer placed with *this* person's address in another case, the
    // way a signed-in buyer who types a different contact address at checkout leaves one: the row
    // names somebody else and still carries the address the request is about
    const addressedOrder = await place(product, { customerId: neighbourId, store: shop(), email: email.toUpperCase(), code });

    // the case the hard delete refuses, which is the reason this path exists at all
    await expect(deleteCustomer(shop(), customerId)).rejects.toThrow(/can't be deleted/i);

    const signedIn = await submitReview(shop(), product.id, submission({ email, authorName: "Ada", body: "Boils fast." }), { customerId });
    // the row the customerId foreign key cannot reach: the same person, signed out, typing the same
    // address in a different case
    const guest = await submitReview(shop(), product.id, submission({ email: email.toUpperCase(), authorName: "Ada L.", rating: 4, body: "Bought a second one." }));
    // the row a `mode: "insensitive"` match would blank as well, because it compiles to ILIKE
    const stranger = await submitReview(shop(), product.id, submission({ email: lookalike, authorName: "Grace", rating: 3 }));

    clearWebhookCache();
    const { subscription } = await createSubscription(shop(), { topic: "CUSTOMERS_UPDATE", uri: "http://127.0.0.1:9/customers-update", enabled: true });
    await db.webhookDelivery.deleteMany({ where: { storeId: shop() } });

    const result = await redactCustomer(shop(), customerId, moderator.id);
    expect(result.reviews).toBe(2);

    // ── the customer row survives, with nothing personal on it ──
    const after = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(after.email).toBeNull();
    expect(after.phone).toBeNull();
    expect(after.firstName).toBeNull();
    expect(after.lastName).toBeNull();
    expect(after.note).toBeNull();
    expect(after.state).toBe("DISABLED");
    expect(after.emailMarketingState).toBe("REDACTED");
    // the storefront login is cut: it signs in with an address this row no longer has
    expect(after.userId).toBeNull();
    expect(after.verifiedEmail).toBe(false);
    expect(await db.user.count({ where: { id: accountHolder.id } })).toBe(1);
    expect(after.defaultAddressId).toBeNull();
    expect(await db.customerAddress.count({ where: { customerId } })).toBe(0);
    expect(await db.metafield.count({ where: { storeId: shop(), ownerType: "CUSTOMER", ownerId: customerId } })).toBe(0);

    // ── the order and its address snapshot are the store's records and are untouched ──
    const orderRow = await db.order.findUniqueOrThrow({ where: { id: order.orderId }, include: { shippingAddress: true, billingAddress: true } });
    expect(orderRow.customerId).toBe(customerId);
    expect(orderRow.email).toBe(email);
    expect(orderRow.shippingAddress?.address1).toBe(address.address1);
    expect(orderRow.shippingAddress?.lastName).toBe(address.lastName);
    expect(orderRow.billingAddress?.zip).toBe(address.zip);

    // ── the code they redeemed keeps the sale and loses the address ──
    const usage = await db.discountUsage.findFirstOrThrow({ where: { storeId: shop(), orderId: order.orderId } });
    expect(usage.email).toBeNull();
    // the row itself is the store's record that this code was redeemed on this order, and it stays
    expect([usage.customerId, usage.discountId, usage.orderId]).toEqual([customerId, discount.id, order.orderId]);
    // the address on somebody else's order goes too, because it is still this person's address
    const addressed = await db.discountUsage.findFirstOrThrow({ where: { storeId: shop(), orderId: addressedOrder.orderId } });
    expect(addressed.email).toBeNull();
    expect(addressed.customerId).toBe(neighbourId);
    // and the address that differs only where the underscore is does not, which an ILIKE match would
    const neighbour = await db.discountUsage.findFirstOrThrow({ where: { storeId: shop(), orderId: neighbourOrder.orderId } });
    expect(neighbour.email).toBe(lookalike);

    // ── the log of every email sent to them keeps the row and loses the recipient ──
    const mailed = await db.notificationDelivery.findMany({ where: { storeId: shop(), customerId, kind: "ORDER_CONFIRMATION" }, select: { recipient: true, kind: true, orderId: true } });
    // the row still says which email this was and which order it was about; only the address goes
    expect(mailed.map((d) => [d.kind, d.orderId, d.recipient])).toEqual([["ORDER_CONFIRMATION", order.orderId, ""]]);
    // and the log of what was sent to the customer next door is untouched
    expect((await db.notificationDelivery.findMany({ where: { storeId: shop(), customerId: neighbourId, kind: "ORDER_CONFIRMATION" }, select: { recipient: true } })).map((d) => d.recipient)).toEqual([
      lookalike,
    ]);

    // ── the mail the store sent itself about them keeps its recipient and loses their address ──
    const staffAfter = await db.notificationDelivery.findUniqueOrThrow({ where: { id: staffMail.id }, select: { recipient: true, subject: true } });
    // the store's record of which of its own people were told about this order is the store's, not
    // the person's: erasing it would answer a deletion request with somebody else's data
    expect(staffAfter.recipient).toBe(staffMail.recipient);
    // but the address the subject prints is theirs, and the delivery log draws the subject one line
    // above the recipient
    expect(staffAfter.subject).not.toContain(email);
    expect(staffAfter.subject).toContain("[redacted]");
    // the rest of the subject is intact, so the merchant can still tell which email the row is
    expect(staffAfter.subject).toContain(orderRow.name);

    // ── the reviews keep what they said and lose who said it ──
    const rows = await db.review.findMany({ where: { id: { in: [signedIn.id, guest.id, stranger.id] } }, orderBy: { createdAt: "asc" } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of [signedIn.id, guest.id]) {
      const row = byId.get(id)!;
      expect(row.email).toBeNull();
      expect(row.authorName).toBe(REDACTED_AUTHOR_NAME);
    }
    expect(byId.get(signedIn.id)!.body).toBe("Boils fast.");
    expect(byId.get(signedIn.id)!.rating).toBe(5);
    expect(byId.get(guest.id)!.body).toBe("Bought a second one.");
    expect(byId.get(guest.id)!.rating).toBe(4);
    // and nobody else's review moved — not even the address that differs only where the underscore is
    expect(byId.get(stranger.id)!.authorName).toBe("Grace");
    expect(byId.get(stranger.id)!.email).toBe(lookalike);

    // ── the timeline says it happened, and holds nothing of the person any more ──
    const events = await db.event.findMany({ where: { storeId: shop(), subjectType: "CUSTOMER", subjectId: customerId }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["redacted"]);
    expect(events[0]).toMatchObject({ userId: moderator.id, attributeToUser: true });
    expect(JSON.stringify(events)).not.toContain(email);

    // ── one customers/update, carrying no address and no address book ──
    const deliveries = await db.webhookDelivery.findMany({ where: { storeId: shop() }, orderBy: { createdAt: "asc" } });
    expect(deliveries.map((d) => topicWire(d.topic))).toEqual(["customers/update"]);
    const envelope = deliveries[0].payload as { data: { email: string | null; phone: string | null; defaultAddress: unknown; emailMarketingState: string } };
    expect(envelope.data.email).toBeNull();
    expect(envelope.data.phone).toBeNull();
    expect(envelope.data.defaultAddress).toBeNull();
    expect(envelope.data.emailMarketingState).toBe("REDACTED");
    expect(JSON.stringify(envelope)).not.toContain(email.split("@")[0]);

    await db.webhookSubscription.delete({ where: { id: subscription.id } });
    clearWebhookCache();
  });

  it("refuses a second redaction rather than pretending it did something", async () => {
    const { id: customerId } = await makeSubject("twice");
    await redactCustomer(shop(), customerId, null);
    await expect(redactCustomer(shop(), customerId, null)).rejects.toBeInstanceOf(UserError);
    await expect(redactCustomer(shop(), customerId, null)).rejects.toThrow(/already been redacted/i);
    // and it stays this store's business
    await expect(redactCustomer(ctx.store.id, customerId, null)).rejects.toThrow(/not found/i);

    // nor can consent be written back over it — REDACTED beside a null email is the mechanism, and
    // the admin's consent control and an old unsubscribe link both go through here
    expect(await updateMarketingConsent(shop(), customerId, { state: "NOT_SUBSCRIBED", optInLevel: "UNKNOWN" }, null)).toEqual({ changed: false });
    expect((await db.customer.findUniqueOrThrow({ where: { id: customerId } })).emailMarketingState).toBe("REDACTED");
  });

  it("refuses to have the details typed back in, while the row stays usable for the store's own notes", async () => {
    const { id: customerId } = await makeSubject("retyped");
    await redactCustomer(shop(), customerId, null);

    // a staff member re-adding the address would leave a customer with an email, an order history
    // and a REDACTED badge — and no second redaction to fix it with
    await expect(updateCustomer(shop(), customerId, { email: redactionEmail("retyped-again") }, moderator.id)).rejects.toThrow(/redacted/i);
    await expect(updateCustomer(shop(), customerId, { firstName: "Ada" }, moderator.id)).rejects.toBeInstanceOf(UserError);
    await expect(updateCustomer(shop(), customerId, { note: "Called about the kettle" }, moderator.id)).rejects.toBeInstanceOf(UserError);
    await expect(
      addCustomerAddress(shop(), customerId, { firstName: "Ada", lastName: "Lovelace", address1: "12 Analytical Way", city: "London", countryCode: "GB", zip: "EC1A 1AA" }, true, moderator.id),
    ).rejects.toThrow(/redacted/i);

    const after = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(after.email).toBeNull();
    expect(after.firstName).toBeNull();
    expect(after.note).toBeNull();
    expect(await db.customerAddress.count({ where: { customerId } })).toBe(0);

    // the store's own bookkeeping about the row is not the person's data and still works
    expect(await updateCustomer(shop(), customerId, { tags: ["gdpr-request"], taxExempt: true }, moderator.id)).toEqual({ changed: true });
    const tagged = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(tagged.tags).toEqual(["gdpr-request"]);
    expect(tagged.taxExempt).toBe(true);
  });

  it("leaves no mailer able to reach the person again", async () => {
    const { id: customerId, email } = await makeSubject("mailed");
    const control = await db.customer.create({
      data: { storeId: shop(), email: redactionEmail("control"), firstName: "Grace", emailMarketingState: "SUBSCRIBED", emailMarketingOptInLevel: "SINGLE_OPT_IN" },
      select: { id: true, email: true },
    });
    // the checkout they walked away from, which the recovery mail would address
    const cart = await db.cart.create({ data: { storeId: shop(), customerId, email, phone: "+15550100777", currencyCode: "USD", status: "ACTIVE" }, select: { id: true } });
    // and the one they left while signed out: Cart.customerId is written only from a storefront
    // session, while scheduleAbandonedCheckoutEmails selects on the email column with no customer
    // join at all — so a cart matched by customer alone would leave this one addressable
    const guestCart = await db.cart.create({
      data: { storeId: shop(), customerId: null, email: email.toUpperCase(), phone: "+15550100778", note: "call me", currencyCode: "USD", status: "ACTIVE" },
      select: { id: true },
    });
    // a campaign they were mailed before the request: the delivery log keeps the address it used,
    // in a column no retention sweep ages out, and the campaign report prints it
    const { id: pastCampaignId } = await createCampaign(
      shop(),
      { title: "Before the redaction", subject: "Old news", preheader: null, bodyHtml: "<p>Old news.</p>", audience: "ALL_SUBSCRIBED", segmentId: null, block: "NONE", productId: null, collectionId: null },
      null,
    );
    const pastDelivery = await db.campaignDelivery.create({
      data: { storeId: shop(), campaignId: pastCampaignId, customerId, recipient: email, status: "SENT", sentAt: new Date() },
      select: { id: true },
    });

    const campaignStore = { id: shop(), currencyCode: redaction.store.currencyCode, ianaTimezone: redaction.store.ianaTimezone };
    const audience = { audience: "ALL_SUBSCRIBED" as const, segmentId: null };
    const inAudience = async () => (await db.customer.findMany({ where: await audienceWhere(campaignStore, audience), select: { id: true } })).map((c) => c.id);
    expect(await inAudience()).toEqual(expect.arrayContaining([customerId, control.id]));

    await redactCustomer(shop(), customerId, null);

    // ── the campaign audience: the consent filter is ANDed last, and REDACTED is not SUBSCRIBED ──
    const remaining = await inAudience();
    expect(remaining).toContain(control.id);
    expect(remaining).not.toContain(customerId);
    const { id: campaignId } = await createCampaign(
      shop(),
      { title: "After the redaction", subject: "Hello {{customer_first_name}}", preheader: null, bodyHtml: "<p>Something new is here.</p>", audience: "ALL_SUBSCRIBED", segmentId: null, block: "NONE", productId: null, collectionId: null },
      null,
    );
    await sendCampaignNow(campaignStore, campaignId, null);
    const job: JobRow = { id: "test-job", type: "CAMPAIGN_SEND", payload: { storeId: shop(), campaignId }, storeId: shop(), attempts: 1, maxAttempts: 8 };
    await runCampaignBatch(job);

    const deliveries = await db.campaignDelivery.findMany({ where: { campaignId }, select: { customerId: true, recipient: true } });
    expect(deliveries.map((d) => d.customerId)).toContain(control.id);
    expect(deliveries.map((d) => d.customerId)).not.toContain(customerId);
    expect(deliveries.some((d) => d.recipient === email)).toBe(false);
    await db.job.deleteMany({ where: { uniqueKey: campaignJobKey(campaignId) } });

    // ── the address the past campaign mailed is gone, and the row that says it happened is not ──
    const logged = await db.campaignDelivery.findUniqueOrThrow({ where: { id: pastDelivery.id } });
    expect(logged.recipient).toBe("");
    expect(logged.customerId).toBe(customerId);
    expect(logged.status).toBe("SENT");

    // ── the abandoned-checkout mail has nobody to go to, rather than going to them ──
    for (const id of [cart.id, guestCart.id]) {
      const dispatched = await sendNotification({ kind: "ABANDONED_CHECKOUT", cartId: id }, null);
      expect(dispatched?.status).toBe("SUPPRESSED");
      expect(dispatched?.reason).toBe(REASON_NO_RECIPIENT);
      const abandoned = await db.cart.findUniqueOrThrow({ where: { id }, select: { email: true, phone: true, note: true } });
      expect(abandoned.email).toBeNull();
      expect(abandoned.phone).toBeNull();
      expect(abandoned.note).toBeNull();
    }

    // ── and none of that went through the suppression list, which belongs to bounces ──
    expect(await db.emailSuppression.count({ where: { storeId: shop() } })).toBe(0);
  });

  it("still names the buyer on the orders list and the returns list, by the address that order was placed with", async () => {
    const product = await makeProduct({ title: "Listed Kettle" }, shop());
    const { id: customerId, email } = await makeSubject("listed");
    const order = await place(product, { customerId, store: shop(), email });
    // a return on that order, written straight to the table: what is under test is the name the
    // returns list prints, not how a return comes to exist (tests/integration/returns.test.ts owns that)
    const lineItem = await db.lineItem.findFirstOrThrow({ where: { orderId: order.orderId }, select: { id: true } });
    const returned = await db.return.create({
      data: {
        storeId: shop(),
        orderId: order.orderId,
        number: 1,
        name: `${order.name}-R1`,
        status: "OPEN",
        lineItems: { create: [{ storeId: shop(), lineItemId: lineItem.id, quantity: 1 }] },
      },
      select: { id: true },
    });

    await redactCustomer(shop(), customerId, null);

    // the customer's name and address are all null now, so both lists fell through to nothing and
    // printed "No customer" for an order that plainly has an address on it: the order keeps
    // `Order.email` as the record of the sale, and that is the name to show
    const listed = (await listOrders(shop(), {})).rows.find((r) => r.id === order.orderId);
    expect(listed, "the redacted customer's order is still on the list").toBeDefined();
    expect(listed!.customerName).toBe(email);
    expect(listed!.email).toBe(email);

    const listedReturn = (await listReturns(shop(), {})).rows.find((r) => r.id === returned.id);
    expect(listedReturn, "the return is still on the returns list").toBeDefined();
    expect(listedReturn!.customerName).toBe(email);
  });
});
