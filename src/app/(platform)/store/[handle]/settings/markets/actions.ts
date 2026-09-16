"use server";

import { AuthError, requireStore } from "@/server/session";
import { createMarket, deleteMarket, setMarketStatus, updateMarket } from "@/server/modules/markets";
import { marketIdSchema, marketInputSchema, marketStatusSchema } from "@/lib/schemas/market";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/**
 * Settings › Markets. A market decides what every buyer in its countries pays, so every one of
 * these needs settings:write — the same gate the rest of Settings is behind.
 */

async function marketWriter(handle: string) {
  try {
    return await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to make this change.");
    throw e;
  }
}

export async function createMarketAction(handle: string, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const parsed = parseInput(marketInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await marketWriter(handle);
    const market = await createMarket(store.id, raw, { id: session.user.id, name: session.user.name });
    return { id: market.id, name: market.name };
  });
}

export async function updateMarketAction(handle: string, id: unknown, raw: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const marketId = marketIdSchema.safeParse(id);
  if (!marketId.success) return fail("That market no longer exists. Refresh the page and try again.");
  const parsed = parseInput(marketInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await marketWriter(handle);
    const market = await updateMarket(store.id, marketId.data, raw, { id: session.user.id, name: session.user.name });
    return { id: market.id, name: market.name };
  });
}

export async function setMarketStatusAction(handle: string, id: unknown, status: unknown): Promise<ActionResult<{ status: "ACTIVE" | "DRAFT" }>> {
  const marketId = marketIdSchema.safeParse(id);
  const next = marketStatusSchema.safeParse(status);
  if (!marketId.success || !next.success) return fail("That market no longer exists. Refresh the page and try again.");
  return guarded(async () => {
    const { store, session } = await marketWriter(handle);
    const market = await setMarketStatus(store.id, marketId.data, next.data, { id: session.user.id, name: session.user.name });
    return { status: market.status };
  });
}

export async function deleteMarketAction(handle: string, id: unknown): Promise<ActionResult<{ name: string }>> {
  const marketId = marketIdSchema.safeParse(id);
  if (!marketId.success) return fail("That market no longer exists. Refresh the page and try again.");
  return guarded(async () => {
    const { store, session } = await marketWriter(handle);
    const removed = await deleteMarket(store.id, marketId.data, { id: session.user.id, name: session.user.name });
    return { name: removed.name };
  });
}
