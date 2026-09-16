import * as z from "zod";
import { EMITTED_TOPICS } from "@/server/modules/webhooks/topics";

/**
 * Shared by the server action and the form. The shape rules live here; the DNS lookup and the
 * private-address check stay server-side in src/server/modules/webhooks/url.ts, because they need
 * the network and a resolver a browser doesn't have.
 */

export const webhookUriSchema = z
  .string()
  .trim()
  .min(1, "Enter the URL Shopcraft should POST to")
  .max(2048, "That URL is too long")
  .refine((v) => /^https?:\/\//i.test(v), "Start with https://")
  .refine((v) => {
    try {
      const url = new URL(v);
      return !url.username && !url.password && !url.hash;
    } catch {
      return false;
    }
  }, "Enter a full URL like https://example.com/webhooks/shopcraft, with no credentials or # fragment");

export const webhookTopicSchema = z.enum(EMITTED_TOPICS as unknown as [string, ...string[]], { message: "Shopcraft doesn't send that topic yet" });

export const webhookSubscriptionSchema = z.object({
  topic: webhookTopicSchema,
  uri: webhookUriSchema,
  enabled: z.boolean().default(true),
});
export type WebhookSubscriptionInput = z.infer<typeof webhookSubscriptionSchema>;

/** Only the URL and the on/off switch can change; a topic change is a different endpoint. */
export const webhookUpdateSchema = z.object({
  uri: webhookUriSchema,
  enabled: z.boolean().default(true),
});
export type WebhookUpdateInput = z.infer<typeof webhookUpdateSchema>;

export const webhookIdSchema = z.string().trim().min(1).max(64);
