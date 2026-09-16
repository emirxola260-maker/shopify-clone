import * as z from "zod";
import { RETURN_DECLINE_REASONS, RETURN_DISPOSITIONS, RETURN_REASONS } from "@/lib/commerce/returns";

/**
 * The shapes the returns service accepts. They live here rather than next to the service because
 * the "Return items" and "Receive items" forms are client components: a schema they share must not
 * drag "server-only" into the browser bundle. The service still parses every one of them itself.
 */

const note = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const createReturnInputSchema = z.object({
  lines: z
    .array(
      z.object({
        lineItemId: z.string().min(1),
        quantity: z.number().int().min(1),
        reason: z.enum(RETURN_REASONS).default("UNKNOWN"),
        reasonNote: note(500),
      }),
    )
    .min(1, "Choose at least one item to return"),
  note: note(1000),
  /** true: the customer has asked, staff have not agreed yet (REQUESTED rather than OPEN) */
  requested: z.boolean().default(false),
});
export type CreateReturnInput = z.infer<typeof createReturnInputSchema>;

export const receiveReturnInputSchema = z.object({
  /** where the items arrived; only needed when something is restocked or written off as damaged */
  locationId: z.string().min(1).nullish(),
  lines: z
    .array(
      z.object({
        returnLineItemId: z.string().min(1),
        quantity: z.number().int().min(0),
        disposition: z.enum(RETURN_DISPOSITIONS).default("RESTOCK"),
      }),
    )
    .min(1, "Enter how many items arrived"),
});
export type ReceiveReturnInput = z.infer<typeof receiveReturnInputSchema>;

export const declineReturnInputSchema = z.object({
  reason: z.enum(RETURN_DECLINE_REASONS).default("OTHER"),
  note: note(500),
});
export type DeclineReturnInput = z.infer<typeof declineReturnInputSchema>;
