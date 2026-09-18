import { afterEach, describe, expect, it, vi } from "vitest";
import { checkEnv, seedRefusalReason } from "@/lib/env";
import { register } from "@/instrumentation";

/**
 * The boot-time configuration check (src/instrumentation.ts calls it) and the seed's own guard.
 * Both are pure functions over an env bag so a test never has to touch process.env.
 */

const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://user:pw@db.example.com:5432/app",
  BETTER_AUTH_SECRET: "a-real-secret",
  BETTER_AUTH_URL: "https://shopcraft.example",
  ROOT_DOMAIN: "shopcraft.example",
  CRON_SECRET: "cron",
  RESEND_WEBHOOK_SECRET: "whsec_c2lnbmluZw==",
  WEBHOOK_SECRET: "webhook",
  CAMPAIGN_SECRET: "campaign",
  GIFT_CARD_SECRET: "gift",
  // production serves files from s3 unless STORAGE_DRIVER says otherwise (src/server/storage.ts)
  S3_BUCKET: "media",
  S3_PUBLIC_URL: "https://cdn.example/media",
};

const without = (...names: string[]) => {
  const env: Record<string, string | undefined> = { ...PRODUCTION };
  for (const name of names) delete env[name];
  return env;
};

describe("checkEnv", () => {
  it("passes a complete production env", () => {
    expect(checkEnv(PRODUCTION)).toEqual({ fatal: [], warnings: [] });
  });

  it("makes a missing DATABASE_URL fatal and says so by name", () => {
    const { fatal, warnings } = checkEnv(without("DATABASE_URL"));
    expect(fatal).toHaveLength(1);
    expect(fatal[0]).toContain("DATABASE_URL");
    expect(warnings).toEqual([]);
  });

  it("makes every variable the platform cannot guess fatal in production", () => {
    for (const name of ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "ROOT_DOMAIN"]) {
      const { fatal } = checkEnv(without(name));
      expect(fatal.join(" ")).toContain(name);
    }
    // an empty string is not a value
    expect(checkEnv({ ...PRODUCTION, ROOT_DOMAIN: "  " }).fatal.join(" ")).toContain("ROOT_DOMAIN");
    // all four at once are reported together, not one at a time
    expect(checkEnv({ NODE_ENV: "production" }).fatal).toHaveLength(4);
  });

  it("says nothing about production's requirements anywhere else", () => {
    expect(checkEnv({ NODE_ENV: "development", STORAGE_DRIVER: "local" })).toEqual({ fatal: [], warnings: [] });
  });

  it("warns about a secret that falls back silently, naming the fallback", () => {
    const { fatal, warnings } = checkEnv(without("GIFT_CARD_SECRET"));
    expect(fatal).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("GIFT_CARD_SECRET");
    expect(warnings[0]).toContain("BETTER_AUTH_SECRET");
    for (const name of ["WEBHOOK_SECRET", "CAMPAIGN_SECRET"]) {
      expect(checkEnv(without(name)).warnings.join(" ")).toContain(name);
    }
  });

  it("warns that a missing CRON_SECRET leaves the queue undrainable", () => {
    const { fatal, warnings } = checkEnv(without("CRON_SECRET"));
    expect(fatal).toEqual([]);
    expect(warnings.join(" ")).toMatch(/CRON_SECRET/);
  });

  /**
   * The webhook refuses everything without its secret, which is the right default and completely
   * silent: the deployment looks healthy while every bounce and complaint is thrown away and the
   * store keeps mailing addresses that no longer exist. Only Resend's own dashboard would say so.
   */
  it("warns that a missing RESEND_WEBHOOK_SECRET means bounces are discarded", () => {
    const { fatal, warnings } = checkEnv(without("RESEND_WEBHOOK_SECRET"));
    expect(fatal).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("RESEND_WEBHOOK_SECRET");
    expect(warnings[0]).toMatch(/bounce/i);
  });

  it("warns when the s3 driver has nowhere to put or serve files", () => {
    const warnings = checkEnv(without("S3_BUCKET", "S3_PUBLIC_URL")).warnings.join(" ");
    expect(warnings).toContain("S3_PUBLIC_URL");
    expect(warnings).toContain("S3_BUCKET");
    // production defaults to s3; a deployment that says "local" is not asked for a bucket
    expect(checkEnv({ ...without("S3_BUCKET", "S3_PUBLIC_URL"), STORAGE_DRIVER: "local" }).warnings).toEqual([]);
    // and a development machine that opts into s3 is asked all the same
    expect(checkEnv({ NODE_ENV: "development", STORAGE_DRIVER: "s3" }).warnings.join(" ")).toContain("S3_BUCKET");
  });

  it("asks nothing of development beyond what it can fall back to", () => {
    const { fatal } = checkEnv({ NODE_ENV: "development" });
    expect(fatal).toEqual([]);
  });
});

describe("seedRefusalReason", () => {
  it("lets the local database through", () => {
    expect(seedRefusalReason({ DATABASE_URL: "postgresql://postgres@127.0.0.1:5433/postgres" })).toBeNull();
    expect(seedRefusalReason({ DATABASE_URL: "postgresql://postgres:postgres@localhost:54322/postgres" })).toBeNull();
    // the seed reads DIRECT_URL first, so that is the connection it must judge
    expect(seedRefusalReason({ DIRECT_URL: "postgresql://postgres@127.0.0.1:5433/postgres", DATABASE_URL: "postgresql://u@db.example.com:5432/app" })).toBeNull();
  });

  it("refuses a database that is not on this machine, naming the host", () => {
    const reason = seedRefusalReason({ DATABASE_URL: "postgresql://u:p@db.abcdefg.supabase.co:5432/postgres" });
    expect(reason).toContain("db.abcdefg.supabase.co");
    expect(reason).toContain("ALLOW_PRODUCTION_SEED");
  });

  it("refuses production even on localhost", () => {
    expect(seedRefusalReason({ NODE_ENV: "production", DATABASE_URL: "postgresql://postgres@127.0.0.1:5433/postgres" })).toContain("production");
  });

  it("refuses a connection string it cannot read", () => {
    expect(seedRefusalReason({})).not.toBeNull();
    expect(seedRefusalReason({ DATABASE_URL: "not a url" })).not.toBeNull();
  });

  it("stands aside when the operator insists", () => {
    expect(seedRefusalReason({ NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@db.example.com:5432/app", ALLOW_PRODUCTION_SEED: "1" })).toBeNull();
  });
});

describe("register", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** A production deployment that was told none of the four things it cannot guess. */
  const brokenProduction = () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VITEST", "");
    vi.stubEnv("NEXT_PHASE", "");
    for (const name of ["DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "ROOT_DOMAIN", "NEXT_PUBLIC_ROOT_DOMAIN"]) vi.stubEnv(name, "");
  };

  it("refuses to start a server that would silently be wrong", async () => {
    brokenProduction();
    await expect(register()).rejects.toThrow(/ROOT_DOMAIN/);
    // every problem is named, not just the first one to be noticed
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toContain("BETTER_AUTH_SECRET");
  });

  /**
   * Belt and braces only: this Next returns from `registerInstrumentation` before reading the hook
   * when NEXT_PHASE is phase-production-build, so a build never reaches `register()` at all. The
   * branch stays because the guard is cheap and the phase is real; the case pins what it does if it
   * ever is reached, not a claim that a build reports anything.
   */
  it("would only report, never throw, if a build ever ran the hook", async () => {
    brokenProduction();
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await expect(register()).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it("only reports under the test runner", async () => {
    brokenProduction();
    vi.stubEnv("VITEST", "true");
    await expect(register()).resolves.toBeUndefined();
  });

  it("says nothing at all outside the node runtime", async () => {
    brokenProduction();
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await expect(register()).resolves.toBeUndefined();
    expect(console.error).not.toHaveBeenCalled();
  });
});
