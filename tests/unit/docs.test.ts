import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The documents, checked against the tree rather than against a reviewer's memory.
 *
 * Every case here exists because the corresponding sentence was wrong for months and nothing could
 * tell: the README pointed at port 3000 and at a storefront path deleted in Phase 0, DEPLOY.md and
 * .env.example both claimed Vercel sets TRUSTED_PROXY_HEADERS (it sets no such variable — the code
 * detects Vercel itself), GIFT_CARD_SECRET was read by the gift card module and named in neither
 * file, and docs/PLAN.md named tests/e2e/error-pages.spec.ts — a file whose real name starts with
 * `alone-`, the prefix playwright.config.ts matches to give that spec the dev server to itself.
 * Prose cannot be typechecked, so these are the four shapes that can be.
 *
 * The env case is the one that matters beyond this wave. docs/DEPLOY.md opens by promising that
 * "every variable below is one the code reads"; the env scan turns that promise into something
 * enforced, so the next variable somebody adds to src fails here until it is documented. Its limits
 * are stated where the promise is: it sees a literal `process.env.NAME` under src/ and nothing else
 * — not a dynamic `process.env[name]`, not prisma/, scripts/ or the config files.
 */

const ROOT = path.resolve(__dirname, "../..");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

const README = read("README.md");
const DEPLOY = read("docs/DEPLOY.md");
const ENV_EXAMPLE = read(".env.example");
const PLAN = read("docs/PLAN.md");

describe("README", () => {
  /**
   * package.json's dev script is `next dev --port 3210` and .env.example pins ROOT_DOMAIN to
   * localhost:3210. A README that says 3000 sends a new reader to whatever else is on that port.
   */
  it("names no localhost:3000 anywhere", () => {
    expect(README).not.toContain("localhost:3000");
  });

  /**
   * The Structure block is the map somebody reads before opening anything, so a path in it that no
   * longer exists is worse than no map. It named src/app/(storefront)/s/[store] until Phase 6;
   * src/proxy.ts has rewritten into /sf/{mode}/{key} since Phase 0.
   */
  it("names only src/app paths that exist on disk", () => {
    const named = [...README.matchAll(/src\/app[\w()[\]{}/.-]*/g)].map((m) => m[0]);
    expect(named.length, "the Structure block should name some src/app paths").toBeGreaterThan(0);
    for (const relative of named) {
      // a trailing comma or full stop can ride along on the match; paths themselves never end in one
      const cleaned = relative.replace(/[.,]+$/, "");
      expect(existsSync(path.join(ROOT, cleaned)), `README names ${cleaned}, which is not on disk`).toBe(true);
    }
  });
});

describe("Playwright specs the documents name", () => {
  const DOCUMENTS: [name: string, text: string][] = [
    ["README.md", README],
    ["docs/DEPLOY.md", DEPLOY],
    ["docs/PLAN.md", PLAN],
    [".env.example", ENV_EXAMPLE],
  ];

  /**
   * A spec path in prose is a claim about a file, and a renamed spec leaves the claim behind: PLAN.md
   * named tests/e2e/error-pages.spec.ts for a run after the file had been renamed to
   * alone-error-pages.spec.ts. The prefix is the whole point of the rename — playwright.config.ts
   * matches /alone-.*\.spec\.ts/ into the serial chrome-alone project, because that spec writes
   * throwing routes into src/app and a full reload would wreck whatever a parallel worker is doing —
   * so the stale name also pointed a reader at the wrong way to run it.
   */
  it.each(DOCUMENTS)("%s names only e2e specs that exist on disk", (_name, text) => {
    for (const relative of new Set([...text.matchAll(/tests\/e2e\/[\w.-]+\.spec\.ts/g)].map((m) => m[0]))) {
      expect(existsSync(path.join(ROOT, relative)), `${_name} names ${relative}, which is not on disk`).toBe(true);
    }
  });

  /** The regex above is worthless if the documents stopped naming specs; this is what proves it ran. */
  it("finds the specs it is meant to be checking", () => {
    const named = new Set([...PLAN.matchAll(/tests\/e2e\/[\w.-]+\.spec\.ts/g)].map((m) => m[0]));
    expect(named.size, "docs/PLAN.md should name several e2e specs").toBeGreaterThan(5);
    expect(named.has("tests/e2e/alone-error-pages.spec.ts")).toBe(true);
  });
});

/** Every TypeScript file under tests/e2e, as [path relative to the repo, text]. */
function e2eFiles(): [name: string, text: string][] {
  const dir = path.join(ROOT, "tests/e2e");
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => [`tests/e2e/${entry}`, readFileSync(path.join(dir, entry), "utf8")]);
}

/**
 * The e2e suite's own hygiene, checked the same way as the documents: by reading the files.
 *
 * Both cases are about a run leaving the checkout worse than it found it. `.data/mail` is written by
 * the file email transport and pruned by nothing, so a spec that mails in bulk and never sweeps grows
 * it for ever — it stood at 6,049 files and 56 MB when these cases were written — and buries real
 * development mail, because /dev/mail lists the hundred newest of however many there are. And a
 * Playwright case that skips itself reports green, so a precondition asserted with `test.skip` is a
 * test that quietly stops running the day the precondition stops holding.
 */
describe("the e2e suite", () => {
  /**
   * The literal path, which is how a spec names the directory in its own prose and in
   * `path.join(process.cwd(), ".data/mail")`.
   *
   * Known blind spot, stated rather than discovered: three specs build the path as
   * `path.join(process.cwd(), ".data", "mail")` and never write ".data/mail" in one piece —
   * checkout-manual, customer-accounts and orders-drafts. They read the directory and do not sweep
   * it, and they were outside this item's brief; widening the pattern to `/\.data["\s,]+mail/` is
   * what to do the moment they get their `sweepDevMail` call.
   */
  const NAMES_MAIL_DIR = ".data/mail";

  it("sweeps .data/mail in every spec that reads it", () => {
    // the call, not the import: an orphaned `import { sweepDevMail }` left behind by a deleted
    // afterAll would satisfy the bare name and go on reporting green. Same reason the skip case
    // below matches `test.skip(` rather than `test.skip`.
    const unswept = e2eFiles()
      .filter(([, text]) => text.includes(NAMES_MAIL_DIR) && !text.includes("sweepDevMail("))
      .map(([name]) => name);
    expect(unswept, "these specs read .data/mail and never call sweepDevMail(startedAt, isOurs) in test.afterAll").toEqual([]);
  });

  /** The case above is worthless if no spec reads the directory any more; this is what proves it ran. */
  it("finds the specs it is meant to be checking", () => {
    const readers = e2eFiles().filter(([, text]) => text.includes(NAMES_MAIL_DIR));
    expect(readers.length, "some e2e specs should be reading .data/mail").toBeGreaterThan(5);
    expect(readers.map(([name]) => name)).toContain("tests/e2e/verify-email.spec.ts");
  });

  /**
   * A skipped case is a green case. The one this closes read `test.skip(Boolean(before), …)` in
   * settings-policies.spec.ts, where `before` is a policy row the spec could simply delete first:
   * make the precondition rather than testing it, and the case runs on every run.
   */
  it("skips no case", () => {
    const skipped = e2eFiles()
      .filter(([, text]) => text.includes("test.skip("))
      .map(([name]) => name);
    expect(skipped, "a skipped Playwright case reports green: make the precondition true instead").toEqual([]);
  });
});

/**
 * Appendix V's Wave B list against Appendix W, which is the one bookkeeping in this file nobody can
 * see by reading either appendix alone.
 *
 * Wave B built fifteen of the twenty items Appendix V postponed and left five. Three ways that goes
 * wrong silently: an entry the wave built stays in Appendix V reading as though it still waits, so
 * the next wave re-plans work that exists; an item is struck there and never described anywhere, so
 * the reason behind a decision is lost; or a count is left over from before — Appendix V closed with
 * "The twenty Wave B items above" for exactly as long as it took somebody to notice. Prose cannot be
 * typechecked, so the list itself is.
 */
describe("Appendix V's Wave B list and Appendix W", () => {
  /** The fifteen Appendix V entries wave B built, by the id each is written under. */
  const BUILT = [
    "unemitted-webhook-topics",
    "webhook-subscription-fine-print",
    "api-surface-gaps",
    "cart-merge-on-login",
    "review-customer-cannot-edit",
    "blog-comments",
    "campaign-market-pricing-in-email",
    "review-staff-email-digest",
    "markets-vs-shipping-zone-drift",
    "metafield-value-editors",
    "theme-templates-not-editable",
    "review-publish-cache-tag",
    "draft-order-inventory-hold",
    "order-edit-shipping-lines",
    "fulfillment-scheduling-and-routing",
  ];

  /** The five it did not, each of which must still read as a postponement with a reason. */
  const STILL_WAITING = [
    "webhook-dns-rebind",
    "order-edit-no-auto-charge",
    "sitemap-pagination",
    "menu-metaobject-link",
    "appendix-a-unverified",
  ];

  // both documents are wrapped at about a hundred columns, so every phrase looked for below can fall
  // across a line break: compare against the text with its own wrapping collapsed, never the raw file
  const unwrapped = (text: string) => text.replace(/\s+/g, " ").trim();

  const waveB = PLAN.slice(PLAN.indexOf("### Wave B — postponed"), PLAN.indexOf("**Two items were refuted**"));
  const appendixW = unwrapped(PLAN.slice(PLAN.indexOf("## Appendix W —")));

  /** The one paragraph in Appendix V's Wave B list that is written under this id, unwrapped. */
  const entry = (id: string) => {
    const paragraphs = waveB.split("\n\n").filter((p) => p.startsWith(`**\`${id}\`**`));
    expect(paragraphs.length, `Appendix V's Wave B list should hold exactly one entry for ${id}`).toBe(1);
    return unwrapped(paragraphs[0]);
  };

  it("has both appendices, and twenty entries in the Wave B list", () => {
    expect(appendixW, "docs/PLAN.md has no Appendix W").not.toBe("");
    expect(waveB.length, "docs/PLAN.md has no Appendix V Wave B list").toBeGreaterThan(1000);
    expect(BUILT.length + STILL_WAITING.length).toBe(20);
    for (const id of [...BUILT, ...STILL_WAITING]) entry(id);
  });

  it.each(BUILT)("%s is struck in Appendix V and described in Appendix W", (id) => {
    const text = entry(id);
    expect(text, `Appendix V still reads ${id} as postponed`).toContain("~~");
    expect(text, `Appendix V's ${id} entry does not point at Appendix W`).toContain("built in wave B, see Appendix W");
    expect(appendixW, `Appendix W never names ${id}`).toContain(`\`${id}\``);
  });

  it.each(STILL_WAITING)("%s still waits, with the reason", (id) => {
    const text = entry(id);
    expect(text, `${id} is in the deferred list but reads as built`).not.toContain("built in wave B");
    expect(text, `${id} does not say why it still waits after wave B`).toContain("Still waiting after wave B");
  });

  /**
   * The count in the closing known-gaps list, which is the sentence the whole reconciliation is
   * measured against: it said twenty while fifteen of them were built.
   */
  it("does not still claim twenty Wave B items wait", () => {
    expect(PLAN).not.toContain("twenty Wave B items");
  });
});

describe("TRUSTED_PROXY_HEADERS", () => {
  /**
   * src/server/api/rate-limit.ts is the single reference to the name in src: trustsForwardingHeaders()
   * returns true on process.env.VERCEL, and otherwise only for an explicit "1"/"true". So the outcome
   * on Vercel is right and the claim is wrong — and it is wrong in the direction that hurts, because
   * a self-hoster who reads it leaves every anonymous caller sharing one rate window.
   */
  const claimsVercelSetsIt = (text: string) =>
    /vercel[^.\n]*\bsets\b[^.\n]*(TRUSTED_PROXY_HEADERS|the third)|TRUSTED_PROXY_HEADERS[^.\n]*\bset\b[^.\n]*\bon Vercel\b|\bSet automatically on Vercel\b/i.test(text);

  it("is not described as something Vercel sets, in either file", () => {
    expect(claimsVercelSetsIt(DEPLOY), "docs/DEPLOY.md claims Vercel sets TRUSTED_PROXY_HEADERS").toBe(false);
    expect(claimsVercelSetsIt(ENV_EXAMPLE), ".env.example claims Vercel sets TRUSTED_PROXY_HEADERS").toBe(false);
  });

  it("is still documented in both files", () => {
    expect(DEPLOY).toContain("TRUSTED_PROXY_HEADERS");
    expect(ENV_EXAMPLE).toContain("TRUSTED_PROXY_HEADERS");
  });
});

/**
 * Names the deployment never sets by hand, and so has nothing to document.
 *
 * Kept short and justified on purpose: an allowlist is how this test stops working, so each entry
 * has to be a name the platform or the runner owns rather than one somebody forgot to write down.
 */
const NOT_CONFIGURATION = new Set([
  // Node's own, set by the runtime and by every script that runs the app
  "NODE_ENV",
  // set by Vercel's build and runtime; the app reads it to detect the platform
  "VERCEL",
  // operator-set, and deliberately documented in DEPLOY.md's table rather than in .env.example:
  // VERCEL_API_TOKEN is a token somebody creates and pastes in (src/server/modules/domains/vercel.ts
  // sends it as a bearer), and all three are only ever set by a deployment that lets merchants
  // connect their own domains. A local checkout adds no merchant domains, so it sets none of them.
  "VERCEL_API_TOKEN",
  "VERCEL_PROJECT_ID",
  "VERCEL_TEAM_ID",
  // set by Next itself: the build phase and which runtime a module is executing in
  "NEXT_PHASE",
  "NEXT_RUNTIME",
  // set by Vitest, read only to keep the instrumentation hook from throwing under the runner
  "VITEST",
  // optional, defaulted in code, and documented in DEPLOY.md's table rather than in .env.example,
  // because a local checkout has no reason to set an A record for merchants
  "PLATFORM_IP",
  // not ours at all: it appears inside a code sample this app SHOWS a merchant for verifying our
  // webhook signature in THEIR receiver (settings/webhooks/[id]/page.tsx)
  "SHOPCRAFT_WEBHOOK_SECRET",
]);

/** Every `process.env.NAME` the app source reads, in file order, deduplicated. */
function envNamesReadBySrc(): Set<string> {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        // generated Prisma client is not our source and reads its own variables
        if (entry !== "generated") walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      for (const match of readFileSync(full, "utf8").matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
        found.add(match[1]);
      }
    }
  };
  walk(path.join(ROOT, "src"));
  return found;
}

/** The names .env.example declares, by its own `NAME=` convention. */
function envNamesDeclared(): Set<string> {
  return new Set([...ENV_EXAMPLE.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((m) => m[1]));
}

describe("environment variables are documented", () => {
  it("declares in .env.example every process.env name src reads", () => {
    const declared = envNamesDeclared();
    const undocumented = [...envNamesReadBySrc()].filter((name) => !NOT_CONFIGURATION.has(name) && !declared.has(name)).sort();
    expect(undocumented, "add these to .env.example (and to docs/DEPLOY.md if production needs them)").toEqual([]);
  });

  /**
   * The wave's own four, spelled out rather than left to the scan: two of them (ALLOW_PRODUCTION_SEED
   * and AUTH_RATE_LIMIT) are read through a passed-in env record instead of `process.env.NAME`, so
   * the scan above cannot see them and only this case would notice them going missing.
   */
  it("names the variables this wave introduced", () => {
    const declared = envNamesDeclared();
    for (const name of ["RESEND_WEBHOOK_SECRET", "EMAIL_FROM_MARKETING", "GIFT_CARD_SECRET", "PLATFORM_SIGNUP_MODE", "AUTH_RATE_LIMIT", "ALLOW_PRODUCTION_SEED"]) {
      expect(declared.has(name), `.env.example does not declare ${name}`).toBe(true);
    }
  });

  /** The production table is the other half of the promise: a secret with no row is a secret nobody sets. */
  it("gives the production secrets a row in docs/DEPLOY.md", () => {
    for (const name of ["GIFT_CARD_SECRET", "RESEND_WEBHOOK_SECRET", "EMAIL_FROM_MARKETING", "CAMPAIGN_SECRET", "WEBHOOK_SECRET", "CRON_SECRET"]) {
      expect(DEPLOY).toContain(name);
    }
  });
});
