import { randomUUID } from "node:crypto";
import * as z from "zod";
import { UserError } from "@/lib/action";
import { API_PAGE_SIZE_DEFAULT, API_PAGE_SIZE_MAX, paginationSchema } from "@/lib/schemas/api-tokens";

/**
 * The HTTP envelope both APIs speak. Web `Request`/`Response` only — nothing from next/server — so
 * a test can import a route's exported GET/POST and call it with a plain Request.
 *
 * Success is `{ data }` (plus `page` for a list), failure is `{ error: { type, message, fields? } }`,
 * and every answer carries an X-Request-Id that a 500 also writes to the log.
 */

export const API_VERSIONS = ["2026-09"] as const;
export type ApiVersion = (typeof API_VERSIONS)[number];

export type ApiErrorType =
  | "unauthorized"
  | "forbidden"
  | "store_locked"
  | "not_found"
  | "unknown_api_version"
  | "unsupported_media_type"
  | "invalid_request"
  | "conflict"
  | "rate_limited"
  | "server_error";

const DEFAULT_STATUS: Record<ApiErrorType, number> = {
  unauthorized: 401,
  forbidden: 403,
  store_locked: 403,
  not_found: 404,
  unknown_api_version: 404,
  unsupported_media_type: 415,
  invalid_request: 422,
  conflict: 409,
  rate_limited: 429,
  server_error: 500,
};

export class ApiError extends Error {
  name = "ApiError";
  status: number;
  constructor(
    public type: ApiErrorType,
    message: string,
    public options: { status?: number; fields?: Record<string, string[]>; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.status = options.status ?? DEFAULT_STATUS[type];
  }
}

export type PageInfo = { page: number; pageSize: number; total: number; hasNextPage: boolean };

export function pageInfo(page: number, pageSize: number, total: number): PageInfo {
  return { page, pageSize, total, hasNextPage: page * pageSize < total };
}

export function apiOk<T>(data: T, init: { status?: number; page?: PageInfo; headers?: Record<string, string> } = {}): Response {
  return json(init.page ? { data, page: init.page } : { data }, init.status ?? 200, init.headers);
}

export function apiError(type: ApiErrorType, message: string, init: { status?: number; fields?: Record<string, string[]>; headers?: Record<string, string> } = {}): Response {
  const body = { error: { type, message, ...(init.fields ? { fields: init.fields } : {}) } };
  return json(body, init.status ?? DEFAULT_STATUS[type], init.headers);
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

/** A version segment that is not one we serve is a 404, not a 400: nothing lives at that path. */
export function assertApiVersion(version: string): ApiVersion {
  if ((API_VERSIONS as readonly string[]).includes(version)) return version as ApiVersion;
  throw new ApiError("unknown_api_version", `This API has no version “${version}”. Supported: ${API_VERSIONS.join(", ")}.`);
}

/**
 * A browser calling the Storefront API always sends Authorization (and Content-Type on a write),
 * which makes every request a preflighted one: answering only Allow-Origin would fail all of them.
 * The Admin API sends no CORS headers at all — an admin token does not belong in a browser.
 *
 * Vary names Authorization as well as Origin because a storefront answer is decided by the bearer:
 * the store comes from the token, not from the URL, so two stores share every catalog address.
 */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin, Authorization",
};

/**
 * What a storefront catalog answer may be kept in. "private", never "public": the body belongs to
 * one token's store, and a shared cache in front of the app — a CDN that reads Cache-Control for
 * itself, a corporate proxy — would otherwise be free to hand one store's catalog to another
 * store's token, rate-limit headers and all. The caller's own browser may still hold it a minute.
 */
export const STOREFRONT_CACHE_CONTROL = "private, max-age=60";

/** The Storefront API's preflight answer; every storefront route exports this as OPTIONS. */
export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function readPage(url: URL): { page: number; pageSize: number; skip: number; take: number } {
  // "?pageSize=" says nothing, so it means the default rather than the smallest page there is
  const asked = (name: string) => url.searchParams.get(name)?.trim() || undefined;
  const { page, pageSize } = paginationSchema.parse({
    page: asked("page") ?? 1,
    pageSize: asked("pageSize") ?? API_PAGE_SIZE_DEFAULT,
  });
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

export function readQuery(url: URL, name: string, max = 255): string | undefined {
  const value = url.searchParams.get(name)?.trim();
  return value ? value.slice(0, max) : undefined;
}

/**
 * A filter whose values reach an enum column. A value outside the list is the caller's mistake, so
 * it is a 422 naming what is allowed — never a Prisma validation error dressed up as a 500.
 */
export function readEnum<T extends string>(url: URL, name: string, allowed: readonly T[]): T | undefined {
  const value = readQuery(url, name, 64);
  if (value === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ApiError("invalid_request", `${name} must be one of: ${allowed.join(", ")}`, { fields: { [name]: [`Use one of: ${allowed.join(", ")}`] } });
  }
  return value as T;
}

/** Field errors in the shape the envelope publishes ("title": ["Title can't be blank"]). */
export function fieldErrorsOf(error: z.ZodError): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) (fields[issue.path.join(".") || "_"] ??= []).push(issue.message);
  return fields;
}

/** The body as JSON: 415 for the wrong content type, 400 for unparseable, 422 for the wrong shape. */
export async function readJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  return schema.parse(await readRawJson(request));
}

export async function readRawJson(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw new ApiError("unsupported_media_type", "Send the body as application/json");
  const text = await request.text();
  if (!text.trim()) throw new ApiError("invalid_request", "The request body is empty", { status: 400 });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError("invalid_request", "The request body is not valid JSON", { status: 400 });
  }
}

/**
 * A replace endpoint takes back exactly what its GET handed out, so a client can round-trip a
 * document without guessing which of its fields carry defaults. A key that is missing is a 422
 * naming it, never a silent blank — an absent `handle` would otherwise rewrite the public URL.
 */
export function assertCompleteDocument(body: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("invalid_request", "Send the document this endpoint's GET returns");
  const document = body as Record<string, unknown>;
  const missing = keys.filter((key) => !(key in document));
  if (missing.length) {
    throw new ApiError("invalid_request", `This is a replace, so send the whole document GET returns. Missing: ${missing.join(", ")}.`, {
      fields: Object.fromEntries(missing.map((key) => [key, ["This field is required when replacing"]])),
    });
  }
  return document;
}

type Handler<C> = (request: Request, context: C) => Promise<Response>;

/**
 * Every route handler is wrapped in this: it gives the answer a request id, turns the errors the
 * services already throw into the envelope, and never lets an unexpected one leak internals —
 * that one is logged with the id and comes back as a plain 500.
 */
export function withApiRoute<C>(handler: Handler<C>, options: { cors?: boolean } = {}): Handler<C> {
  return async (request, context) => {
    const requestId = randomUUID();
    const base = { "X-Request-Id": requestId, ...(options.cors ? CORS_HEADERS : {}) };
    try {
      const response = await handler(request, context);
      for (const [key, value] of Object.entries(base)) if (!response.headers.has(key)) response.headers.set(key, value);
      return response;
    } catch (e) {
      return toErrorResponse(e, requestId, base);
    }
  };
}

function toErrorResponse(e: unknown, requestId: string, base: Record<string, string>): Response {
  if (e instanceof ApiError) return apiError(e.type, e.message, { status: e.status, fields: e.options.fields, headers: { ...base, ...e.options.headers } });
  if (e instanceof z.ZodError) return apiError("invalid_request", firstIssue(e), { fields: fieldErrorsOf(e), headers: base });
  // CustomerFieldError is a UserError carrying per-field messages; both say what the admin would say
  if (e instanceof UserError) {
    const fields = "fieldErrors" in e ? (e.fieldErrors as Record<string, string[]>) : undefined;
    return apiError("invalid_request", e.message, { fields, headers: base });
  }
  if (e instanceof Error && e.name === "AuthError") {
    const code = (e as Error & { code?: string }).code;
    if (code === "NOT_FOUND") return apiError("not_found", e.message, { headers: base });
    return apiError(code === "UNAUTHENTICATED" ? "unauthorized" : "forbidden", e.message, { headers: base });
  }
  if (e && typeof e === "object" && "code" in e && e.code === "P2002") return apiError("conflict", "That value is already taken", { headers: base });
  console.error(`[api] ${requestId}`, e);
  return apiError("server_error", `Something went wrong. Quote request id ${requestId} if you need help.`, { headers: base });
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Please fix the highlighted fields.";
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

export { API_PAGE_SIZE_DEFAULT, API_PAGE_SIZE_MAX };
