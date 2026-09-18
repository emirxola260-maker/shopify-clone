import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyHost } from "@/lib/hosts";

describe("classifyHost (ROOT_DOMAIN=localhost:3000)", () => {
  it("platform on root and www", () => {
    expect(classifyHost("localhost:3000")).toEqual({ kind: "platform" });
    expect(classifyHost("www.localhost:3000")).toEqual({ kind: "platform" });
    expect(classifyHost(null)).toEqual({ kind: "platform" });
  });
  it("store subdomain", () => {
    expect(classifyHost("demo.localhost:3000")).toEqual({ kind: "store-subdomain", handle: "demo" });
    expect(classifyHost("My-Shop.localhost")).toEqual({ kind: "store-subdomain", handle: "my-shop" });
  });
  it("custom domain", () => {
    expect(classifyHost("shop.example.com")).toEqual({ kind: "custom-domain", host: "shop.example.com" });
  });
  it("vercel preview is platform", () => {
    expect(classifyHost("my-app-git-main-user.vercel.app")).toEqual({ kind: "platform" });
  });
});

describe("classifyHost without a configured ROOT_DOMAIN", () => {
  afterEach(() => vi.unstubAllEnvs());

  const unset = () => {
    vi.stubEnv("ROOT_DOMAIN", "");
    vi.stubEnv("NEXT_PUBLIC_ROOT_DOMAIN", "");
  };

  it("refuses to guess in production", () => {
    unset();
    vi.stubEnv("NODE_ENV", "production");
    // the silent fallback used to classify the platform's own host as somebody's custom domain,
    // which renders "this store is currently unavailable" for every page including /login
    expect(() => classifyHost("shopcraft.example")).toThrow(/ROOT_DOMAIN/);
    expect(() => classifyHost(null)).toThrow(/ROOT_DOMAIN/);
  });

  it("still falls back to the dev host outside production", () => {
    unset();
    vi.stubEnv("NODE_ENV", "development");
    expect(classifyHost("localhost:3210")).toEqual({ kind: "platform" });
    expect(classifyHost("demo.localhost:3210")).toEqual({ kind: "store-subdomain", handle: "demo" });
  });
});
