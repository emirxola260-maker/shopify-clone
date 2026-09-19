import * as z from "zod";
import { BODY_MAX, HONEYPOT_FIELD, NAME_MAX, REPLY_MAX, TITLE_MAX } from "@/lib/commerce/reviews";

/**
 * The shapes the reviews service accepts. They live here rather than next to the service because
 * the storefront review form and the admin row actions are client components: a schema they share
 * must not drag "server-only" into the browser bundle. The service parses every one of them itself.
 */

/** An optional single-line field: blank, all-spaces and missing all mean "not given". */
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .nullish()
    .transform((v) => (v ? v : null));

export const submitReviewSchema = z.object({
  rating: z.number({ error: "Choose a rating" }).int("Choose a rating").min(1, "Choose a rating").max(5, "Choose a rating"),
  title: optionalText(TITLE_MAX, `Use ${TITLE_MAX} characters or fewer`),
  body: z
    .string({ error: "Write a few words about the product" })
    .trim()
    .min(1, "Write a few words about the product")
    .max(BODY_MAX, `Use ${BODY_MAX.toLocaleString("en-US")} characters or fewer`),
  authorName: z.string({ error: "Enter the name to show with your review" }).trim().min(1, "Enter the name to show with your review").max(NAME_MAX, `Use ${NAME_MAX} characters or fewer`),
  /**
   * Stored, never shown on the storefront. Lower-cased so the admin and any later lookup see one
   * address rather than three spellings of it — it is not proof of anything either way, which is
   * why it is not what a second review is refused on (that is the signed-in customer).
   */
  email: z.string({ error: "Enter your email address" }).trim().toLowerCase().max(200, "Use a shorter email address").pipe(z.email("Enter a valid email address")),
  /**
   * The two bot checks travel with the form and are *not* the service's business: the action reads
   * them with looksAutomated() and drops the submission silently before anything is stored. They
   * are parsed loosely here so a filled honeypot never becomes a visible validation error — that
   * would tell a script exactly which field gave it away.
   */
  [HONEYPOT_FIELD]: z.string().max(200).nullish(),
  /** milliseconds the form was on screen; absent for a browser that never ran our script */
  elapsedMs: z.number().int().min(0).max(86_400_000).nullish(),
});

/**
 * What a customer may change about the review they left: the three fields that are their opinion,
 * and nothing else.
 *
 * Deliberately `submitReviewSchema` picked apart rather than a second declaration, so the rewrite is
 * held to the same limits the first draft was. `authorName` and `email` are left out because they are
 * the identity the moderation queue trusts — the name shown beside the words and the address staff
 * would answer at — and a published review whose author could be renamed is a different review. The
 * honeypot and the dwell timer are left out too: both belong to the anonymous product-page form, and
 * this edit happens behind a session.
 */
export const reviseReviewSchema = submitReviewSchema.pick({ rating: true, title: true, body: true });

const idList = z.array(z.string().trim().min(1).max(64)).min(1, "Choose a review").max(100, "That is more reviews than one go can take");

export const moderateReviewsSchema = z.object({
  ids: idList,
  /** PENDING is where a review starts; staff move it to one of the other two and back. */
  status: z.enum(["PUBLISHED", "HIDDEN"]),
});

export const deleteReviewsSchema = z.object({ ids: idList });

export const replyReviewSchema = z.object({
  /** null (or blank) removes the reply; the database keeps replyBody and repliedAt in step. */
  body: optionalText(REPLY_MAX, `Use ${REPLY_MAX.toLocaleString("en-US")} characters or fewer`),
});
