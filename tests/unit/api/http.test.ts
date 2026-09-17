import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

/**
 * The transport contract: the one envelope both APIs answer in, the status every kind of failure
 * gets, what a replace endpoint insists on, the CORS preflight a browser needs before it may send
 * a bearer at all, and the window arithmetic the rate limiter is built on.
 */

import {
  ApiError,
  apiError,
  apiOk,
  assertApiVersion,
  assertCompleteDocument,
  CORS_HEADERS,
  corsPreflight,
  pageInfo,
  readJson,
  readPage,
  readRawJson,
  STOREFRONT_CACHE_CONTROL,
  withApiRoute,
} from "@/server/api/http";
import { windowFor, WINDOW_MS, rateLimitHeaders, anonKey } from "@/server/api/rate-limit";
import { UserError } from "@/lib/action";
import { CustomerFieldError } from "@/server/modules/customers/events";

const url = (search = "") => new URL(`http://localhost:3210/api/admin/2026-09/products${search}`);
const body = async (response: Response) => (await response.json()) as { data?: unknown; page?: unknown; error?: { type: string; message: string; fields?: Record<string, string[]> } };

describe("the success envelope", () => {
  it("wraps one resource in data", async () => {
    const response = apiOk({ id: "p1" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await body(response)).toEqual({ data: { id: "p1" } });
  });

  it("adds page to a list, and says whether there is more", async () => {
    const response = apiOk([{ id: "p1" }], { page: pageInfo(1, 50, 231) });
    expect(await body(response)).toEqual({ data: [{ id: "p1" }], page: { page: 1, pageSize: 50, total: 231, hasNextPage: true } });
    expect(pageInfo(5, 50, 231).hasNextPage).toBe(false);
    expect(pageInfo(1, 50, 0)).toEqual({ page: 1, pageSize: 50, total: 0, hasNextPage: false });
  });
});

describe("the error envelope", () => {
  it("gives every type its status", async () => {
    const cases: [Parameters<typeof apiError>[0], number][] = [
      ["unauthorized", 401],
      ["forbidden", 403],
      ["store_locked", 403],
      ["not_found", 404],
      ["unknown_api_version", 404],
      ["unsupported_media_type", 415],
      ["invalid_request", 422],
      ["conflict", 409],
      ["rate_limited", 429],
      ["server_error", 500],
    ];
    for (const [type, status] of cases) expect(apiError(type, "x").status).toBe(status);
  });

  it("carries fields when it has them", async () => {
    const response = apiError("invalid_request", "Title can't be blank", { fields: { title: ["Title can't be blank"] } });
    expect(await body(response)).toEqual({ error: { type: "invalid_request", message: "Title can't be blank", fields: { title: ["Title can't be blank"] } } });
  });
});

const call = (handler: (request: Request, ctx: undefined) => Promise<Response>, request = new Request(url())) => handler(request, undefined);

describe("withApiRoute maps the errors the services already throw", () => {
  it("passes an ApiError through and stamps a request id", async () => {
    const response = await call(withApiRoute(async () => apiOk({ ok: true })));
    expect(response.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("turns UserError into a 422 saying exactly what the admin says", async () => {
    const response = await call(
      withApiRoute(async () => {
        throw new UserError("Only 2 of Blue Tee available");
      }),
    );
    expect(response.status).toBe(422);
    expect((await body(response)).error).toEqual({ type: "invalid_request", message: "Only 2 of Blue Tee available" });
  });

  it("turns CustomerFieldError into a 422 with fields", async () => {
    const response = await call(
      withApiRoute(async () => {
        throw new CustomerFieldError("email", "A customer with this email already exists");
      }),
    );
    expect(response.status).toBe(422);
    expect((await body(response)).error?.fields).toEqual({ email: ["A customer with this email already exists"] });
  });

  it("turns a ZodError into a 422 naming the field", async () => {
    const response = await call(
      withApiRoute(async () => {
        z.object({ title: z.string() }).parse({});
        return apiOk(null);
      }),
    );
    expect(response.status).toBe(422);
    expect((await body(response)).error?.fields).toHaveProperty("title");
  });

  it("turns an AuthError into 401 or 403 by its code", async () => {
    const authError = (code: string) => Object.assign(new Error("nope"), { name: "AuthError", code });
    expect(
      (
        await call(
          withApiRoute(async () => {
            throw authError("UNAUTHENTICATED");
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await call(
          withApiRoute(async () => {
            throw authError("FORBIDDEN");
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("turns a unique violation into a 409", async () => {
    const response = await call(
      withApiRoute(async () => {
        throw Object.assign(new Error("dup"), { code: "P2002" });
      }),
    );
    expect(response.status).toBe(409);
  });

  it("leaks nothing from an unexpected error, but hands back the id that was logged", async () => {
    const response = await call(
      withApiRoute(async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:5433");
      }),
    );
    expect(response.status).toBe(500);
    const message = (await body(response)).error?.message ?? "";
    expect(message).not.toContain("ECONNREFUSED");
    expect(message).toContain(response.headers.get("X-Request-Id")!);
  });
});

describe("versions", () => {
  it("serves 2026-09 and nothing else", () => {
    expect(assertApiVersion("2026-09")).toBe("2026-09");
    for (const bad of ["2025-01", "v1", "", "2026-09/"]) {
      expect(() => assertApiVersion(bad)).toThrow(ApiError);
      try {
        assertApiVersion(bad);
      } catch (e) {
        expect((e as ApiError).status).toBe(404);
        expect((e as ApiError).type).toBe("unknown_api_version");
      }
    }
  });
});

describe("reading a body", () => {
  const post = (init: RequestInit) => new Request(url(), { method: "POST", ...init });

  it("insists on application/json", async () => {
    await expect(readRawJson(post({ body: "{}", headers: { "content-type": "text/plain" } }))).rejects.toMatchObject({ status: 415, type: "unsupported_media_type" });
    await expect(readRawJson(post({ body: "{}" }))).rejects.toMatchObject({ status: 415 });
  });

  it("calls unparseable JSON a 400 and the wrong shape a 422", async () => {
    const json = { "content-type": "application/json" };
    await expect(readRawJson(post({ body: "{oops", headers: json }))).rejects.toMatchObject({ status: 400, type: "invalid_request" });
    await expect(readRawJson(post({ body: "   ", headers: json }))).rejects.toMatchObject({ status: 400 });
    await expect(readJson(post({ body: '{"title":5}', headers: json }), z.object({ title: z.string() }))).rejects.toBeInstanceOf(z.ZodError);
    await expect(readJson(post({ body: '{"title":"Tee"}', headers: json }), z.object({ title: z.string() }))).resolves.toEqual({ title: "Tee" });
  });
});

describe("a replace takes back the whole document", () => {
  const keys = ["title", "handle", "tags"] as const;

  it("accepts a document with every key, even when a value is null or empty", () => {
    expect(assertCompleteDocument({ title: "Tee", handle: "", tags: [] }, keys)).toEqual({ title: "Tee", handle: "", tags: [] });
  });

  it("refuses a partial body rather than blanking what it leaves out", () => {
    try {
      assertCompleteDocument({ title: "Tee" }, keys);
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as ApiError).status).toBe(422);
      expect((e as ApiError).message).toContain("handle");
      expect((e as ApiError).options.fields).toHaveProperty("tags");
    }
  });

  it("refuses anything that isn't an object", () => {
    for (const bad of [null, 5, "x", ["title"]]) expect(() => assertCompleteDocument(bad, keys)).toThrow(ApiError);
  });
});

describe("pagination", () => {
  it("defaults to 50 and page 1", () => {
    expect(readPage(url())).toEqual({ page: 1, pageSize: 50, skip: 0, take: 50 });
  });

  it("clamps an out-of-range page size to the maximum instead of falling back to the default", () => {
    // a client asking for 1000 wants as many rows as it can have, not a quiet halving of its walk
    expect(readPage(url("?pageSize=1000")).pageSize).toBe(250);
    expect(readPage(url("?pageSize=250")).pageSize).toBe(250);
    expect(readPage(url("?pageSize=0")).pageSize).toBe(1);
    expect(readPage(url("?pageSize=-7"))).toEqual({ page: 1, pageSize: 1, skip: 0, take: 1 });
    expect(readPage(url("?pageSize=20.9")).pageSize).toBe(20);
  });

  it("falls back to the default for a value it cannot read at all, and never goes below page 1", () => {
    expect(readPage(url("?page=0")).page).toBe(1);
    expect(readPage(url("?page=-4")).page).toBe(1);
    expect(readPage(url("?page=abc&pageSize=abc"))).toEqual({ page: 1, pageSize: 50, skip: 0, take: 50 });
    expect(readPage(url("?page=&pageSize="))).toEqual({ page: 1, pageSize: 50, skip: 0, take: 50 });
    expect(readPage(url("?page=3&pageSize=20"))).toEqual({ page: 3, pageSize: 20, skip: 40, take: 20 });
  });
});

describe("CORS", () => {
  it("answers a full preflight, not just an origin", async () => {
    const response = corsPreflight();
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    // a browser sending Authorization (and Content-Type on a write) preflights every single call
    expect(response.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("authorization");
    expect(response.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("content-type");
    for (const method of ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]) expect(response.headers.get("Access-Control-Allow-Methods")).toContain(method);
    expect(Number(response.headers.get("Access-Control-Max-Age"))).toBeGreaterThan(0);
  });

  it("puts the same headers on a storefront answer and on its failures, and none on an admin one", async () => {
    const storefront = await call(withApiRoute(async () => apiOk({ ok: true }), { cors: true }));
    expect(storefront.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const failed = await call(
      withApiRoute(async () => {
        throw new ApiError("unauthorized", "no");
      }, { cors: true }),
    );
    expect(failed.status).toBe(401);
    expect(failed.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const admin = await call(withApiRoute(async () => apiOk({ ok: true })));
    expect(admin.headers.get("Access-Control-Allow-Origin")).toBe(null);
  });

  it("varies on Authorization, because the bearer is what picks the store", async () => {
    const vary = CORS_HEADERS.Vary.toLowerCase();
    expect(vary).toContain("origin");
    expect(vary).toContain("authorization");
    const storefront = await call(withApiRoute(async () => apiOk({ ok: true }), { cors: true }));
    expect(storefront.headers.get("Vary")?.toLowerCase()).toContain("authorization");
  });
});

describe("what a storefront answer may be cached in", () => {
  it("is private, never public: the body belongs to one token's store", () => {
    // a shared cache keyed on the URL alone would hand one store's catalog to another store's token
    expect(STOREFRONT_CACHE_CONTROL).toContain("private");
    expect(STOREFRONT_CACHE_CONTROL).not.toContain("public");
    expect(STOREFRONT_CACHE_CONTROL).toMatch(/max-age=\d+/);
  });
});

describe("rate-limit arithmetic", () => {
  it("floors the clock into a fixed window", () => {
    const at = new Date("2026-09-16T12:34:56.789Z");
    const { start, resetAt } = windowFor(at);
    expect(start.toISOString()).toBe("2026-09-16T12:34:00.000Z");
    expect(resetAt.toISOString()).toBe("2026-09-16T12:35:00.000Z");
    expect(resetAt.getTime() - start.getTime()).toBe(WINDOW_MS);
    // every instant inside the minute lands in the same window
    expect(windowFor(new Date("2026-09-16T12:34:00.000Z")).start.getTime()).toBe(start.getTime());
    expect(windowFor(new Date("2026-09-16T12:34:59.999Z")).start.getTime()).toBe(start.getTime());
    expect(windowFor(resetAt).start.getTime()).toBe(resetAt.getTime());
  });

  it("publishes limit, remaining and the reset second", () => {
    const resetAt = new Date("2026-09-16T12:35:00.000Z");
    expect(rateLimitHeaders({ allowed: true, limit: 120, remaining: 119, resetAt, retryAfterSeconds: 4 })).toEqual({
      "X-RateLimit-Limit": "120",
      "X-RateLimit-Remaining": "119",
      "X-RateLimit-Reset": String(resetAt.getTime() / 1000),
    });
  });

  it("keys an anonymous caller by a hash that holds no address, behind a proxy that sets one", () => {
    // TRUSTED_PROXY_HEADERS is set for the whole suite (vitest.config.ts): this is the deployed shape
    const from = (ip: string) => anonKey(new Request(url(), { headers: { "x-forwarded-for": ip } }));
    const key = from("203.0.113.9");
    expect(key.startsWith("anon:")).toBe(true);
    expect(key).not.toContain("203.0.113.9");
    expect(key).toHaveLength("anon:".length + 32);
    expect(from("203.0.113.9")).toBe(key);
    expect(from("203.0.113.10")).not.toBe(key);
    // the entries a caller can write itself are worthless here: a proxy that appends leaves the
    // client in charge of every hop but the last, so the last one is the key
    expect(anonKey(new Request(url(), { headers: { "x-forwarded-for": "10.0.0.1, 203.0.113.9" } }))).toBe(key);
    expect(anonKey(new Request(url(), { headers: { "x-forwarded-for": "203.0.113.9, 70.41.3.18" } }))).not.toBe(key);
    // and the platform's own header beats anything the caller sent
    expect(anonKey(new Request(url(), { headers: { "x-forwarded-for": "198.51.100.5", "x-real-ip": "203.0.113.9" } }))).toBe(key);
    expect(anonKey(new Request(url()))).toMatch(/^anon:[0-9a-f]{32}$/);
  });

  it("believes neither header when no proxy is declared, so a token hunt can't rotate its way out", () => {
    // With nothing in front of us both headers are client text — the *last* forwarded entry as
    // forgeable as the first — so a rotating caller would get a fresh 60-failures window per
    // request, which is the one thing this counter exists to stop. Everyone shares "unknown".
    vi.stubEnv("TRUSTED_PROXY_HEADERS", "");
    vi.stubEnv("VERCEL", "");
    try {
      const shared = anonKey(new Request(url()));
      const spoofed: Record<string, string>[] = [{ "x-real-ip": "198.51.100.1" }, { "x-real-ip": "198.51.100.2" }, { "x-forwarded-for": "198.51.100.3" }, { "x-forwarded-for": "10.0.0.1, 198.51.100.4" }];
      for (const headers of spoofed) {
        expect(anonKey(new Request(url(), { headers }))).toBe(shared);
      }
      // and the trusted deployment still separates them
      vi.stubEnv("TRUSTED_PROXY_HEADERS", "1");
      expect(anonKey(new Request(url(), { headers: { "x-real-ip": "198.51.100.1" } }))).not.toBe(shared);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
