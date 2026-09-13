import { describe, expect, it } from "vitest";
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
