import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * Publishing one review used to expire the cached review summary of **every product in the store**:
 * both storefront reads carried `tags.reviews(storeId)` as well as the product's own tag, and
 * `invalidateReviews` fired it after every write. Nothing read a store-wide review list, so the
 * store tag bought nothing and cost every other product page its cached summary.
 *
 * The tag is gone from both reads and from the invalidation. The key itself stays in
 * `src/server/cache.ts`, reserved for a store-wide review list that does not exist yet — the same
 * call Phase 6 made for the reserved `JobType` values.
 *
 * Two things are pinned here, and the second is what makes the removal safe to keep:
 *
 * - `invalidateReviews(storeId, ["p1"])` expires that product and nothing else.
 * - **No file under `src/` passes `tags.reviews` to `cacheTag`.** The moment one does, a read is
 *   cached under a tag no write expires — a stale storefront that nothing invalidates, which is far
 *   worse than the over-invalidation this removed. If you are reading this because it went red: either
 *   put `tags.reviews(storeId)` back into `invalidateReviews` along with your new read, or tag your
 *   read with something that is already invalidated.
 */

const cache = vi.hoisted(() => ({ updateTag: vi.fn(), revalidateTag: vi.fn() }));

// `invalidate()` calls updateTag and falls back to revalidateTag only when it throws; both are stubs
// here, so what the assertions see is the tag list the module really passed.
vi.mock("next/cache", () => ({
  updateTag: cache.updateTag,
  revalidateTag: cache.revalidateTag,
  cacheLife: () => {},
  cacheTag: () => {},
}));

const { invalidateReviews } = await import("@/server/modules/reviews");
const { tags } = await import("@/server/cache");

describe("expiring a review", () => {
  it("expires the products the review is on, and nothing store-wide", () => {
    cache.updateTag.mockClear();
    invalidateReviews("store-1", ["p1"]);
    expect(cache.updateTag.mock.calls.flat()).toEqual(["product-reviews:p1"]);

    // several products at once, deduplicated, and still nothing but their own tags
    cache.updateTag.mockClear();
    invalidateReviews("store-1", ["p1", "p2", "p1"]);
    expect(cache.updateTag.mock.calls.flat()).toEqual(["product-reviews:p1", "product-reviews:p2"]);
    expect(cache.updateTag.mock.calls.flat()).not.toContain(tags.reviews("store-1"));
  });

  it("keeps the store-wide key itself, reserved and spent on nothing", () => {
    // deliberately still exported: a store-wide "all my reviews" read is a plausible next page, and
    // this is the name it would use. It is a reservation, not a tag in service.
    expect(tags.reviews("store-1")).toBe("store:store-1:reviews");
  });
});

// ───────────── the source-level half ─────────────

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");

/** Every .ts/.tsx under src/, except the generated Prisma client. */
function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => !f.includes(`${path.sep}generated${path.sep}`));
}

/** Comments out, so a `cacheTag(tags.reviews(...))` written in prose is not read as code. */
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/**
 * The **whole** argument list of every `cacheTag(...)` call in a file, parentheses balanced.
 *
 * It reads to the call's own closing paren rather than to the first `)` it meets, and that is the
 * difference between a guard and a decoration: the likeliest way for the store tag to come back is
 * `cacheTag(tags.productReviews(productId), tags.reviews(storeId))`, where the offending argument is
 * the second one. A scan that stopped at the first `)` saw only `tags.productReviews(productId` —
 * it went green on exactly the re-add it exists to catch, and the self-check below could not tell,
 * because it saw that same truncated text and was satisfied.
 *
 * What it still cannot see, said plainly rather than waved at: a tag passed through a variable or
 * built by a helper (`const t = tags.reviews(id); cacheTag(t)`), and a `cacheTag` reached under some
 * other name. Nothing in this codebase does either; if that changes, this guard does not cover it.
 */
function cacheTagArgs(source: string): string[] {
  const text = stripComments(source);
  const calls: string[] = [];
  const opener = /\bcacheTag\s*\(/g;
  for (let m = opener.exec(text); m; m = opener.exec(text)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
    }
    // an unbalanced call reads to the end of the file: louder, never quieter
    calls.push(text.slice(m.index + m[0].length, depth === 0 ? i - 1 : text.length));
  }
  return calls;
}

const holdsReservedTag = (args: string) => /\btags\.reviews\b/.test(args);

describe("the reserved tag", () => {
  it("is passed to no cacheTag anywhere under src/", () => {
    const offenders = sourceFiles()
      .filter((file) => cacheTagArgs(readFileSync(file, "utf8")).some(holdsReservedTag))
      .map((file) => path.relative(ROOT, file));
    expect(offenders, "files caching a read under a tag no write expires").toEqual([]);
  });

  it("finds the reads it is meant to be guarding, so an empty scan cannot pass by accident", () => {
    const reads = path.join(SRC, "server/storefront/reviews.ts");
    const args = cacheTagArgs(readFileSync(reads, "utf8"));
    // the two cached storefront reads, each still tagged with the product it is about
    expect(args).toHaveLength(2);
    expect(args.every((a) => /\btags\.productReviews\b/.test(a))).toBe(true);
    // and the scan really does walk a tree with this file in it
    expect(sourceFiles()).toContain(reads);
  });

  // The scanner's own pins. A guard that reads source text is only as good as its reader, and this
  // one shipped once with a reader that missed the shape the guard was written for.
  it("sees the reserved tag wherever in a call it is written", () => {
    const seen = (source: string) => cacheTagArgs(source).some(holdsReservedTag);
    expect(seen(`cacheTag(tags.reviews(storeId));`), "alone").toBe(true);
    expect(seen(`cacheTag(tags.reviews(storeId), tags.productReviews(productId));`), "first of two").toBe(true);
    expect(seen(`cacheTag(tags.productReviews(productId), tags.reviews(storeId));`), "second of two").toBe(true);
    expect(seen(`cacheTag(\n  tags.productReviews(productId),\n  tags.reviews(storeId),\n);`), "split over lines").toBe(true);
    expect(seen(`cacheTag(...ids.map((id) => tags.reviews(id)));`), "nested inside a call").toBe(true);
    expect(seen(`cacheTag (tags.reviews(storeId));`), "a space before the paren").toBe(true);

    // and the other way: what it must not read as an offence
    expect(seen(`cacheTag(tags.productReviews(productId));`), "the tag in service today").toBe(false);
    expect(seen(`// cacheTag(tags.reviews(storeId));`), "a line comment").toBe(false);
    expect(seen(`/* cacheTag(tags.reviews(storeId)); */`), "a block comment").toBe(false);
    expect(seen(`invalidate(tags.reviews(storeId));`), "an invalidation, which is not a read").toBe(false);
    expect(seen(`cacheTag(tags.productReviews(id));\nconst reserved = tags.reviews(storeId);`), "the key named outside any call").toBe(false);
  });
});
