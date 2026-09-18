import "server-only";
import type { AccessTokenKind } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { can, type ResourceAction } from "@/server/modules/staff/roles";
import { apiName, authenticateToken, LAST_USED_THROTTLE_MS, matrixFromScopes, TOKEN_SHAPE, touchLastUsed, type ScopeResource } from "@/server/modules/api-tokens";
import { ApiError } from "./http";
import { ADMIN_LIMIT_PER_MINUTE, anonKey, consume, FAILED_AUTH_PER_MINUTE, rateLimitHeaders, STOREFRONT_LIMIT_PER_MINUTE, tokenKey, type RateResult } from "./rate-limit";

/**
 * Bearer authentication for both APIs.
 *
 * Two rules hold the whole design together. First: the store comes from the token row and nothing
 * else — no cookie, no session and, above all, never the Host header, which is why /api being
 * outside src/proxy.ts's matcher is harmless and the same call works on every address.
 * Second: nothing here calls a "use cache" helper. The password-page check reads the store row
 * directly, so auth works in a route handler and under Vitest alike.
 */

export type ApiActor = {
  id: string;
  name: string;
  storeId: string;
  kind: AccessTokenKind;
  /**
   * Who created the token (`AccessToken.createdByUserId`), which is what the token screens show.
   *
   * It is **not** who a write through this API is attributed to: that is the app itself, named by
   * the token (src/server/api/actor.ts). Crediting the creator signed a name to writes they knew
   * nothing about, and a token can outlive them.
   */
  userId: string | null;
  scopes: string[];
};

export type ApiStore = { id: string; name: string; currencyCode: string; ianaTimezone: string };

export type ApiAuth = { store: ApiStore; token: ApiActor; rateHeaders: Record<string, string> };

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

/**
 * A failed authentication costs the caller a slot in a per-IP-hash window. Over the limit the answer
 * is 429 with Retry-After instead of another 401; under it the honest 401 stands, so an integration
 * that revokes a token and retries always sees "unauthorized" rather than the limiter.
 */
async function refusal(request: Request, message: string): Promise<ApiError> {
  const result = await consume(anonKey(request), FAILED_AUTH_PER_MINUTE);
  if (result.allowed) return new ApiError("unauthorized", message);
  return new ApiError("rate_limited", "Too many failed authentications. Wait a minute and try again.", {
    headers: { "Retry-After": String(result.retryAfterSeconds) },
  });
}

/** Resolve the bearer to a live token of the expected family, or explain exactly why not. */
async function resolve(request: Request, expected: AccessTokenKind): Promise<{ token: ApiActor; rate: RateResult }> {
  const raw = bearer(request);
  if (!raw) throw await refusal(request, "Send your token as an Authorization: Bearer header");
  if (!TOKEN_SHAPE.test(raw)) throw await refusal(request, "That isn't a Shopcraft access token");

  const row = await authenticateToken(raw);
  if (!row) throw await refusal(request, "That token is not valid for any store");
  if (row.revokedAt) throw await refusal(request, "That token has been revoked");
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) throw await refusal(request, "That token has expired");
  if (row.kind !== expected) throw await refusal(request, `That token belongs to the ${apiName(row.kind)}. Use a token for this API instead.`);

  const limit = expected === "ADMIN" ? ADMIN_LIMIT_PER_MINUTE : STOREFRONT_LIMIT_PER_MINUTE;
  const rate = await consume(tokenKey(row.id), limit);
  if (!rate.allowed) {
    throw new ApiError("rate_limited", `This token may make ${limit} requests a minute. Try again shortly.`, {
      headers: { ...rateLimitHeaders(rate), "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  // reads shouldn't turn into writes: the row we just read says whether the stamp is stale
  if (!row.lastUsedAt || row.lastUsedAt.getTime() < Date.now() - LAST_USED_THROTTLE_MS) await touchLastUsed(row.id);

  return {
    token: { id: row.id, name: row.name, storeId: row.storeId, kind: row.kind, userId: row.createdByUserId, scopes: row.scopes },
    rate,
  };
}

type StoreRow = ApiStore & { passwordEnabled: boolean; storefrontPassword: string | null };

async function storeOf(storeId: string): Promise<StoreRow> {
  const store = await db.store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, currencyCode: true, ianaTimezone: true, passwordEnabled: true, storefrontPassword: true },
  });
  // the token cascades with its store, so this can only happen in a race with a deletion
  if (!store) throw new ApiError("unauthorized", "That token's store no longer exists");
  return store;
}

/** Admin API: a live shca_ token whose scopes cover this endpoint. */
export async function authenticateAdmin(request: Request, need: { resource: ScopeResource; action: ResourceAction }): Promise<ApiAuth> {
  const { token, rate } = await resolve(request, "ADMIN");
  const rateHeaders = rateLimitHeaders(rate);
  if (!can(matrixFromScopes(token.scopes), need.resource, need.action)) {
    throw new ApiError("forbidden", `This token needs the ${need.resource}:${need.action} scope`, { headers: rateHeaders });
  }
  return { store: await storeOf(token.storeId), token, rateHeaders };
}

/** Storefront API: a live shcs_ token, refused while the store's password page is on. */
export async function authenticateStorefront(request: Request): Promise<ApiAuth> {
  const { token, rate } = await resolve(request, "STOREFRONT");
  const rateHeaders = rateLimitHeaders(rate);
  const store = await storeOf(token.storeId);
  if (store.passwordEnabled && store.storefrontPassword) {
    throw new ApiError("store_locked", "This store isn't open yet", { headers: rateHeaders });
  }
  return { store, token, rateHeaders };
}
