import { defineConfig } from "vitest/config";
import { config as loadDotenv } from "dotenv";
import path from "node:path";

loadDotenv({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts", "src/**/*.test.ts"],
    environment: "node",
    // integration tests share one database; run files one at a time
    fileParallelism: false,
    testTimeout: 30_000,
    // unit tests assert host parsing against a fixed domain, whatever port the local dev server uses.
    // TRUSTED_PROXY_HEADERS stands in for the platform proxy so `anonKey` keeps giving each case in
    // the API suite its own rate window; the unit test stubs it off to assert the untrusted case.
    env: { ROOT_DOMAIN: "localhost:3000", NEXT_PUBLIC_ROOT_DOMAIN: "localhost:3000", TRUSTED_PROXY_HEADERS: "1" },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // Next resolves these inside the app; outside Next they are no-ops for tests
      "server-only": path.resolve(__dirname, "tests/support/empty.ts"),
    },
  },
});
