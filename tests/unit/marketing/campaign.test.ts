import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_PLACEHOLDERS,
  SCHEDULE_MAX_DAYS,
  campaignProgress,
  canCancelCampaign,
  canDeleteCampaign,
  canEditCampaign,
  canResumeCampaign,
  canScheduleCampaign,
  canSendCampaign,
  escapeHtml,
  interpolateHtml,
  isTerminalCampaign,
  recipientsLabel,
  scheduleProblem,
} from "@/lib/marketing/campaign";
import { campaignDraftSchema, campaignScheduleSchema } from "@/lib/schemas/campaign";
import { interpolate } from "@/server/modules/notifications/placeholders";

/**
 * The campaign rules that hold without a database: which transitions each status allows, what the
 * editor's schema refuses, and the one asymmetry between how a value reaches a subject line and how
 * it reaches the HTML body.
 */

const draft = (over: Record<string, unknown> = {}) => ({
  title: "Spring sale",
  subject: "Hello {{customer_first_name}}",
  preheader: "",
  bodyHtml: "<p>Hello</p>",
  audience: "ALL_SUBSCRIBED",
  segmentId: null,
  block: "NONE",
  productId: null,
  collectionId: null,
  ...over,
});

describe("the campaign status machine", () => {
  it("lets a draft be edited, scheduled and sent, and a scheduled campaign all three again", () => {
    for (const status of ["DRAFT", "SCHEDULED"] as const) {
      expect(canEditCampaign(status)).toBe(true);
      expect(canScheduleCampaign(status)).toBe(true);
      expect(canSendCampaign(status)).toBe(true);
    }
  });

  it("freezes a campaign the moment it starts sending", () => {
    expect(canEditCampaign("SENDING")).toBe(false);
    expect(canScheduleCampaign("SENDING")).toBe(false);
    expect(canSendCampaign("SENDING")).toBe(false);
    // but it can still be stopped
    expect(canCancelCampaign("SENDING")).toBe(true);
  });

  it("treats SENT and CANCELLED as the end", () => {
    expect(isTerminalCampaign("SENT")).toBe(true);
    expect(isTerminalCampaign("CANCELLED")).toBe(true);
    expect(isTerminalCampaign("SENDING")).toBe(false);
    for (const status of ["SENT", "CANCELLED"] as const) {
      expect(canSendCampaign(status)).toBe(false);
      expect(canCancelCampaign(status)).toBe(false);
    }
  });

  it("allows deleting only what nobody received or what was stopped", () => {
    expect(canDeleteCampaign("DRAFT")).toBe(true);
    expect(canDeleteCampaign("CANCELLED")).toBe(true);
    // a sent campaign keeps its delivery log: it is the only record of who was mailed
    expect(canDeleteCampaign("SENT")).toBe(false);
    expect(canDeleteCampaign("SENDING")).toBe(false);
    expect(canDeleteCampaign("SCHEDULED")).toBe(false);
  });

  it("stops short of deleting a stopped campaign that could still be resumed", () => {
    // CampaignDelivery cascades on Campaign, so this delete would take the only record of who was
    // mailed with it — and the resume that would finish the send
    expect(canDeleteCampaign("CANCELLED", true)).toBe(false);
    // …and lets it go once nothing can be done with it any more: not editable, not resumable, and
    // otherwise a row the merchant is stuck with for good
    expect(canDeleteCampaign("CANCELLED", false)).toBe(true);
    // a draft has never mailed anybody and has nothing to resume; the flag cannot change its answer
    expect(canDeleteCampaign("DRAFT", true)).toBe(true);
    expect(canDeleteCampaign("SENT", false)).toBe(false);
  });

  it("resumes only a stopped campaign that has a send to carry on from", () => {
    expect(canResumeCampaign("CANCELLED", 3)).toBe(true);
    // a schedule cancelled before it ever fired has an empty delivery log: resuming it would mail
    // the whole audience, which is a first send wearing the word "resume"
    expect(canResumeCampaign("CANCELLED", 0)).toBe(false);
    expect(canResumeCampaign("CANCELLED")).toBe(false);
    for (const status of ["DRAFT", "SCHEDULED", "SENDING", "SENT"] as const) expect(canResumeCampaign(status, 5)).toBe(false);
  });
});

describe("campaignDraftSchema", () => {
  it("accepts a plain draft", () => {
    expect(campaignDraftSchema.safeParse(draft()).success).toBe(true);
  });

  it("refuses an empty subject and an empty name", () => {
    expect(campaignDraftSchema.safeParse(draft({ subject: "   " })).error?.issues[0].message).toBe("Write a subject line");
    expect(campaignDraftSchema.safeParse(draft({ title: "" })).error?.issues[0].message).toBe("Give this campaign a name");
  });

  it("refuses a segment audience with no segment", () => {
    const result = campaignDraftSchema.safeParse(draft({ audience: "SEGMENT" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["segmentId"]);
  });

  it("refuses a block with no resource, and a campaign naming both", () => {
    expect(campaignDraftSchema.safeParse(draft({ block: "PRODUCT" })).error?.issues[0].path).toEqual(["productId"]);
    expect(campaignDraftSchema.safeParse(draft({ block: "COLLECTION" })).error?.issues[0].path).toEqual(["collectionId"]);
    const both = campaignDraftSchema.safeParse(draft({ block: "PRODUCT", productId: "p1", collectionId: "c1" }));
    expect(both.success).toBe(false);
    expect(both.error?.issues.some((i) => i.message.includes("one product or one collection"))).toBe(true);
  });

  it("refuses an id left behind when the block was set back to nothing", () => {
    // the database's CHECK is one-directional so a deleted product can still SET NULL; this is the
    // half that stops the contradiction being written in the first place
    const result = campaignDraftSchema.safeParse(draft({ block: "NONE", productId: "p1" }));
    expect(result.success).toBe(false);
  });

  it("refuses a placeholder that isn't one of the campaign's", () => {
    const result = campaignDraftSchema.safeParse(draft({ subject: "Your {{order_name}} is ready" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toContain("{{order_name}}");
    // and the offer names exactly the three a campaign has
    for (const name of CAMPAIGN_PLACEHOLDERS) expect(result.error?.issues[0].message).toContain(`{{${name}}}`);
  });

  it("refuses a half-written placeholder in the body", () => {
    const result = campaignDraftSchema.safeParse(draft({ bodyHtml: "<p>Hi {{customer_first_name}</p>" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["bodyHtml"]);
  });

  it("turns an empty preview line into nothing at all", () => {
    expect(campaignDraftSchema.parse(draft({ preheader: "   " })).preheader).toBeNull();
    expect(campaignDraftSchema.parse(draft({ preheader: " Spring " })).preheader).toBe("Spring");
  });
});

describe("scheduling", () => {
  const now = new Date("2026-05-01T10:00:00.000Z");

  it("refuses a moment in the past and one beyond the horizon", () => {
    expect(scheduleProblem(new Date("2026-04-30T10:00:00.000Z"), now)).toBe("Choose a time in the future");
    expect(scheduleProblem(new Date(now.getTime() + (SCHEDULE_MAX_DAYS + 1) * 86_400_000), now)).toContain(`${SCHEDULE_MAX_DAYS} days`);
    expect(scheduleProblem(null, now)).toBe("Choose a date and time to send this campaign");
  });

  it("accepts a moment inside the window", () => {
    expect(scheduleProblem(new Date(now.getTime() + 3_600_000), now)).toBeNull();
    expect(scheduleProblem(new Date(now.getTime() + (SCHEDULE_MAX_DAYS - 1) * 86_400_000), now)).toBeNull();
  });

  it("refuses a past instant through the schema too", () => {
    const result = campaignScheduleSchema.safeParse({ scheduledAt: "2020-01-01T00:00:00.000Z" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("Choose a time in the future");
  });

  it("accepts a future instant and hands back a Date", () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect(campaignScheduleSchema.parse({ scheduledAt: at }).scheduledAt.toISOString()).toBe(at);
  });
});

describe("interpolation", () => {
  const vars = { shop_name: "Bex & Co <Ltd>", customer_first_name: "Ada", customer_email: "ada@example.com" };

  it("escapes a value that carries markup on its way into the HTML body", () => {
    const html = interpolateHtml("<p>Welcome to {{shop_name}}</p>", vars);
    expect(html).toBe("<p>Welcome to Bex &amp; Co &lt;Ltd&gt;</p>");
    expect(html).not.toContain("<Ltd>");
  });

  it("leaves the same value alone in a subject line, which is text and escaped once downstream", () => {
    expect(interpolate("Welcome to {{shop_name}}", vars)).toBe("Welcome to Bex & Co <Ltd>");
  });

  it("does not double-escape an entity the merchant typed in the body", () => {
    expect(interpolateHtml("<p>Tea &amp; cake for {{customer_first_name}}</p>", vars)).toBe("<p>Tea &amp; cake for Ada</p>");
  });

  it("leaves an unknown placeholder as it was rather than emptying it", () => {
    expect(interpolateHtml("<p>{{order_name}}</p>", vars)).toBe("<p>{{order_name}}</p>");
  });

  it("escapes every character that could end an attribute or a tag", () => {
    expect(escapeHtml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &#39;");
  });
});

describe("progress", () => {
  it("has no total until the audience has finished being materialized", () => {
    expect(campaignProgress({ sentCount: 3, failedCount: 0, skippedCount: 1, audienceSize: null })).toEqual({ done: 4, total: null, percent: null });
    expect(recipientsLabel({ sentCount: 3, failedCount: 0, skippedCount: 1, audienceSize: null })).toBe("3 sent");
  });

  it("counts skipped and failed as done, because they are what happened to a recipient", () => {
    expect(campaignProgress({ sentCount: 2, failedCount: 1, skippedCount: 1, audienceSize: 4 })).toEqual({ done: 4, total: 4, percent: 100 });
    expect(recipientsLabel({ sentCount: 2, failedCount: 1, skippedCount: 1, audienceSize: 4 })).toBe("2 of 4");
  });
});
