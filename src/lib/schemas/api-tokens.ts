import * as z from "zod";
import { ALL_SCOPES, type ApiScope } from "@/server/modules/api-tokens/scopes";

/**
 * Input schemas shared by the Apps and API screen, its server actions and the two HTTP APIs.
 * Pure zod on top of the scope vocabulary, so the client component and the route handlers agree.
 */

export const TOKEN_NAME_MAX = 60;

export const accessTokenKindSchema = z.enum(["ADMIN", "STOREFRONT"]);
export type AccessTokenKindInput = z.infer<typeof accessTokenKindSchema>;

export const scopeSchema = z.enum(ALL_SCOPES as [ApiScope, ...ApiScope[]], "That isn't a scope this API grants");

/** A day ("2027-01-31"); the module turns it into the last instant of that day, UTC. */
export const expiresOnSchema = z
  .string()
  .trim()
  .nullish()
  // an empty date field means "never expires", not "a date I typed badly"
  .transform((v) => v || null)
  .refine((v) => v === null || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))), "Use a date like 2027-01-31");

export const accessTokenCreateSchema = z.object({
  name: z.string().trim().min(1, "Give the token a name").max(TOKEN_NAME_MAX, `Use ${TOKEN_NAME_MAX} characters or fewer`),
  kind: accessTokenKindSchema,
  /** Always empty for a Storefront token: its surface is fixed (a CHECK constraint enforces it too). */
  scopes: z.array(scopeSchema).max(ALL_SCOPES.length).default([]),
  expiresOn: expiresOnSchema,
});
export type AccessTokenCreateInput = z.infer<typeof accessTokenCreateSchema>;

/** Offset paging, as the admin's own list queries do it. */
export const API_PAGE_SIZE_DEFAULT = 50;
export const API_PAGE_SIZE_MAX = 250;

/**
 * A page that cannot be read at all falls back to the default rather than failing the request; a
 * number that is simply out of range is clamped, so `pageSize=1000` gives the 250 the caller was
 * reaching for instead of quietly halving its walk to 50.
 */
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(Math.trunc(value), min), max);

export const paginationSchema = z.object({
  page: z.coerce
    .number()
    .catch(1)
    .transform((v) => (Number.isFinite(v) ? Math.max(Math.trunc(v), 1) : 1)),
  pageSize: z.coerce
    .number()
    .catch(API_PAGE_SIZE_DEFAULT)
    .transform((v) => (Number.isFinite(v) ? clamp(v, 1, API_PAGE_SIZE_MAX) : API_PAGE_SIZE_DEFAULT)),
});
export type PaginationInput = z.infer<typeof paginationSchema>;

/** A path id or a token id, before it reaches any query. */
export const idParamSchema = z.string().trim().min(1).max(64);
