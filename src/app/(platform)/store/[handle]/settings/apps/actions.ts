"use server";

import { AuthError, requireStore } from "@/server/session";
import { getMemberPermissions } from "@/server/modules/staff";
import { issueToken, revokeToken, rotateToken, type TokenActor, type TokenRow } from "@/server/modules/api-tokens";
import { accessTokenCreateSchema, idParamSchema } from "@/lib/schemas/api-tokens";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/**
 * Settings › Apps and API. A token is a key to the store, so every action needs settings:write —
 * and the actor's own permissions come along, because nobody may mint a token stronger than
 * themselves (the rule Settings › Roles already applies to custom roles).
 */

export type IssuedToken = { token: string; row: TokenRow };

async function tokenActor(handle: string): Promise<{ storeId: string; actor: TokenActor }> {
  let ctx;
  try {
    ctx = await requireStore(handle, { settings: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to make this change.");
    throw e;
  }
  const permissions = await getMemberPermissions(handle);
  return { storeId: ctx.store.id, actor: { id: ctx.session.user.id, name: ctx.session.user.name, permissions } };
}

export async function createTokenAction(handle: string, input: unknown): Promise<ActionResult<IssuedToken>> {
  const parsed = parseInput(accessTokenCreateSchema, input);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { storeId, actor } = await tokenActor(handle);
    return issueToken(storeId, parsed.data, actor);
  });
}

export async function rotateTokenAction(handle: string, id: unknown): Promise<ActionResult<IssuedToken>> {
  const tokenId = idParamSchema.safeParse(id);
  if (!tokenId.success) return fail("Token not found");
  return guarded(async () => {
    const { storeId, actor } = await tokenActor(handle);
    return rotateToken(storeId, tokenId.data, actor);
  });
}

export async function revokeTokenAction(handle: string, id: unknown): Promise<ActionResult<{ name: string }>> {
  const tokenId = idParamSchema.safeParse(id);
  if (!tokenId.success) return fail("Token not found");
  return guarded(async () => {
    const { storeId, actor } = await tokenActor(handle);
    return revokeToken(storeId, tokenId.data, actor);
  });
}
