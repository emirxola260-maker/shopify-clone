import * as z from "zod";

/**
 * The shapes the transfers service accepts. They live here rather than next to the service because
 * the new-transfer form and the receive panel are client components: a schema they share must not
 * drag "server-only" into the browser bundle. The service still parses every one of them itself.
 *
 * Lines are chosen by *variant*, not by inventory item, although the stored line keys on
 * `inventoryItemId`. The reason is the picker: `ProductPicker` hands back `DraftPickerProduct`
 * variants, whose `id` is a ProductVariant id and which carry no inventory item id, and that shape
 * is shared with the draft-order and order-edit screens. Resolving variant → inventory item on the
 * server is also where it belongs: that lookup is scoped by storeId and is the first place a
 * variant of another store, or an untracked one, is refused.
 */

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** "YYYY-MM-DD" (or empty/null for no date) → a Date at midnight UTC, as `@db.Date` stores it. */
const optionalDate = z
  .union([z.literal(""), z.iso.date("Enter a valid date")])
  .nullish()
  .transform((v) => (v ? new Date(`${v}T00:00:00.000Z`) : null));

/** A quantity a merchant could plausibly move; the CHECK constraint keeps the column honest too. */
const unitCount = z.number().int().min(1, "Enter how many units to send").max(1_000_000);

const transferLines = z
  .array(z.object({ variantId: z.string().trim().min(1).max(64), quantity: unitCount }))
  .min(1, "Add at least one product to transfer")
  .max(100, "A transfer can hold up to 100 products");

const transferBody = {
  originLocationId: z.string().trim().min(1, "Choose where the stock leaves from").max(64),
  destinationLocationId: z.string().trim().min(1, "Choose where the stock is going").max(64),
  referenceName: optionalText(100),
  note: optionalText(1000),
  expectedArrivalOn: optionalDate,
  lines: transferLines,
};

/** Origin and destination must differ — the same rule the CHECK constraint holds in the database. */
const locationsDiffer = <T extends { originLocationId: string; destinationLocationId: string }>(schema: z.ZodType<T>) =>
  schema.refine((v) => v.originLocationId !== v.destinationLocationId, {
    error: "Stock has to move between two different locations",
    path: ["destinationLocationId"],
  });

export const createTransferInputSchema = locationsDiffer(z.object(transferBody));
export type CreateTransferInput = z.output<typeof createTransferInputSchema>;

/** Editing replaces the whole draft, which is why it takes the same shape. DRAFT only. */
export const updateTransferInputSchema = locationsDiffer(z.object(transferBody));
export type UpdateTransferInput = z.output<typeof updateTransferInputSchema>;

export const receiveTransferInputSchema = z.object({
  lines: z
    .array(
      z.object({
        transferLineItemId: z.string().trim().min(1).max(64),
        receivedQuantity: z.number().int().min(0).max(1_000_000),
        rejectedQuantity: z.number().int().min(0).max(1_000_000),
      }),
    )
    .min(1, "Enter how many units arrived"),
});
export type ReceiveTransferInput = z.output<typeof receiveTransferInputSchema>;

/** Completing a short transfer writes the missing units off, so the note is the merchant's record. */
export const completeTransferInputSchema = z.object({ note: optionalText(500) });
export type CompleteTransferInput = z.output<typeof completeTransferInputSchema>;

export const cancelTransferInputSchema = z.object({ note: optionalText(500) });
export type CancelTransferInput = z.output<typeof cancelTransferInputSchema>;
