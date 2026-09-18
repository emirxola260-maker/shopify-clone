/**
 * Repair the storage URLs frozen into the database when STORAGE_DRIVER (or S3_PUBLIC_URL) changes.
 *
 *   Dry run (the default — prints, writes nothing):
 *     pnpm exec tsx scripts/rewrite-media-urls.ts
 *   Apply:
 *     pnpm exec tsx scripts/rewrite-media-urls.ts --apply
 *   Options: --store=<storeId>  one store only (default: every store)
 *            --batch=<n>        rows per transaction (default 200)
 *            --examples=<n>     before/after lines to print (default 6)
 *            --to-local         allow --apply while the driver resolves to "local" (see SAFETY)
 *
 * THIS SCRIPT MOVES NO BYTES. It rewrites strings and nothing else. The objects themselves still
 * sit wherever the old driver put them — under `.data/uploads` for the local driver — so a flip from
 * `local` to `s3` is two steps, and doing only this one turns a 404 at `/api/files/<key>` into a 404
 * at `<S3_PUBLIC_URL>/<key>`. Upload every object under `.data/uploads` to the bucket first (or
 * immediately after), keeping the `stores/<storeId>/<file>` key layout exactly — the dry run prints
 * the keys it will write, so it is also the list of objects that must exist. The same holds for a
 * move between two buckets: copy the objects across, then run this.
 *
 * WHY. `publicUrl()` is called once per file, at upload time, and its answer is copied into
 * `MediaFile.url` (src/app/api/upload/route.ts). Nothing ever recomputes it. Flip the driver from
 * `local` to `s3` and every row still says `/api/files/<key>` — a route the s3 driver does not serve
 * — so every image in the store 404s. `MediaFile.storageKey` is the key itself, so the repair is
 * exact: recompute `publicUrl(storageKey)` for the driver that is configured *now*.
 *
 * WHAT IT REACHES. Three shapes, proved by a column-by-column scan of the dev database plus the code
 * that writes them:
 *   - `MediaFile.url`          — the source of truth; repaired from `storageKey`.
 *   - `LineItem.imageUrl`      — the thumbnail an order line copies at checkout
 *                                (src/server/modules/checkout/context.ts → orders/place.ts).
 *   - the theme documents      — `Theme.settingsData` / `draftSettings`,
 *                                `ThemeTemplate.sectionsJson` / `draftJson`,
 *                                `ThemeSectionGroup.json` / `draftJson`. An `image` setting (the
 *                                logo, the favicon, a section's picture) is stored as a bare URL
 *                                string by src/components/admin/settings-form.tsx.
 * Everything else that points at a file points at it by id (`Collection.imageFileId`,
 * `Article.imageFileId`, `Store.socialImageFileId`, `file_reference` metafields), so it follows
 * `MediaFile.url` on its own and needs nothing here.
 *
 * WHAT IT DOES NOT REACH, on purpose:
 *   - merchant-authored HTML — `Page.body`, `Article.body`, `ShopPolicy.body`, `Campaign.bodyHtml`,
 *     product descriptions. `sanitizeRichText` allows `<img src>`, but the admin's editor has no
 *     image node (@tiptap/starter-kit ships none), so only a hand-written Admin API call could put a
 *     storage URL there. None exist in the dev database. Rewriting inside prose is a different,
 *     riskier operation than replacing a whole value, and this script never does it.
 *   - anything a person typed by hand: `MenuItem.url`, a `url`-type metafield,
 *     `FulfillmentTrackingInfo.url`.
 *   - audit records that are meant to say what was true at the time: `Event.arguments`,
 *     `Job.payload`, `StripeWebhookEvent.payload`, `WebhookDelivery.payload`, `StorefrontEvent.data`,
 *     `Cart.pricingSnapshot`, `Order.customAttributes`.
 *   - email already delivered. Notification bodies are rendered at send time and not stored, so old
 *     mail keeps the dead URL and nothing can change that.
 *
 * SAFETY. Dry run unless `--apply`. It refuses to run when the s3 driver has no public base, and
 * refuses to `--apply` when the driver resolves to `local` unless `--to-local` says so — the CLI
 * loads this repo's `.env.local`, which pins `STORAGE_DRIVER=local`, and dotenv does not override an
 * exported variable, so an operator who exports only `DATABASE_URL` would otherwise rewrite a
 * production database's urls back to `/api/files/...` in one command. Every flag is strict: an
 * option with no value where one is needed, a value where none is allowed, or a batch size that is
 * not a number is an error rather than a silent default, because each of those turns a narrow
 * intention into a platform-wide write. It rewrites a `MediaFile` row only when the stored url
 * actually names that row's own `storageKey` (so an imported or hand-edited url is counted and left
 * alone), never touches a row with no storageKey, only ever replaces a whole value, works in batches
 * inside transactions, and is idempotent — a second `--apply` run reports zero changes.
 */
import type { Prisma } from "../src/generated/prisma/client";
import { LOCAL_PUBLIC_BASE, publicBase, publicUrl, storageDriver } from "../src/server/storage";

type Db = (typeof import("../src/server/db"))["db"];

export type RewriteOptions = {
  /** false (the default) reads and reports; true writes. */
  apply?: boolean;
  /** rows per read and per transaction */
  batchSize?: number;
  /** how many before/after pairs to keep in the report */
  maxExamples?: number;
  /** limit the repair to one store; null (the default) is every store */
  storeId?: string | null;
};

export type RewriteExample = { target: string; id: string; before: string; after: string };
export type RewriteTargetCount = { target: string; scanned: number; changed: number; urls: number };

export type RewriteReport = {
  driver: "local" | "s3";
  publicBase: string;
  apply: boolean;
  storeId: string | null;
  /** rows read, across every target */
  scanned: number;
  /** column values written (or, in a dry run, that would be) */
  changed: number;
  /** individual URL strings replaced; more than `changed` when one JSON document held several */
  urls: number;
  /** MediaFile rows whose url does not name their own storageKey, left untouched */
  unrelated: number;
  /**
   * Derived values (an order line's thumbnail, a theme document's image setting) that still look
   * like one of this platform's storage objects — the key layout is always `stores/<id>/<file>` —
   * but sit under no base this run could learn. The bases come from `MediaFile` rows that still
   * exist, so this is how an order line whose media file was deleted before an earlier bucket move
   * gets counted instead of silently skipped: "0 to change" and "I did not recognise these" are
   * different answers, and only one of them wants a human.
   */
  unmatched: number;
  byTarget: RewriteTargetCount[];
  examples: RewriteExample[];
};

const DEFAULT_BATCH = 200;
const MAX_BATCH = 1000;

/** `/api/files/<key>` and `<base>/<key>` both carry the key; this turns one back into a URL for today's driver. */
type Matcher = (value: string) => string | null;

function matcherFor(bases: Iterable<string>): Matcher {
  // longest first, so a base that is a prefix of another never wins
  const sorted = [...new Set(bases)].filter((b) => b.length > 1).sort((a, b) => b.length - a.length);
  return (value) => {
    for (const base of sorted) {
      if (!value.startsWith(`${base}/`)) continue;
      const key = value.slice(base.length + 1);
      // a key is a path, never a query, a fragment or prose
      if (!key || /[\s?#]/.test(key)) return null;
      const next = publicUrl(key);
      return next === value ? null : next;
    }
    return null;
  };
}

/**
 * Every key this app mints is `stores/<storeId>/<file>` (src/server/storage.ts `storageKeyFor`), so
 * a value ending in that shape is one of ours whatever prefix it carries. Used only to *count* what
 * was skipped — nothing is rewritten on this evidence, because the key's base is exactly what is
 * unknown in that case.
 */
const STORAGE_SHAPED = /(^|\/)stores\/[^/\s?#]+\/[^/\s?#]+$/;

const unrepairedUnder = (base: string) => (value: string) => STORAGE_SHAPED.test(value) && !value.startsWith(`${base}/`);

/** A scanned document: the rewritten value, what changed in it, and what looked ours but matched nothing. */
type DocScan = { value: Prisma.InputJsonValue; urls: number; first: { before: string; after: string } | null; unmatched: number };

/** Replace every whole-string storage URL inside a JSON document, leaving the shape untouched. */
function scanDocument(document: Prisma.JsonValue | null, match: Matcher, unrepaired: (value: string) => boolean): DocScan | null {
  if (document === null || typeof document !== "object") return null;
  const found: { urls: number; unmatched: number; first: { before: string; after: string } | null } = { urls: 0, unmatched: 0, first: null };

  const walk = (value: Prisma.JsonValue): Prisma.JsonValue => {
    if (typeof value === "string") {
      const next = match(value);
      if (next === null) {
        if (unrepaired(value)) found.unmatched += 1;
        return value;
      }
      found.urls += 1;
      found.first ??= { before: value, after: next };
      return next;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      const out: Record<string, Prisma.JsonValue> = {};
      for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = walk(v);
      return out;
    }
    return value;
  };

  const value = walk(document);
  return { value: value as Prisma.InputJsonValue, urls: found.urls, first: found.first, unmatched: found.unmatched };
}

/** Keyset pagination over any table with a string id, so a long table is read in bounded pieces. */
async function* pages<T extends { id: string }>(read: (cursor: string | null, take: number) => Promise<T[]>, take: number) {
  let cursor: string | null = null;
  for (;;) {
    const rows = await read(cursor, take);
    if (rows.length === 0) return;
    cursor = rows[rows.length - 1].id;
    yield rows;
    if (rows.length < take) return;
  }
}

const at = (cursor: string | null): { cursor?: { id: string }; skip?: number } => (cursor ? { cursor: { id: cursor }, skip: 1 } : {});

/**
 * Recompute every stored storage URL for the driver that is configured now.
 * A plain function: it takes the client, touches no globals, and returns what it did.
 */
export async function rewriteMediaUrls(db: Db, options: RewriteOptions = {}): Promise<RewriteReport> {
  const apply = options.apply ?? false;
  const take = Math.max(1, Math.min(MAX_BATCH, options.batchSize ?? DEFAULT_BATCH));
  const maxExamples = Math.max(0, options.maxExamples ?? 6);
  const storeId = options.storeId ?? null;
  const driver = storageDriver();
  const base = publicBase();
  if (!base) throw new Error(`STORAGE_DRIVER=${driver} but S3_PUBLIC_URL is empty — set it before running this script, or every url would be rewritten to a bare path.`);

  const report: RewriteReport = { driver, publicBase: base, apply, storeId, scanned: 0, changed: 0, urls: 0, unrelated: 0, unmatched: 0, byTarget: [], examples: [] };
  const scope = storeId ? { storeId } : {};
  const unrepaired = unrepairedUnder(base);

  const counter = (target: string): RewriteTargetCount => {
    const entry = { target, scanned: 0, changed: 0, urls: 0 };
    report.byTarget.push(entry);
    return entry;
  };
  const note = (entry: RewriteTargetCount, id: string, before: string, after: string, urls = 1) => {
    entry.changed += 1;
    entry.urls += urls;
    report.changed += 1;
    report.urls += urls;
    if (report.examples.length < maxExamples) report.examples.push({ target: entry.target, id, before, after });
  };
  const flush = async (writes: Prisma.PrismaPromise<unknown>[]) => {
    if (apply && writes.length) await db.$transaction(writes);
  };

  // ── 1. MediaFile.url, the only row that carries its own key ──────────────────────────────────
  // Every base ever used is learned here, from the rows themselves, so a move between two buckets
  // is repaired as readily as the first flip away from the local driver.
  const bases = new Set<string>([LOCAL_PUBLIC_BASE, base]);
  const files = counter("MediaFile.url");
  for await (const rows of pages((cursor, n) => db.mediaFile.findMany({ where: scope, select: { id: true, url: true, storageKey: true }, orderBy: { id: "asc" }, take: n, ...at(cursor) }), take)) {
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of rows) {
      files.scanned += 1;
      report.scanned += 1;
      if (!row.storageKey) continue; // nothing authoritative to recompute from
      const names = row.url.endsWith(`/${row.storageKey}`);
      // a key is always `stores/<id>/<file>`; the slash keeps a one-segment key from teaching us a base of "https://cdn.example"
      if (names && row.storageKey.includes("/")) bases.add(row.url.slice(0, row.url.length - row.storageKey.length - 1));
      const want = publicUrl(row.storageKey);
      if (row.url === want) continue;
      if (!names) {
        report.unrelated += 1;
        continue;
      }
      note(files, row.id, row.url, want);
      writes.push(db.mediaFile.update({ where: { id: row.id }, data: { url: want } }));
    }
    await flush(writes);
  }

  const match = matcherFor(bases);

  // ── 2. LineItem.imageUrl, frozen at checkout ─────────────────────────────────────────────────
  const lines = counter("LineItem.imageUrl");
  for await (const rows of pages((cursor, n) => db.lineItem.findMany({ where: { ...scope, imageUrl: { not: null } }, select: { id: true, imageUrl: true }, orderBy: { id: "asc" }, take: n, ...at(cursor) }), take)) {
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of rows) {
      lines.scanned += 1;
      report.scanned += 1;
      const current = row.imageUrl;
      if (!current) continue;
      const next = match(current);
      if (next === null) {
        // a thumbnail whose media file was deleted before an earlier move: no base to learn it from
        if (unrepaired(current)) report.unmatched += 1;
        continue;
      }
      note(lines, row.id, current, next);
      writes.push(db.lineItem.update({ where: { id: row.id }, data: { imageUrl: next } }));
    }
    await flush(writes);
  }

  // ── 3. The theme documents, where an `image` setting is a bare URL string ────────────────────
  const themeSettings = counter("Theme.settingsData");
  const themeDraft = counter("Theme.draftSettings");
  for await (const rows of pages((cursor, n) => db.theme.findMany({ where: scope, select: { id: true, settingsData: true, draftSettings: true }, orderBy: { id: "asc" }, take: n, ...at(cursor) }), take)) {
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of rows) {
      themeSettings.scanned += 1;
      themeDraft.scanned += 1;
      report.scanned += 1;
      const data: Prisma.ThemeUpdateInput = {};
      const settings = scanDocument(row.settingsData, match, unrepaired);
      report.unmatched += settings?.unmatched ?? 0;
      if (settings?.first) {
        data.settingsData = settings.value;
        note(themeSettings, row.id, settings.first.before, settings.first.after, settings.urls);
      }
      const draft = scanDocument(row.draftSettings, match, unrepaired);
      report.unmatched += draft?.unmatched ?? 0;
      if (draft?.first) {
        data.draftSettings = draft.value;
        note(themeDraft, row.id, draft.first.before, draft.first.after, draft.urls);
      }
      if (settings?.first || draft?.first) writes.push(db.theme.update({ where: { id: row.id }, data }));
    }
    await flush(writes);
  }

  const templateSections = counter("ThemeTemplate.sectionsJson");
  const templateDraft = counter("ThemeTemplate.draftJson");
  for await (const rows of pages((cursor, n) => db.themeTemplate.findMany({ where: scope, select: { id: true, sectionsJson: true, draftJson: true }, orderBy: { id: "asc" }, take: n, ...at(cursor) }), take)) {
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of rows) {
      templateSections.scanned += 1;
      templateDraft.scanned += 1;
      report.scanned += 1;
      const data: Prisma.ThemeTemplateUpdateInput = {};
      const sections = scanDocument(row.sectionsJson, match, unrepaired);
      report.unmatched += sections?.unmatched ?? 0;
      if (sections?.first) {
        data.sectionsJson = sections.value;
        note(templateSections, row.id, sections.first.before, sections.first.after, sections.urls);
      }
      const draft = scanDocument(row.draftJson, match, unrepaired);
      report.unmatched += draft?.unmatched ?? 0;
      if (draft?.first) {
        data.draftJson = draft.value;
        note(templateDraft, row.id, draft.first.before, draft.first.after, draft.urls);
      }
      if (sections?.first || draft?.first) writes.push(db.themeTemplate.update({ where: { id: row.id }, data }));
    }
    await flush(writes);
  }

  const groupJson = counter("ThemeSectionGroup.json");
  const groupDraft = counter("ThemeSectionGroup.draftJson");
  for await (const rows of pages((cursor, n) => db.themeSectionGroup.findMany({ where: scope, select: { id: true, json: true, draftJson: true }, orderBy: { id: "asc" }, take: n, ...at(cursor) }), take)) {
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of rows) {
      groupJson.scanned += 1;
      groupDraft.scanned += 1;
      report.scanned += 1;
      const data: Prisma.ThemeSectionGroupUpdateInput = {};
      const json = scanDocument(row.json, match, unrepaired);
      report.unmatched += json?.unmatched ?? 0;
      if (json?.first) {
        data.json = json.value;
        note(groupJson, row.id, json.first.before, json.first.after, json.urls);
      }
      const draft = scanDocument(row.draftJson, match, unrepaired);
      report.unmatched += draft?.unmatched ?? 0;
      if (draft?.first) {
        data.draftJson = draft.value;
        note(groupDraft, row.id, draft.first.before, draft.first.after, draft.urls);
      }
      if (json?.first || draft?.first) writes.push(db.themeSectionGroup.update({ where: { id: row.id }, data }));
    }
    await flush(writes);
  }

  return report;
}

// ───────────────────────────── CLI: flags in, report out ─────────────────────────────

const USAGE = "Usage: tsx scripts/rewrite-media-urls.ts [--apply] [--to-local] [--store=<id>] [--batch=<n>] [--examples=<n>]";

/** Options that are on by being present; a value on one of them is a typo, not a setting. */
const SWITCHES = new Set(["apply", "to-local"]);
const VALUED = new Set(["store", "batch", "examples"]);

/**
 * Read the command line, or refuse it.
 *
 * Every ambiguity here is an error rather than a default, because each one widens what a single
 * command writes: `--store=` with nothing after it used to mean *every store*, `--apply=false` used
 * to mean apply, and `--batch=abc` used to mean 200. None of those is what the person typing them
 * meant, and all three of them land on a production database.
 */
export function parseCliOptions(argv: string[]): RewriteOptions {
  const given = new Map<string, string | null>();
  for (const arg of argv) {
    const m = /^--([a-z][a-z-]*)(?:=([\s\S]*))?$/.exec(arg);
    if (!m) throw new Error(`Not an option: ${arg}\n${USAGE}`);
    const [, name, value] = m;
    if (!SWITCHES.has(name) && !VALUED.has(name)) throw new Error(`Unknown option: --${name}\n${USAGE}`);
    if (given.has(name)) throw new Error(`--${name} was given more than once\n${USAGE}`);
    given.set(name, value ?? null);
  }

  const on = (name: string) => {
    if (!given.has(name)) return false;
    const value = given.get(name);
    if (value !== null) throw new Error(`--${name} takes no value (got --${name}=${value}). It is on when it is there and off when it is not.\n${USAGE}`);
    return true;
  };
  const text = (name: string) => {
    if (!given.has(name)) return null;
    const value = given.get(name)?.trim();
    if (!value) throw new Error(`--${name} needs a value\n${USAGE}`);
    return value;
  };
  const count = (name: string, fallback: number, min: number) => {
    const raw = text(name);
    if (raw === null) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be a whole number of at least ${min} (got "${raw}")\n${USAGE}`);
    return n;
  };

  const apply = on("apply");
  const toLocal = on("to-local");
  // The CLI loads this repo's .env.local, which pins STORAGE_DRIVER=local, and dotenv never
  // overrides an exported variable — so an operator who exported only DATABASE_URL gets the local
  // driver and would rewrite a production database's urls back to /api/files/... in one command.
  // The reverse direction is real (moving a deployment back to local files), so it has a flag.
  if (apply && !toLocal && storageDriver() === "local") {
    throw new Error(
      'STORAGE_DRIVER resolves to "local", so --apply would rewrite every stored url back to /api/files/... ' +
        "Export the storage variables of the deployment you are repairing (this script's dotenv does not override what is already exported), " +
        "or pass --to-local if moving back to local files is really what you want.",
    );
  }
  return { apply, storeId: text("store"), batchSize: count("batch", DEFAULT_BATCH, 1), maxExamples: count("examples", 6, 0) };
}

function print(report: RewriteReport) {
  const out: string[] = [];
  out.push(`Storage driver : ${report.driver}`);
  out.push(`Public base    : ${report.publicBase}`);
  out.push(`Scope          : ${report.storeId ? `store ${report.storeId}` : "every store"}`);
  out.push(report.apply ? "Mode           : APPLY — writing" : "Mode           : DRY RUN — nothing is written (pass --apply)");
  out.push("");
  for (const t of report.byTarget) out.push(`  ${t.target.padEnd(28)} scanned ${String(t.scanned).padStart(7)}   ${report.apply ? "changed" : "to change"} ${String(t.changed).padStart(7)}`);
  out.push("");
  if (report.examples.length) {
    out.push("Examples:");
    for (const e of report.examples) {
      out.push(`  ${e.target} ${e.id}`);
      out.push(`    - ${e.before}`);
      out.push(`    + ${e.after}`);
    }
    out.push("");
  }
  out.push(`${report.changed} value(s) ${report.apply ? "written" : "would change"}, holding ${report.urls} url(s); ${report.scanned} row(s) read.`);
  if (report.unrelated) out.push(`${report.unrelated} MediaFile row(s) left alone: their url does not name their own storage key (imported or hand-edited).`);
  if (report.unmatched) out.push(`${report.unmatched} other value(s) look like storage objects under a base this run does not know, so they were skipped — those want a human.`);
  if (!report.apply && report.changed) out.push("Re-run with --apply to write these.");
  if (report.apply && report.changed) out.push("Merchant-authored HTML bodies, hand-typed link URLs and already-delivered email are not rewritten — see the header of this script.");
  // the half of the repair nobody can see from in here: this rewrites strings, never objects
  if (report.changed) {
    out.push(
      `This moved no files. Every key it ${report.apply ? "wrote" : "would write"} must exist in the ${report.driver === "s3" ? "bucket" : "local upload directory"} — ` +
        "copy the objects across, keeping the stores/<storeId>/<file> layout, if they are still where the old driver left them.",
    );
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

async function main() {
  const { config: loadEnv } = await import("dotenv");
  loadEnv({ path: [".env.local", ".env"], quiet: true });
  const options = parseCliOptions(process.argv.slice(2));

  const { db } = await import("../src/server/db");
  try {
    print(await rewriteMediaUrls(db, options));
  } finally {
    await db.$disconnect();
  }
}

// Run only when this file is the process entry point; importing it (the integration test does) must
// not start anything. `import.meta` is off the table here — tsx may load this as CJS.
if (/rewrite-media-urls\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
