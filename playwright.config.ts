import { defineConfig, devices } from "@playwright/test";
import { APP_URL } from "./tests/e2e/urls";

/**
 * E2E runs against the dev server at ROOT_DOMAIN from .env.local (started separately or via webServer).
 * Uses the locally installed Google Chrome (channel "chrome"), so no browser download is needed.
 */
export default defineConfig({
  testDir: "tests/e2e",
  // the dev server compiles routes on demand, so a cold route can hold a step up for a while
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  // the dev server compiles routes on demand: more parallel browsers only make every request slower,
  // and a third one pushed server actions and their refreshes past the timeouts
  workers: 2,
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
    { name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome" }, testIgnore: /(settings|exclusive)-.*\.spec\.ts/ },
    // settings specs change store-wide settings of the shared demo store (required checkout fields,
    // marketing sign-up, tax rates…): they run after the specs that buy from it, never alongside them
    { name: "chrome-settings", use: { ...devices["Desktop Chrome"], channel: "chrome" }, testMatch: /settings-.*\.spec\.ts/, dependencies: ["chrome"] },
    // settings that stop every other suite from working while they are on (e.g. accounts required
    // to check out) are tested last, one file at a time
    { name: "chrome-exclusive", use: { ...devices["Desktop Chrome"], channel: "chrome" }, testMatch: /exclusive-.*\.spec\.ts/, dependencies: ["chrome-settings"], fullyParallel: false },
  ],
  webServer: {
    command: "pnpm dev",
    url: `${APP_URL}/login`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
