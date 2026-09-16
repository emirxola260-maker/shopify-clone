import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

/**
 * Token identity and the scope algebra — everything about an access token that can be decided
 * without a database. The hashing rule matters most: what the row keeps has to be derivable from
 * the plaintext and from nothing else.
 */

import { generateToken, hashToken, kindFromToken, TOKEN_SHAPE, TOKEN_SECRET_LENGTH } from "@/server/modules/api-tokens";
import { ALL_SCOPES, formatScope, isScope, matrixFromScopes, parseScope, SCOPE_RESOURCES, scopesFromMatrix, summarizeScopes } from "@/server/modules/api-tokens/scopes";
import { can, missingPermissions, builtInPermissions, resolvePermissions } from "@/server/modules/staff/roles";
import { accessTokenCreateSchema } from "@/lib/schemas/api-tokens";

describe("token generation", () => {
  it("prefixes by API, is 40 base62 characters long, and shows its own last four", () => {
    const admin = generateToken("ADMIN");
    const storefront = generateToken("STOREFRONT");
    expect(admin.token.startsWith("shca_")).toBe(true);
    expect(storefront.token.startsWith("shcs_")).toBe(true);
    expect(admin.token.slice(5)).toHaveLength(TOKEN_SECRET_LENGTH);
    expect(admin.prefix).toBe("shca");
    expect(admin.last4).toBe(admin.token.slice(-4));
    expect(admin.token).toMatch(TOKEN_SHAPE);
    expect(storefront.token).toMatch(TOKEN_SHAPE);
  });

  it("stores sha256 of the whole token and nothing else", () => {
    const { token, tokenHash } = generateToken("ADMIN");
    expect(tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(tokenHash).toHaveLength(64);
    expect(hashToken(token)).toBe(tokenHash);
    // the hash carries no trace of the secret it came from
    expect(tokenHash).not.toContain(token.slice(5, 15));
  });

  it("does not repeat itself", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateToken("ADMIN").token));
    expect(seen.size).toBe(200);
  });

  it("rejects junk on shape alone, before any lookup", () => {
    const bad = ["", "shca_", "shca_short", "Bearer shca_" + "a".repeat(40), "shcx_" + "a".repeat(40), "shca_" + "a".repeat(41), "shca_" + "a".repeat(39), "shca_" + "-".repeat(40), "shca-" + "a".repeat(40)];
    for (const value of bad) expect(TOKEN_SHAPE.test(value)).toBe(false);
    expect(kindFromToken("nope")).toBe(null);
    expect(kindFromToken(generateToken("STOREFRONT").token)).toBe("STOREFRONT");
    expect(kindFromToken(generateToken("ADMIN").token)).toBe("ADMIN");
  });
});

describe("scopes", () => {
  it("only offers the resources that have endpoints", () => {
    expect([...SCOPE_RESOURCES]).toEqual(["products", "orders", "customers"]);
    expect(ALL_SCOPES).toEqual(["products:read", "products:write", "orders:read", "orders:write", "customers:read", "customers:write"]);
    // the vocabulary can spell these; v1 has nothing behind them, so they are not grantable
    for (const scope of ["settings:write", "staff:read", "orders:refund", "content:read", "analytics:read"]) expect(isScope(scope)).toBe(false);
    expect(parseScope("orders:refund")).toBe(null);
    expect(parseScope("products:write")).toEqual({ resource: "products", action: "write" });
    expect(formatScope("customers", "read")).toBe("customers:read");
  });

  it("round-trips through the permission matrix", () => {
    const scopes = ["products:read", "orders:read", "orders:write"];
    const matrix = matrixFromScopes(scopes);
    expect(scopesFromMatrix(matrix)).toEqual(["products:read", "orders:read", "orders:write"]);
    expect(scopesFromMatrix(matrixFromScopes(scopesFromMatrix(matrix)))).toEqual(scopesFromMatrix(matrix));
  });

  it("grants read wherever write is granted, as a staff role does", () => {
    const matrix = matrixFromScopes(["products:write"]);
    expect(can(matrix, "products", "read")).toBe(true);
    expect(can(matrix, "products", "write")).toBe(true);
    expect(scopesFromMatrix(matrix)).toEqual(["products:read", "products:write"]);
  });

  it("answers can() the same way for a token as for a staff member", () => {
    const matrix = matrixFromScopes(["products:read", "customers:write"]);
    expect(can(matrix, "products", "read")).toBe(true);
    expect(can(matrix, "products", "write")).toBe(false);
    expect(can(matrix, "orders", "read")).toBe(false);
    expect(can(matrix, "customers", "write")).toBe(true);
    expect(can(matrix, "settings", "read")).toBe(false);
  });

  it("ignores scopes it doesn't know rather than inventing permissions", () => {
    expect(matrixFromScopes(["settings:write", "products:read", "nonsense", "orders:refund"])).toEqual({ products: ["read"] });
  });

  it("summarises a token the way Settings › Roles summarises a role", () => {
    expect(summarizeScopes(["products:write", "orders:read"])).toBe("Products: View, Manage · Orders: View");
    expect(summarizeScopes([])).toBe("No permissions");
  });
});

describe("nobody mints a token stronger than themselves", () => {
  it("lets an owner grant everything the API offers", () => {
    const owner = builtInPermissions("owner");
    expect(missingPermissions(matrixFromScopes(ALL_SCOPES), owner)).toEqual([]);
  });

  it("stops a limited member granting write", () => {
    const limited = builtInPermissions("limited");
    expect(missingPermissions(matrixFromScopes(["products:read"]), limited)).toEqual([]);
    expect(missingPermissions(matrixFromScopes(["products:write"]), limited)).toEqual(["products:write"]);
    expect(missingPermissions(matrixFromScopes(["orders:write", "customers:write"]), limited)).toEqual(["orders:write", "customers:write"]);
  });

  it("uses the member's resolved role, custom roles included", () => {
    const held = resolvePermissions("catalog editor", [{ role: "catalog editor", permission: JSON.stringify({ products: ["read", "write"] }) }]);
    expect(missingPermissions(matrixFromScopes(["products:write"]), held)).toEqual([]);
    expect(missingPermissions(matrixFromScopes(["orders:read"]), held)).toEqual(["orders:read"]);
  });
});

describe("the create-token schema", () => {
  it("takes a name, a kind, scopes and an optional day", () => {
    const parsed = accessTokenCreateSchema.parse({ name: "  Warehouse sync ", kind: "ADMIN", scopes: ["products:read"], expiresOn: "2030-01-31" });
    expect(parsed).toEqual({ name: "Warehouse sync", kind: "ADMIN", scopes: ["products:read"], expiresOn: "2030-01-31" });
  });

  it("treats an empty expiry as no expiry", () => {
    expect(accessTokenCreateSchema.parse({ name: "n", kind: "STOREFRONT", scopes: [], expiresOn: "" }).expiresOn).toBe(null);
    expect(accessTokenCreateSchema.parse({ name: "n", kind: "STOREFRONT", scopes: [] }).expiresOn).toBe(null);
  });

  it("refuses a blank name, an unknown kind, an ungrantable scope and a date that isn't one", () => {
    expect(accessTokenCreateSchema.safeParse({ name: "  ", kind: "ADMIN", scopes: [] }).success).toBe(false);
    expect(accessTokenCreateSchema.safeParse({ name: "n", kind: "PARTNER", scopes: [] }).success).toBe(false);
    expect(accessTokenCreateSchema.safeParse({ name: "n", kind: "ADMIN", scopes: ["settings:write"] }).success).toBe(false);
    expect(accessTokenCreateSchema.safeParse({ name: "n", kind: "ADMIN", scopes: ["products:read"], expiresOn: "soon" }).success).toBe(false);
  });
});
