import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * An order used to carry one shipping line, so nobody said which came first. An order edit can now add
 * a second (Appendix W, `order-edit-add-shipping-line`), and nine places still say `shippingLines[0]`
 * and mean "the delivery this order was placed with": the order list, the order page's fulfillment
 * card, the fulfill page, the packing slip, the order emails, the storefront's order-status page, the
 * edit's own delivery plan and tax address. A relation loaded without an `orderBy` comes back in whatever order Postgres finds the
 * rows, so after an edit any of those could name the added postage as the delivery method — and the
 * order page's payment card listed its two rows either way round, which is how this was found: an
 * integration case went red in one full parallel run, and green alone and in the next.
 *
 * The rule this holds: **every Prisma load of a `shippingLines` relation states its order**, and the
 * order is `id` ascending — ids are UUIDv7, so that is creation order, oldest first. Writes
 * (`create`, `createMany`), type literals and payload maps are not loads and are left alone.
 *
 * If you are reading this because it went red: add `orderBy: { id: "asc" }` to the load it names.
 */

const SRC = path.resolve(__dirname, "../../src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** The text of the `{ … }` that opens at `open`, braces balanced; null when it never closes. */
function balanced(text: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open, i + 1);
  }
  return null;
}

/** What is written directly inside the outer braces of `body`, every nested `{ … }` dropped. */
function topLevel(body: string): string {
  let depth = 0;
  let out = "";
  for (const ch of body) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 1) out += ch;
  }
  return out;
}

type Load = { ordered: boolean; snippet: string };

/** Every Prisma load of a `shippingLines` relation in `text`, and whether it states an order. */
export function shippingLineLoads(text: string): Load[] {
  const source = stripComments(text);
  const loads: Load[] = [];
  for (const match of source.matchAll(/\bshippingLines\s*:\s*/g)) {
    const at = match.index + match[0].length;
    if (source.startsWith("true", at)) {
      loads.push({ ordered: false, snippet: "shippingLines: true" });
      continue;
    }
    if (source[at] !== "{") continue; // a value, a map call, an array — not a relation argument
    const body = balanced(source, at);
    if (!body) continue;
    // only the argument's own keys decide what it is; a nested relation's `orderBy` is not ours
    const own = topLevel(body);
    if (/\b(create|createMany|connect|deleteMany|updateMany)\s*:/.test(own)) continue; // a write
    if (!/\b(include|select|take|where|orderBy)\s*:/.test(own)) continue; // a type literal or a plain object
    loads.push({ ordered: /\borderBy\s*:/.test(own), snippet: `shippingLines: ${body.replace(/\s+/g, " ").slice(0, 90)}` });
  }
  return loads;
}

describe("loading an order's shipping lines", () => {
  const found = sourceFiles(SRC).flatMap((file) => shippingLineLoads(readFileSync(file, "utf8")).map((load) => ({ ...load, file: path.relative(SRC, file) })));

  it("states the order every time, because shippingLines[0] means the line the order was placed with", () => {
    const unordered = found.filter((load) => !load.ordered).map((load) => `${load.file} — ${load.snippet}`);
    expect(unordered, "these loads return an order's shipping lines in no stated order; add orderBy: { id: \"asc\" }").toEqual([]);
  });

  it("really sees the loads it guards, so an empty scan cannot pass by accident", () => {
    const files = new Set(found.map((load) => load.file));
    for (const expected of ["server/modules/orders/queries.ts", "server/modules/orders/edit.ts", "server/modules/orders/operations.ts", "server/modules/notifications/index.tsx", "server/modules/webhooks/payloads.ts"]) {
      expect(files, `${expected} loads shipping lines and the scan did not see it`).toContain(expected);
    }
    expect(found.length).toBeGreaterThanOrEqual(9);
  });

  it("reads a load for what it is: bare, unordered, ordered, and the things that are not loads at all", () => {
    const verdicts = (text: string) => shippingLineLoads(text).map((load) => load.ordered);
    expect(verdicts("include: { shippingLines: true }")).toEqual([false]);
    expect(verdicts("include: { shippingLines: { include: { taxLines: true } } }")).toEqual([false]);
    expect(verdicts("shippingLines: { select: { title: true }, take: 1 }")).toEqual([false]);
    expect(verdicts('shippingLines: { orderBy: { id: "asc" }, include: { taxLines: true } }')).toEqual([true]);
    expect(verdicts('shippingLines: { orderBy: { id: "asc" } }')).toEqual([true]);
    // an order written BETWEEN two nested objects is still this relation's own
    expect(verdicts('shippingLines: { select: { title: true }, orderBy: { id: "asc" }, take: 1 }')).toEqual([true]);
    // an order stated only by a NESTED relation does not order this one
    expect(verdicts('shippingLines: { include: { taxLines: { orderBy: { id: "asc" } } } }')).toEqual([false]);
    // not loads: a write, a type literal, a payload map, a sample, a commented-out draft
    expect(verdicts("shippingLines: { create: { title } }")).toEqual([]);
    expect(verdicts("shippingLines: { id: string; title: string }[];")).toEqual([]);
    expect(verdicts("shippingLines: order.shippingLines.map((s) => ({ id: s.id }))")).toEqual([]);
    expect(verdicts("shippingLines: [],")).toEqual([]);
    expect(verdicts("// shippingLines: true\n/* shippingLines: { include: {} } */")).toEqual([]);
  });
});
