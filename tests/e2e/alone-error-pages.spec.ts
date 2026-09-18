import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * The two screens nobody designs until the day they are needed: the 404 for a URL that matches no
 * route at all, and the boundary a thrown render error falls into.
 *
 * Both are file conventions, so both are proved against the running dev server rather than by unit
 * test — the only thing that can tell us `global-not-found.tsx` is wired up is a request that
 * matches nothing, and the only thing that can tell us `(platform)/error.tsx` is a *boundary*
 * rather than a page is a component that actually throws inside it.
 *
 * That component is written by this spec and deleted again in `afterAll`. The product ships no
 * crash switch, not even one gated on NODE_ENV: a route whose whole job is to throw is a liability
 * that outlives the reason it was added, and the dev server recompiles a new file in src/app in
 * about a second, which is cheap enough to pay per run.
 */

const FRAMEWORK_404 = "404: This page could not be found.";

/** Both root layouts get their own probe, because each route group carries its own error.tsx. */
const PROBES = {
  admin: { dir: path.join(process.cwd(), "src/app/(platform)/e2e-error-probe"), url: "/e2e-error-probe" },
  storefront: { dir: path.join(process.cwd(), "src/app/(storefront)/e2e-error-probe-shop"), url: "/e2e-error-probe-shop" },
};

/**
 * Fails the first render for a given `?once=` key and succeeds afterwards. A route that threw every
 * time could not tell us anything about the recovery button: `retry()` re-fetches and re-renders
 * the boundary's children (which is what this proves), while `reset()` — the prop this Next does
 * *not* pass — would only clear the boundary's own state and show the same failure straight back.
 *
 * `connection()` inside the project's `suspended()` wrapper is what keeps it dynamic per request;
 * prerendered, it would throw once at compile time and never again. The props are typed by hand
 * rather than with `PageProps<…>` so that a copy left behind by a killed run cannot fail `tsc`.
 */
const probeSource = `import { connection } from "next/server";
import { suspended } from "@/components/suspended";

const rendersByKey = new Map<string, number>();

export default suspended(async function ErrorBoundaryProbe({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const sp = await searchParams;
  const key = typeof sp.once === "string" ? sp.once : "default";
  const render = (rendersByKey.get(key) ?? 0) + 1;
  rendersByKey.set(key, render);
  if (render === 1) throw new Error(\`e2e error-boundary probe: deliberate first-render failure (\${key})\`);
  return <p>probe recovered on render {render}</p>;
});
`;

async function installProbe(dir: string) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "page.tsx"), probeSource, "utf8");
}

/**
 * A freshly written route is not in the dev server's manifest yet, and until it is, the request
 * lands on the global 404 — which is a precise readiness signal, so we poll on it rather than sleep
 * a guessed amount.
 */
async function openProbe(page: Page, url: string) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await page.goto(url);
    if (response && response.status() !== 404) return;
    await page.waitForTimeout(1000);
  }
  throw new Error(`the dev server never compiled the probe route at ${url}`);
}

const uniqueKey = () => `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

test("an unmatched platform URL answers 404 with this app's own page", async ({ page }) => {
  const response = await page.goto("/definitely-not-a-page");

  // the status is the half that SEO and uptime checks read, and it must survive the custom page
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: /go to your stores/i })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(FRAMEWORK_404);
  await expect(page).toHaveTitle(/page not found/i);
});

test.describe("a thrown render error stops at this app's boundary, not the framework's", () => {
  test.beforeAll(async () => {
    await installProbe(PROBES.admin.dir);
    await installProbe(PROBES.storefront.dir);
  });

  test.afterAll(async () => {
    await rm(PROBES.admin.dir, { recursive: true, force: true });
    await rm(PROBES.storefront.dir, { recursive: true, force: true });
  });

  test("the admin boundary shows the digest, and Try again recovers", async ({ page }, testInfo) => {
    // the first render for this key throws; compiling the route burns a different key
    await openProbe(page, `${PROBES.admin.url}?once=warm-up`);
    await page.goto(`${PROBES.admin.url}?once=${uniqueKey()}`);

    await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(FRAMEWORK_404);

    // the digest is the merchant's only handle onto the server log, so it has to be on the screen
    const digest = page.getByTestId("error-digest");
    await expect(digest).toBeVisible();
    await expect(digest).not.toHaveText("unavailable");
    await page.screenshot({ path: testInfo.outputPath("admin-boundary.png"), fullPage: true });

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("probe recovered on render 2")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeHidden();
  });

  test("the storefront boundary speaks to the shopper, and Try again recovers", async ({ page }, testInfo) => {
    await openProbe(page, `${PROBES.storefront.url}?once=warm-up`);
    await page.goto(`${PROBES.storefront.url}?once=${uniqueKey()}`);

    await expect(page.getByRole("heading", { name: "Sorry, something went wrong." })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(FRAMEWORK_404);
    // nothing on this page may suggest the shopper's money moved
    await expect(page.getByText(/nothing was charged/i)).toBeVisible();

    const digest = page.getByTestId("error-digest");
    await expect(digest).toBeVisible();
    await expect(digest).not.toHaveText("unavailable");
    await page.screenshot({ path: testInfo.outputPath("storefront-boundary.png"), fullPage: true });

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("probe recovered on render 2")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sorry, something went wrong." })).toBeHidden();
  });
});
