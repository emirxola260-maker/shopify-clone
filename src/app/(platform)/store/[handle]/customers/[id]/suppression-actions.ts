"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { removeCustomerEmailSuppression } from "@/server/modules/notifications/suppression";
import { fail, type ActionResult } from "@/lib/action";
import { customerAction } from "../_lib/customer-action";

/*
 * Lifting an email suppression, from the customer page's Marketing card.
 *
 * Its own file rather than a line in actions.ts because it is the one customer mutation that does
 * not go through the customers service: the list it edits is the notifications module's
 * (src/server/modules/notifications/suppression.ts), written by a provider webhook rather than by a
 * person.
 *
 * The address is never a parameter. The action takes the customer and the service resolves the
 * address from that row, so this endpoint cannot be used to clear a suppression for somebody the
 * store does not know — and, like every other action here, it re-checks customers:write on the
 * server rather than trusting the button's absence.
 */

const idSchema = z.string().trim().min(1).max(64);

export async function removeSuppressionAction(handle: string, customerId: string): Promise<ActionResult<{ removed: boolean }>> {
  const id = idSchema.safeParse(customerId);
  if (!id.success) return fail("Customer not found");
  return customerAction(async () => {
    const { store, session } = await requireStore(handle, { customers: ["write"] });
    const { removed } = await removeCustomerEmailSuppression(store.id, id.data, { id: session.user.id, name: session.user.name });
    return { removed };
  });
}
