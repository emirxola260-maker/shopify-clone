import { defineConfig, devices } from "@playwright/test";
import { APP_URL } from "./tests/e2e/urls";

/**
 * E2E runs against the dev server at ROOT_DOMAIN from .env.local (started separately or via webServer).
 * Uses the locally installed Google Chrome (channel "chrome"), so no browser download is needed.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  // the dev server compiles routes on demand: more parallel browsers only make every request slower
  workers: 3,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: APP_URL,
    channel: "chrome",
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome" }, testIgnore: /settings-.*\.spec\.ts/ },
    // settings specs change store-wide settings of the shared demo store (required checkout fields,
    // marketing sign-up, tax rates…): they run after the specs that buy from it, never alongside them
    { name: "chrome-settings", use: { ...devices["Desktop Chrome"], channel: "chrome" }, testMatch: /settings-.*\.spec\.ts/, dependencies: ["chrome"] },
  ],
  webServer: {
    command: "pnpm dev",
    url: `${APP_URL}/login`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
