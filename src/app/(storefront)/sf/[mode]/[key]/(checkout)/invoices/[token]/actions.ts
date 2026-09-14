"use server";

import * as z from "zod";
import { fail, guarded, type ActionResult } from "@/lib/action";
import { completeDraftInvoice } from "@/server/modules/draft-orders";

const idSchema = z.string().min(1).max(64);

/**
 * A buyer completes an emailed invoice. The invoice token is the buyer's only credential: the
 * draft must match both the token and the store, and the order is always placed with payment
 * pending (the store's first active manual payment method).
 */
export async function completeInvoiceAction(storeId: string, token: string): Promise<ActionResult<{ statusPageToken: string }>> {
  const store = idSchema.safeParse(storeId);
  const invoice = idSchema.safeParse(token);
  if (!store.success || !invoice.success) return fail("This invoice doesn't exist");
  return guarded(async () => {
    const placed = await completeDraftInvoice(store.data, invoice.data);
    return { statusPageToken: placed.statusPageToken };
  });
}
