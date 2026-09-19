import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { enqueue } from "@/server/jobs";
import { deleteReviewsSchema, moderateReviewsSchema, replyReviewSchema, reviseReviewSchema, submitReviewSchema } from "@/lib/schemas/reviews";
import { EMPTY_RATING_COUNTS, RATINGS, averageRating, ratingSum, totalRatings, type Rating, type RatingCounts, type ReviewStatus } from "@/lib/commerce/reviews";

/**
 * Product reviews (docs/PLAN.md Appendix S): what a shopper writes, what staff do with it, and
 * what the storefront is allowed to show.
 *
 * The one rule the whole area rests on: **a review lands PENDING**. Nothing a stranger types
 * reaches the storefront before a staff member clicks Publish, which is the real spam control —
 * the rate limiter and the honeypot in the action only keep the moderation queue and this table
 * from filling up.
 *
 * The second rule: **verified means proven**. A review is attributed to a Customer row only when
 * the reviewer was signed in on the store's own host, and the "Verified purchase" badge is derived
 * from that customer's own order lines. A typed-in email proves nothing, so it decides nothing —
 * not the badge, and not whether a second review is refused (the unique index is on
 * (productId, customerId), not on the address).
 *
 * Every query is scoped by storeId, every write logs a PRODUCT `Event` against the product, and
 * moderation ends in invalidate() so the storefront's cached reads expire.
 */

type Tx = Prisma.TransactionClient;

/**
 * The store this id names, or null.
 *
 * The storefront review form posts its store id, so until something proves it, it is a string the
 * caller chose. Everything downstream is keyed or cached on it — a rate-limit window whose key
 * becomes a row in `ApiRateWindow`, and a `"use cache"` theme read — so an unproven id lets an
 * anonymous caller pick the bucket it is counted in (and fill both the table and the cache with
 * keys of its own invention). One indexed lookup, before any of that.
 */
export async function knownStoreId(storeId: string): Promise<string | null> {
  const store = await db.store.findUnique({ where: { id: storeId }, select: { id: true } });
  return store?.id ?? null;
}

/** The reviewer, as far as the server is willing to believe: a session, or nothing. */
export type ReviewActor = {
  /** the store's Customer row for the signed-in visitor, resolved from the session — never typed */
  customerId: string | null;
};

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** What the admin list and the storefront both need off a Review row. */
const REVIEW_SELECT = {
  id: true,
  rating: true,
  title: true,
  body: true,
  authorName: true,
  status: true,
  verifiedPurchase: true,
  replyBody: true,
  repliedAt: true,
  publishedAt: true,
  createdAt: true,
} satisfies Prisma.ReviewSelect;

// ───────────────────────── verified purchase ─────────────────────────

/**
 * The order whose line proves this customer bought this product, or null.
 *
 * Deliberately narrow: it takes a `customerId` the session resolved, never an email — anyone can
 * type ada@example.com, nobody can borrow her session. A cancelled order is out, and so is one
 * whose money never moved (PENDING is an unpaid manual/cash-on-delivery order, VOIDED an
 * authorization that was released): placing an order you never pay for must not earn a badge that
 * says you bought the thing. Anything from AUTHORIZED upward counts, including a refunded order —
 * the purchase happened, and returning it is a fair thing to write a review about.
 */
export async function verifiedPurchaseOrderId(tx: Tx | typeof db, storeId: string, productId: string, customerId: string | null): Promise<string | null> {
  if (!customerId) return null;
  const order = await tx.order.findFirst({
    where: {
      storeId,
      customerId,
      cancelledAt: null,
      financialStatus: { notIn: ["PENDING", "VOIDED"] },
      lineItems: { some: { productId } },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return order?.id ?? null;
}

// ───────────────────────── submit ─────────────────────────

export type SubmitReviewResult = { id: string; verifiedPurchase: boolean };

/**
 * Store one review from the storefront form. The caller (src/storefront/review-actions.ts) has
 * already dropped the automated submissions and spent the rate-limit slots; everything from here
 * is about the store's own rules.
 *
 * The STAFF_NEW_REVIEW email is enqueued inside the same transaction as the row, so a review that
 * exists always has its notification armed and one that rolled back never does. The action kicks
 * the queue after the response, which is what actually sends it.
 */
export async function submitReview(storeId: string, productId: string, raw: unknown, actor: ReviewActor = { customerId: null }): Promise<SubmitReviewResult> {
  const input = submitReviewSchema.parse(raw);
  try {
    return await db.$transaction(async (tx) => {
      // a product the shopper could not have been looking at cannot be the one they reviewed
      const product = await tx.product.findFirst({ where: { id: productId, storeId, status: "ACTIVE", publishedAt: { not: null } }, select: { id: true, title: true } });
      if (!product) throw new UserError("This product isn't available for reviews");

      const customerId = actor.customerId ? ((await tx.customer.findFirst({ where: { id: actor.customerId, storeId }, select: { id: true } }))?.id ?? null) : null;
      const orderId = await verifiedPurchaseOrderId(tx, storeId, productId, customerId);

      const review = await tx.review.create({
        data: {
          storeId,
          productId,
          customerId,
          orderId,
          rating: input.rating,
          title: input.title,
          body: input.body,
          authorName: input.authorName,
          email: input.email,
          status: "PENDING",
          verifiedPurchase: Boolean(orderId),
        },
        select: { id: true, verifiedPurchase: true },
      });

      await tx.event.create({
        data: {
          storeId,
          subjectType: "PRODUCT",
          subjectId: productId,
          action: "review_submitted",
          message: `${input.authorName} left a ${input.rating}-star review of "${product.title}", waiting to be approved`,
          // nobody on the staff did this: the online store did. attributeToApp/appTitle is where the
          // schema keeps that, listActivity reads both into ActivityRow.actor, and the log's
          // "Made by" column prints this title with an App tag beside it.
          attributeToApp: true,
          appTitle: "Online Store",
        },
      });

      await enqueue(tx, "SEND_EMAIL", { kind: "STAFF_NEW_REVIEW", reviewId: review.id }, { storeId, uniqueKey: `staff-new-review:${review.id}` });
      return review;
    });
  } catch (e) {
    // The partial unique index on (productId, customerId): this customer has reviewed this product.
    // It is partial on a non-null customerId, so whoever sees this sentence is signed in and the
    // Reviews page in their account really does have their review on it.
    if (isUniqueViolation(e)) throw new UserError("You've already reviewed this product. You can edit or remove your review in your account.");
    throw e;
  }
}

// ───────────────────────── moderation ─────────────────────────

const MODERATION_MESSAGES: Record<"PUBLISHED" | "HIDDEN", (name: string, title: string) => string> = {
  PUBLISHED: (name, title) => `Published ${name}'s review of "${title}"`,
  HIDDEN: (name, title) => `Hid ${name}'s review of "${title}"`,
};

/** Reviews of this store, with the product each is on — the rows every write below starts from. */
async function loadForModeration(tx: Tx, storeId: string, ids: string[]) {
  const rows = await tx.review.findMany({
    where: { id: { in: ids }, storeId },
    select: { id: true, productId: true, status: true, authorName: true, product: { select: { title: true } } },
  });
  if (rows.length === 0) throw new UserError("Those reviews are no longer here");
  return rows;
}

/**
 * Expire everything a review change is visible through: the pages of the products it is on.
 *
 * The named products and nothing else. Every caller already knows exactly which products changed —
 * the moderation paths from the rows they loaded, `redactReviewsOf` from its own RETURNING clause —
 * so the store-wide `tags.reviews` that used to be fired here as well expired the cached review
 * summary of every other product in the store for no reader: nothing is cached under it. It stays
 * reserved in src/server/cache.ts for a store-wide review list that does not exist yet, and
 * tests/unit/reviews-cache-tag.test.ts fails if a read is ever cached under it again.
 *
 * `storeId` is kept in the signature because it is the tenant every one of these ids was read under,
 * and a future store-wide read would need it back here rather than at nine call sites.
 *
 * Exported because redactCustomer (src/server/modules/customers/mutations.ts) rewrites reviews from
 * outside this module and owes the storefront the same expiry every write in here does.
 */
export function invalidateReviews(storeId: string, productIds: string[]) {
  invalidate(...[...new Set(productIds)].map(tags.productReviews));
}

/**
 * Publish or hide reviews. `publishedAt` says exactly what PUBLISHED says — the database has a
 * CHECK on that pair — so hiding a review clears the stamp and publishing it again re-dates it.
 */
export async function moderateReviews(storeId: string, raw: unknown, userId: string | null): Promise<{ count: number }> {
  const input = moderateReviewsSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const rows = await loadForModeration(tx, storeId, input.ids);
    const changing = rows.filter((r) => r.status !== input.status);
    if (changing.length === 0) return { count: 0, productIds: [] as string[] };
    const now = new Date();
    await tx.review.updateMany({
      where: { id: { in: changing.map((r) => r.id) }, storeId },
      data: { status: input.status, publishedAt: input.status === "PUBLISHED" ? now : null, moderatedByUserId: userId },
    });
    await tx.event.createMany({
      data: changing.map((r) => ({
        storeId,
        subjectType: "PRODUCT" as const,
        subjectId: r.productId,
        action: input.status === "PUBLISHED" ? "review_published" : "review_hidden",
        message: MODERATION_MESSAGES[input.status](r.authorName, r.product.title),
        userId: userId ?? null,
        attributeToUser: Boolean(userId),
      })),
    });
    return { count: changing.length, productIds: changing.map((r) => r.productId) };
  });
  invalidateReviews(storeId, result.productIds);
  return { count: result.count };
}

// ───────────────────────── the reviewer's own review ─────────────────────────

/**
 * One answer for "that isn't yours", "that's gone" and "that's another store's".
 *
 * Deliberately one sentence for all three: the account page has no business telling a signed-in
 * customer whether a review id they did not write exists.
 */
const NOT_YOURS = "That review is no longer here";

export type MyReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  /** the name this review is signed with, which the customer may read here but not change */
  authorName: string;
  status: ReviewStatus;
  createdAt: Date;
  updatedAt: Date;
  product: { id: string; title: string; handle: string };
};

/**
 * The reviews this signed-in customer wrote, newest first, for the account area's Reviews page.
 *
 * Filtered on `customerId` and never on the address: `Review.customerId` is set only for a reviewer
 * the session proved (schema: `onDelete: SetNull`), while `email` is typed into a form by whoever is
 * holding the keyboard. It is the ownership proof for all three functions here.
 */
export async function myReviews(storeId: string, customerId: string): Promise<MyReview[]> {
  if (!customerId) return [];
  const rows = await db.review.findMany({
    where: { storeId, customerId },
    orderBy: { createdAt: "desc" },
    select: { id: true, rating: true, title: true, body: true, authorName: true, status: true, createdAt: true, updatedAt: true, product: { select: { id: true, title: true, handle: true } } },
  });
  return rows.map((r) => ({ ...r, status: r.status as ReviewStatus }));
}

/**
 * This customer's own review, inside the caller's transaction, or a refusal.
 *
 * The `customerId` in the where clause is the entire authorization check, which is why the empty
 * string is refused before the query rather than passed into it: `where: { customerId: undefined }`
 * is a filter Prisma *drops*, and a dropped filter here would hand one customer every review in the
 * store. A row whose `customerId` is null (a review left while signed out) matches no value at all,
 * so guests' reviews are unreachable from here by construction.
 */
async function ownReview(tx: Tx, storeId: string, customerId: string, reviewId: string) {
  if (!customerId || !reviewId) throw new UserError(NOT_YOURS);
  const review = await tx.review.findFirst({
    where: { id: reviewId, storeId, customerId },
    select: { id: true, productId: true, authorName: true, product: { select: { title: true } } },
  });
  if (!review) throw new UserError(NOT_YOURS);
  return review;
}

/**
 * Rewrite the rating, headline and body of a review this customer wrote.
 *
 * The rewrite sends the row back to PENDING and clears `publishedAt` — the two move together because
 * `Review_published_pair` insists, and because the point is that published words cannot be swapped
 * for different ones without a staff member seeing them first. `moderatedByUserId` is cleared for the
 * same reason: this row has not been moderated since it changed, and leaving the last moderator's
 * name on it would say otherwise.
 *
 * What it leaves alone: `authorName` and `email` (the identity the queue trusts), `verifiedPurchase`
 * and `orderId` (the purchase happened, and rewording the review does not unhappen it), and the
 * store's reply if there is one — staff wrote those words and only staff take them back, and they see
 * the reply beside the new text in the queue before they publish it again.
 */
export async function reviseOwnReview(storeId: string, customerId: string, reviewId: string, raw: unknown): Promise<{ id: string }> {
  const input = reviseReviewSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const review = await ownReview(tx, storeId, customerId, reviewId);
    await tx.review.update({
      where: { id: review.id },
      data: { rating: input.rating, title: input.title, body: input.body, status: "PENDING", publishedAt: null, moderatedByUserId: null },
      select: { id: true },
    });
    await tx.event.create({
      data: {
        storeId,
        subjectType: "PRODUCT",
        subjectId: review.productId,
        action: "review_revised",
        message: `${review.authorName} rewrote their review of "${review.product.title}", waiting to be approved`,
        // the same attribution submitReview uses: no staff member did this, the online store did
        attributeToApp: true,
        appTitle: "Online Store",
      },
    });
    return { id: review.id, productId: review.productId };
  });
  invalidateReviews(storeId, [result.productId]);
  return { id: result.id };
}

/**
 * Take a review back for good. The row goes, which is also what gives the customer their
 * one-review-per-product slot back — the partial unique index is on (productId, customerId), so
 * withdrawing is the only way a customer can start again from a blank form.
 *
 * Not undoable, exactly like `deleteReviews`: the words are gone and the PRODUCT event is all that is
 * left of them.
 */
export async function withdrawOwnReview(storeId: string, customerId: string, reviewId: string): Promise<{ id: string }> {
  const result = await db.$transaction(async (tx) => {
    const review = await ownReview(tx, storeId, customerId, reviewId);
    await tx.review.delete({ where: { id: review.id } });
    await tx.event.create({
      data: {
        storeId,
        subjectType: "PRODUCT",
        subjectId: review.productId,
        action: "review_withdrawn",
        message: `${review.authorName} withdrew their review of "${review.product.title}"`,
        attributeToApp: true,
        appTitle: "Online Store",
      },
    });
    return { id: review.id, productId: review.productId };
  });
  invalidateReviews(storeId, [result.productId]);
  return { id: result.id };
}

// ───────────────────────── redaction ─────────────────────────

/** What a review's `authorName` becomes once the person behind it has been redacted. */
export const REDACTED_AUTHOR_NAME = "Deleted customer";

/**
 * Take one person out of every review they left, inside the caller's transaction, and say which
 * products' review lists have to expire. Called by redactCustomer
 * (src/server/modules/customers/mutations.ts), which owns the rest of the erasure.
 *
 * **Two matches, because one of them is unreachable by foreign key.** `Review.customerId` is only
 * ever set for a reviewer the session proved (and it is `ON DELETE SET NULL`, so it does not even
 * survive a hard delete); a review the same person left while signed out carries nothing but the
 * address they typed. So the address is matched as well — as `lower("email")` in SQL, never with
 * Prisma's `mode: "insensitive"`, which compiles to ILIKE: `_` and `%` are ordinary characters in an
 * address, not wildcards, and under ILIKE `ada_b@example.com` would blank a stranger's review.
 *
 * The rating, the title and the body stay. What was said about a product is the store's record of
 * that product; only who said it belonged to the person.
 */
export async function redactReviewsOf(tx: Tx, storeId: string, who: { customerId: string; email: string | null }): Promise<{ count: number; productIds: string[] }> {
  const email = who.email?.trim().toLowerCase() || null;
  const rows = await tx.$queryRaw<{ productId: string }[]>`
    UPDATE "Review"
       SET "email" = NULL, "authorName" = ${REDACTED_AUTHOR_NAME}, "updatedAt" = (now() at time zone 'UTC')
     WHERE "storeId" = ${storeId}
       AND ("customerId" = ${who.customerId} OR lower("email") = ${email}::text)
    RETURNING "productId"`;
  return { count: rows.length, productIds: [...new Set(rows.map((r) => r.productId))] };
}

/**
 * Delete reviews for good. The only way a customer who wants to rewrite their review gets their slot
 * back, and the only way the words themselves leave the store — taking a person's *email* out is
 * redactCustomer's job now, and it keeps what was written. Neither is undoable; the appendix says so.
 */
export async function deleteReviews(storeId: string, raw: unknown, userId: string | null): Promise<{ count: number }> {
  const input = deleteReviewsSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const rows = await loadForModeration(tx, storeId, input.ids);
    await tx.review.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, storeId } });
    await tx.event.createMany({
      data: rows.map((r) => ({
        storeId,
        subjectType: "PRODUCT" as const,
        subjectId: r.productId,
        action: "review_deleted",
        message: `Deleted ${r.authorName}'s review of "${r.product.title}"`,
        userId: userId ?? null,
        attributeToUser: Boolean(userId),
      })),
    });
    return { count: rows.length, productIds: rows.map((r) => r.productId) };
  });
  invalidateReviews(storeId, result.productIds);
  return { count: result.count };
}

/**
 * The store's answer under a review, or `body: null` to take it back. Both columns move together
 * because the database insists they do (`Review_reply_pair`), and a reply is only ever the store's
 * own words — staff never edit what the customer wrote.
 */
export async function replyToReview(storeId: string, reviewId: string, raw: unknown, userId: string | null): Promise<{ id: string; replied: boolean }> {
  const input = replyReviewSchema.parse(raw);
  const result = await db.$transaction(async (tx) => {
    const [review] = await loadForModeration(tx, storeId, [reviewId]);
    await tx.review.update({
      where: { id: review.id },
      data: input.body ? { replyBody: input.body, repliedAt: new Date(), repliedByUserId: userId } : { replyBody: null, repliedAt: null, repliedByUserId: null },
      select: { id: true },
    });
    await tx.event.create({
      data: {
        storeId,
        subjectType: "PRODUCT",
        subjectId: review.productId,
        action: "review_replied",
        message: input.body ? `Replied to ${review.authorName}'s review of "${review.product.title}"` : `Removed the reply to ${review.authorName}'s review of "${review.product.title}"`,
        userId: userId ?? null,
        attributeToUser: Boolean(userId),
      },
    });
    return { id: review.id, replied: Boolean(input.body), productId: review.productId };
  });
  invalidateReviews(storeId, [result.productId]);
  return { id: result.id, replied: result.replied };
}

// ───────────────────────── storefront reads (uncached) ─────────────────────────

export type PublishedReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  verifiedPurchase: boolean;
  publishedAt: Date | null;
  createdAt: Date;
  reply: { body: string; at: Date } | null;
};

/**
 * The published reviews of one product, newest first. Uncached on purpose: the cached wrappers in
 * src/server/storefront/reviews.ts add "use cache" and the tags, and an integration test can call
 * this one (cacheLife() throws outside a Next render).
 */
export async function publishedReviewsFor(storeId: string, productId: string, limit = 5): Promise<PublishedReview[]> {
  const rows = await db.review.findMany({
    where: { storeId, productId, status: "PUBLISHED" },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(limit, 1), 50),
    select: { ...REVIEW_SELECT, replyBody: true, repliedAt: true },
  });
  return rows.map((r) => ({
    id: r.id,
    rating: r.rating,
    title: r.title,
    body: r.body,
    authorName: r.authorName,
    verifiedPurchase: r.verifiedPurchase,
    publishedAt: r.publishedAt,
    createdAt: r.createdAt,
    reply: r.replyBody && r.repliedAt ? { body: r.replyBody, at: r.repliedAt } : null,
  }));
}

export type ReviewSummary = { count: number; average: number | null; counts: RatingCounts };

/**
 * The rating of one product, from its published reviews only. Two cheap aggregates rather than
 * columns on Product: an average that is derived can never drift out of step with the rows it
 * came from, and nothing here has to be reconciled by a job.
 */
export async function reviewSummaryFor(storeId: string, productId: string): Promise<ReviewSummary> {
  const grouped = await db.review.groupBy({ by: ["rating"], where: { storeId, productId, status: "PUBLISHED" }, _count: { _all: true } });
  const counts: Record<Rating, number> = { ...EMPTY_RATING_COUNTS };
  for (const row of grouped) if (RATINGS.includes(row.rating as Rating)) counts[row.rating as Rating] = row._count._all;
  const count = totalRatings(counts);
  return { count, average: averageRating(ratingSum(counts), count), counts };
}

// ───────────────────────── admin list ─────────────────────────

export type ReviewListQuery = { status?: string; q?: string; productId?: string; page?: number; pageSize?: number };

export type AdminReviewRow = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  /// null once the reviewer has been redacted
  email: string | null;
  status: ReviewStatus;
  verifiedPurchase: boolean;
  reply: string | null;
  repliedAt: Date | null;
  createdAt: Date;
  product: { id: string; title: string };
  order: { id: string; name: string } | null;
};

const REVIEW_PAGE_SIZE = 25;

/**
 * Products › Reviews: one page of the list, with the per-status counts the tabs show. The counts
 * are taken under the same search and product filter as the rows, because a count above a filtered
 * table has to be the count of that table.
 */
export async function listReviewsForAdmin(storeId: string, query: ReviewListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? REVIEW_PAGE_SIZE, 100);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const status = query.status && query.status !== "all" ? (query.status.toUpperCase() as ReviewStatus) : undefined;
  const filters: Prisma.ReviewWhereInput = {
    storeId,
    ...(query.productId ? { productId: query.productId } : {}),
    ...(q
      ? {
          OR: [
            { authorName: { contains: q, mode: "insensitive" as const } },
            { title: { contains: q, mode: "insensitive" as const } },
            { body: { contains: q, mode: "insensitive" as const } },
            { email: { contains: q, mode: "insensitive" as const } },
            { product: { title: { contains: q, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };
  const where: Prisma.ReviewWhereInput = { ...filters, ...(status ? { status } : {}) };
  const [total, rows, counts] = await Promise.all([
    db.review.count({ where }),
    db.review.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { ...REVIEW_SELECT, email: true, product: { select: { id: true, title: true } }, order: { select: { id: true, name: true } } },
    }),
    db.review.groupBy({ by: ["status"], where: filters, _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
  return {
    total,
    page,
    pageSize,
    counts: { all: counts.reduce((s, c) => s + c._count._all, 0), ...byStatus } as Record<string, number>,
    rows: rows.map(
      (r): AdminReviewRow => ({
        id: r.id,
        rating: r.rating,
        title: r.title,
        body: r.body,
        authorName: r.authorName,
        email: r.email,
        status: r.status,
        verifiedPurchase: r.verifiedPurchase,
        reply: r.replyBody,
        repliedAt: r.repliedAt,
        createdAt: r.createdAt,
        product: r.product,
        order: r.order,
      }),
    ),
  };
}
