"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { fail, parseInput, type ActionResult } from "@/lib/action";
import { orderAction } from "../_lib/order-action";
import { sendRecoveryEmail } from "./queries";

const cartIdSchema = z.object({ cartId: z.string().min(1).max(64) });

/** "Send recovery email" on an abandoned checkout. Returns when it was marked as sent (ISO). */
export async function sendRecoveryEmailAction(handle: string, cartId: string): Promise<ActionResult<{ sentAt: string }>> {
  const parsed = parseInput(cartIdSchema, { cartId });
  if (!parsed.ok) return fail("Checkout not found");
  return orderAction(async () => {
    const { store } = await requireStore(handle, { orders: ["write"] });
    const { sentAt } = await sendRecoveryEmail(store.id, parsed.data.cartId);
    return { sentAt: sentAt.toISOString() };
  });
}
