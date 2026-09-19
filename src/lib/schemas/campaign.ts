import * as z from "zod";
import { templateProblem } from "@/server/modules/notifications/placeholders";
import {
  CAMPAIGN_BODY_MAX,
  CAMPAIGN_PLACEHOLDERS,
  CAMPAIGN_PREHEADER_MAX,
  CAMPAIGN_SUBJECT_MAX,
  CAMPAIGN_TITLE_MAX,
  scheduleProblem,
} from "@/lib/marketing/campaign";

/**
 * What the campaign editor sends and what the campaigns service accepts. Here rather than beside
 * the service because the editor is a client component: a schema they share must not pull
 * "server-only" into the browser bundle, and the service parses every one of these itself.
 *
 * The exclusivity rules below are the merchant-facing half of what the database also holds: the
 * migration's CHECK constraints are one-directional (`"productId" IS NULL OR "block" = 'PRODUCT'`)
 * so that deleting a featured product can still SET NULL, and these refusals are what stop a
 * contradiction being written in the first place.
 */

const id = z.string().trim().min(1).max(64);
const optionalId = id.nullish().transform((v) => v ?? null);

/** A placeholder problem reads the same here as it does in Settings › Notifications. */
const withPlaceholders = (max: number) =>
  z
    .string()
    .max(max, `Use ${max.toLocaleString("en-US")} characters or fewer`)
    .superRefine((value, ctx) => {
      const problem = templateProblem(value, CAMPAIGN_PLACEHOLDERS);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    });

export const campaignDraftSchema = z
  .object({
    title: z.string().trim().min(1, "Give this campaign a name").max(CAMPAIGN_TITLE_MAX, `Use ${CAMPAIGN_TITLE_MAX} characters or fewer`),
    subject: withPlaceholders(CAMPAIGN_SUBJECT_MAX).pipe(z.string().trim().min(1, "Write a subject line")),
    preheader: withPlaceholders(CAMPAIGN_PREHEADER_MAX)
      .nullish()
      .transform((v) => (v && v.trim() ? v.trim() : null)),
    bodyHtml: withPlaceholders(CAMPAIGN_BODY_MAX),
    audience: z.enum(["ALL_SUBSCRIBED", "SEGMENT"], "Choose who this campaign goes to"),
    segmentId: optionalId,
    block: z.enum(["NONE", "PRODUCT", "COLLECTION"], "Choose what to feature"),
    productId: optionalId,
    collectionId: optionalId,
  })
  .superRefine((value, ctx) => {
    if (value.audience === "SEGMENT" && !value.segmentId) ctx.addIssue({ code: "custom", path: ["segmentId"], message: "Choose the segment this campaign goes to" });
    if (value.block === "PRODUCT" && !value.productId) ctx.addIssue({ code: "custom", path: ["productId"], message: "Choose the product to feature" });
    if (value.block === "COLLECTION" && !value.collectionId) ctx.addIssue({ code: "custom", path: ["collectionId"], message: "Choose the collection to feature" });
    if (value.productId && value.collectionId) ctx.addIssue({ code: "custom", path: ["block"], message: "A campaign features one product or one collection, not both" });
    if (value.block === "NONE" && (value.productId || value.collectionId)) {
      ctx.addIssue({ code: "custom", path: ["block"], message: "Remove the featured product or collection, or choose to feature it" });
    }
  });
export type CampaignDraft = z.infer<typeof campaignDraftSchema>;

/**
 * What a duplicate is called before the merchant renames it, short enough that the copy is a
 * campaign this schema still accepts.
 *
 * Here rather than in the service because the limit it clamps to is this file's own: a campaign
 * titled to the character (`CAMPAIGN_TITLE_MAX`) would otherwise produce a copy the editor refuses
 * to save back, and the merchant would meet that refusal on a draft they did not type. The tail is
 * what goes — "Copy of" is the part that says what this row is.
 *
 * The cut counts code units, because `.max()` above does — a clamp that counted code points could
 * hand the schema a 121-unit title and have the copy refused for being too long. But a cut that
 * lands *between* the two units of an astral character (an emoji) leaves a lone surrogate, which
 * `.max()` accepts and the driver then writes to Postgres as U+FFFD: a copy named "…AAA�". So the
 * half character goes with the tail, and such a title clamps to one unit under the limit.
 */
export function copyOfTitle(title: string): string {
  const cut = `Copy of ${title.trim()}`.slice(0, CAMPAIGN_TITLE_MAX);
  const last = cut.charCodeAt(cut.length - 1);
  const whole = last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
  return whole.trimEnd();
}

/**
 * When to send. The instant arrives as an ISO string from the browser (the editor turns the
 * merchant's local date and time into one), and the stored column is naive UTC like every other
 * DateTime here, so the comparison happens in JS against `new Date()` — never in SQL against a
 * bare now(), which would be read through the session's time zone.
 */
export const campaignScheduleSchema = z.object({
  scheduledAt: z
    .string()
    .trim()
    .min(1, "Choose a date and time to send this campaign")
    .transform((value) => new Date(value))
    .superRefine((at, ctx) => {
      const problem = scheduleProblem(at, new Date());
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
});

export const campaignIdSchema = id;
