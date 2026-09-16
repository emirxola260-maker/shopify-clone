import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { AccessTokenKind, Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { missingPermissions, type PermissionMatrix } from "@/server/modules/staff/roles";
import { accessTokenCreateSchema, type AccessTokenCreateInput } from "@/lib/schemas/api-tokens";
import { matrixFromScopes, summarizeScopes, type ApiScope } from "./scopes";

/**
 * Per-store access tokens for the Admin and Storefront APIs (docs/PLAN.md Appendix N). The database
 * keeps only sha256(token), so the plaintext exists exactly once — in the answer to issueToken() —
 * and the admin afterwards shows nothing but the prefix and the last four characters.
 *
 * Every function here takes the store id first, except authenticateToken(): resolving the store
 * from the secret is its whole job, and the API reads the store from nowhere else.
 */

/** 62 characters, so a token is safe in a URL, a header and a shell argument. */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const TOKEN_SECRET_LENGTH = 40;
export const TOKEN_PREFIX: Record<AccessTokenKind, string> = { ADMIN: "shca", STOREFRONT: "shcs" };
/** Checked before any query, so junk never costs a database round trip. */
export const TOKEN_SHAPE = /^shc[as]_[0-9A-Za-z]{40}$/;
const MAX_TOKENS_PER_KIND = 25;

export type TokenActor = { id: string; name: string; permissions: PermissionMatrix };

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Which API a token belongs to, from its prefix alone. */
export function kindFromToken(token: string): AccessTokenKind | null {
  if (!TOKEN_SHAPE.test(token)) return null;
  return token.startsWith("shca_") ? "ADMIN" : "STOREFRONT";
}

/**
 * A fresh secret: 40 base62 characters (~238 bits) drawn with rejection sampling, so every
 * character is equally likely rather than the slightly-more-likely-to-be-early ones modulo gives.
 */
export function generateToken(kind: AccessTokenKind) {
  let secret = "";
  while (secret.length < TOKEN_SECRET_LENGTH) {
    for (const byte of randomBytes(TOKEN_SECRET_LENGTH)) {
      if (byte >= 248) continue; // 248 = 4 * 62: the tail would favour the first 8 characters
      secret += ALPHABET[byte % 62];
      if (secret.length === TOKEN_SECRET_LENGTH) break;
    }
  }
  const prefix = TOKEN_PREFIX[kind];
  const token = `${prefix}_${secret}`;
  return { token, prefix, last4: secret.slice(-4), tokenHash: hashToken(token) };
}

const listSelect = {
  id: true,
  kind: true,
  name: true,
  prefix: true,
  last4: true,
  scopes: true,
  createdByUserId: true,
  createdBy: { select: { name: true } },
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} satisfies Prisma.AccessTokenSelect;

export type TokenStatus = "ACTIVE" | "REVOKED" | "EXPIRED";
export type TokenRow = {
  id: string;
  kind: AccessTokenKind;
  name: string;
  /** "shca_…f3a1": everything of the token that is ever shown again. */
  masked: string;
  scopes: string[];
  scopeSummary: string;
  createdByName: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  status: TokenStatus;
};

function statusOf(row: { revokedAt: Date | null; expiresAt: Date | null }, now = new Date()): TokenStatus {
  if (row.revokedAt) return "REVOKED";
  if (row.expiresAt && row.expiresAt <= now) return "EXPIRED";
  return "ACTIVE";
}

function toRow(row: Prisma.AccessTokenGetPayload<{ select: typeof listSelect }>): TokenRow {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    masked: `${row.prefix}_…${row.last4}`,
    scopes: row.scopes,
    scopeSummary: row.kind === "ADMIN" ? summarizeScopes(row.scopes) : "Published catalog and cart",
    createdByName: row.createdBy?.name ?? null,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    status: statusOf(row),
  };
}

export async function listTokens(storeId: string): Promise<TokenRow[]> {
  const rows = await db.accessToken.findMany({ where: { storeId }, orderBy: [{ revokedAt: "asc" }, { createdAt: "desc" }], select: listSelect });
  return rows.map(toRow);
}

/** The last instant of a "2027-01-31" day, UTC: a token bought for a day works all of that day. */
function expiryFromDay(day: string | null): Date | null {
  return day ? new Date(`${day}T23:59:59.999Z`) : null;
}

/**
 * Mint a token. The plaintext is returned here and never stored, so this is the only moment it
 * exists outside the caller's screen. An issuer can't grant what they don't hold themselves — the
 * rule Settings › Roles already applies to custom roles, checked against the actor's own matrix.
 */
export async function issueToken(storeId: string, raw: AccessTokenCreateInput | unknown, actor: TokenActor) {
  const input = accessTokenCreateSchema.parse(raw);
  const scopes: ApiScope[] = input.kind === "STOREFRONT" ? [] : [...new Set(input.scopes)];
  if (input.kind === "ADMIN" && scopes.length === 0) throw new UserError("Choose at least one thing this token may do");

  const escalation = missingPermissions(matrixFromScopes(scopes), actor.permissions);
  if (escalation.length) throw new UserError(`You can't grant more than you have: ${escalation.join(", ")}`);

  const expiresAt = expiryFromDay(input.expiresOn);
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new UserError("Choose an expiry date in the future");

  const live = await db.accessToken.count({ where: { storeId, kind: input.kind, revokedAt: null } });
  if (live >= MAX_TOKENS_PER_KIND) throw new UserError(`A store can have ${MAX_TOKENS_PER_KIND} live tokens per API. Revoke one you no longer use.`);

  const secret = generateToken(input.kind);
  const row = await create({ storeId, kind: input.kind, name: input.name, scopes, expiresAt, createdByUserId: actor.id }, secret);
  await logTokenEvent(storeId, "token_created", `${actor.name} created the ${apiName(input.kind)} token “${row.name}”`, actor);
  return { token: secret.token, row: toRow(row) };
}

type NewToken = { storeId: string; kind: AccessTokenKind; name: string; scopes: string[]; expiresAt: Date | null; createdByUserId: string | null };

/** The partial unique index on live names is the real gate; P2002 is its user-facing sentence. */
async function create(data: NewToken, secret: ReturnType<typeof generateToken>, client: Prisma.TransactionClient | typeof db = db) {
  try {
    return await client.accessToken.create({
      data: { ...data, prefix: secret.prefix, last4: secret.last4, tokenHash: secret.tokenHash },
      select: listSelect,
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new UserError(`A live ${apiName(data.kind)} token is already called “${data.name}”`);
    throw e;
  }
}

function isUniqueViolation(e: unknown) {
  return Boolean(e && typeof e === "object" && "code" in e && e.code === "P2002");
}

export function apiName(kind: AccessTokenKind) {
  return kind === "ADMIN" ? "Admin API" : "Storefront API";
}

export async function revokeToken(storeId: string, tokenId: string, actor: TokenActor) {
  const token = await db.accessToken.findFirst({ where: { id: tokenId, storeId }, select: { id: true, name: true, kind: true, revokedAt: true } });
  if (!token) throw new UserError("Token not found");
  if (token.revokedAt) return { name: token.name };
  await db.accessToken.update({ where: { id: token.id }, data: { revokedAt: new Date() } });
  await logTokenEvent(storeId, "token_revoked", `${actor.name} revoked the ${apiName(token.kind)} token “${token.name}”`, actor);
  return { name: token.name };
}

/**
 * Replace a token's secret, keeping its name, kind and scopes. Both halves run in one transaction:
 * the partial unique index on live names would refuse the new row while the old one is still live.
 */
export async function rotateToken(storeId: string, tokenId: string, actor: TokenActor) {
  const old = await db.accessToken.findFirst({ where: { id: tokenId, storeId }, select: { id: true, name: true, kind: true, scopes: true, expiresAt: true, revokedAt: true } });
  if (!old) throw new UserError("Token not found");
  if (old.revokedAt) throw new UserError("That token has already been revoked. Create a new one instead.");

  const escalation = missingPermissions(matrixFromScopes(old.scopes), actor.permissions);
  if (escalation.length) throw new UserError(`You can't rotate a token wider than your own access: ${escalation.join(", ")}`);

  const secret = generateToken(old.kind);
  const row = await db.$transaction(async (tx) => {
    await tx.accessToken.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
    return create({ storeId, kind: old.kind, name: old.name, scopes: old.scopes, expiresAt: old.expiresAt, createdByUserId: actor.id }, secret, tx);
  });
  await logTokenEvent(storeId, "token_rotated", `${actor.name} rotated the ${apiName(old.kind)} token “${old.name}”`, actor);
  return { token: secret.token, row: toRow(row) };
}

export type AuthenticatedToken = {
  id: string;
  storeId: string;
  kind: AccessTokenKind;
  name: string;
  scopes: string[];
  createdByUserId: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
};

/**
 * Resolve a raw bearer token to its row. The shape is checked first so junk costs nothing, then the
 * hash is a single unique-index probe — no secret is ever compared in application code. Revoked and
 * expired tokens still come back: the caller decides what to tell the client about them.
 */
export async function authenticateToken(raw: string): Promise<AuthenticatedToken | null> {
  if (!TOKEN_SHAPE.test(raw)) return null;
  return db.accessToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    select: { id: true, storeId: true, kind: true, name: true, scopes: true, createdByUserId: true, lastUsedAt: true, expiresAt: true, revokedAt: true },
  });
}

/** How stale "last used" may be before a read turns into a write. */
export const LAST_USED_THROTTLE_MS = 60_000;

/** Move lastUsedAt at most once a minute per token, so a busy integration doesn't write on every read. */
export async function touchLastUsed(tokenId: string, now = new Date()): Promise<boolean> {
  const stale = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
  const { count } = await db.accessToken.updateMany({
    where: { id: tokenId, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: stale } }] },
    data: { lastUsedAt: now },
  });
  return count > 0;
}

/** Store-level activity row; the "token" prefix is what points it at Settings › Apps and API. */
function logTokenEvent(storeId: string, action: string, message: string, actor: TokenActor) {
  return db.event.create({
    data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, userId: actor.id, attributeToUser: true },
  });
}

export { matrixFromScopes, scopesFromMatrix, summarizeScopes, ALL_SCOPES, SCOPE_CHOICES, SCOPE_RESOURCES, isScope, type ApiScope, type ScopeResource } from "./scopes";
