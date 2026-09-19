import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TEMPLATE_KINDS } from "@/lib/schemas/theme";
import { DEFAULT_TEMPLATES } from "@/storefront/theme/defaults";
import { TEMPLATE_LABELS } from "@/app/(platform)/store/[handle]/online-store/themes/[themeId]/types";

/**
 * A template kind lives in five places nothing forces to agree, and adding one to four of them is a
 * silent half-feature: the editor offers a target with no label, or the storefront renders a template
 * the merchant can never open, or a new page type quietly previews as an empty document.
 *
 * The five: `TEMPLATE_KINDS` (src/lib/schemas/theme.ts, which also drives `templateKindSchema` and the
 * editor target union), the `TemplateKind` union (src/storefront/theme/types.ts), `TEMPLATE_LABELS`
 * (the theme editor's own types.ts), `DEFAULT_TEMPLATES` (src/storefront/theme/defaults.ts) and
 * `previewPageData`'s switch (src/server/storefront/preview.ts).
 *
 * Two of those are checked here and the third is checked by the compiler, deliberately:
 *
 * - The **union** is pinned by `tsc`, not by this file. `TEMPLATE_LABELS` is declared
 *   `Record<TemplateKind, string>`, so a kind added to the union with no label fails
 *   `pnpm exec tsc --noEmit` (`npm run typecheck`). A `satisfies` written in a .test.ts would prove
 *   nothing at all — vitest transpiles without type checking — so the runtime set comparison below is
 *   what stands in for it here, and `tsc` is what makes the union itself load-bearing.
 * - `previewPageData` is checked **at the source level**, because its switch ends in
 *   `default: return { page: {}, missing: null };`. It therefore answers for any string without
 *   throwing, including a kind wired nowhere — so "it returns something" can never fail. What can
 *   fail is the question a reviewer would actually ask: does this kind have an arm of its own, or was
 *   it deliberately decided that it needs no sample content?
 *
 * Both sides are derived from the lists. Nothing here counts kinds, so the day an eleventh becomes a
 * twelfth this file needs no edit — it either passes because all five places were wired, or it names
 * the one that was missed. If you are reading this because it went red while you were adding a kind:
 * wire the missing place, do not widen the test.
 */

const ROOT = path.resolve(__dirname, "../..");
const PREVIEW_PATH = "src/server/storefront/preview.ts";
const PREVIEW_SOURCE = readFileSync(path.join(ROOT, PREVIEW_PATH), "utf8");

/**
 * Kinds that need no sample content, and why each one: the home page, the collections list, the cart,
 * the password page and the 404 draw from the store itself or from nothing, so `previewPageData` has
 * no row to look up for them and the `default:` arm is the right answer.
 *
 * This is an allowlist, not a skip list. Adding a kind here is a claim that the theme editor should
 * preview it with an empty page; anything a merchant expects to see real content in belongs in the
 * switch instead.
 */
const NO_PREVIEW_DATA = ["INDEX", "LIST_COLLECTIONS", "CART", "PASSWORD", "NOT_FOUND"] as const;

/**
 * The switch's own arms and nothing else: block and line comments removed, then cut to the text between
 * `switch (kind) {` and its `default:`. Without that, a source-level regex counts `case "CART":` written
 * in a comment, in a commented-out draft, or in some unrelated switch lower in the file — which is
 * exactly how a kind with no real arm would pass this guard. Returns "" when the shape it expects is
 * gone, which the last test turns into a loud failure rather than a silent green.
 *
 * Residual limit, on purpose: a `case "X":` that begins a line *inside* a template literal in the switch
 * body would still count. Anchoring to the start of a line is what rules out the realistic shape (a code
 * snippet quoted mid-line in a message string); parsing TypeScript to do better is not worth it here.
 */
function previewSwitchBody(source: string): string {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const start = stripped.indexOf("switch (kind) {");
  if (start < 0) return "";
  const end = stripped.indexOf("default:", start);
  return end > start ? stripped.slice(start, end) : "";
}

const SWITCH_BODY = previewSwitchBody(PREVIEW_SOURCE);

const caseArm = (kind: string) => new RegExp(`^\\s*case\\s+"${kind}"\\s*:`, "m");
const hasPreviewCase = (kind: string) => caseArm(kind).test(SWITCH_BODY);

describe("template kinds are wired everywhere a kind has to be wired", () => {
  it("names the same kinds in TEMPLATE_KINDS, TEMPLATE_LABELS and DEFAULT_TEMPLATES", () => {
    const kinds = [...TEMPLATE_KINDS].sort();
    expect(Object.keys(TEMPLATE_LABELS).sort()).toEqual(kinds);
    // DEFAULT_TEMPLATES is typed Partial<Record<…>>, so only this assertion requires the entry: a new
    // kind with no starting document gives the merchant a blank template and no error anywhere.
    expect(Object.keys(DEFAULT_TEMPLATES).sort()).toEqual(kinds);
  });

  it("gives every kind either a previewPageData case of its own or a place on the no-sample-content list", () => {
    const unwired = TEMPLATE_KINDS.filter((kind) => !hasPreviewCase(kind) && !NO_PREVIEW_DATA.includes(kind as (typeof NO_PREVIEW_DATA)[number]));
    expect(unwired, `${PREVIEW_PATH} has no case for these kinds and NO_PREVIEW_DATA does not excuse them`).toEqual([]);
  });

  it("keeps the allowlist honest: every entry is a real kind, and none of them has a case after all", () => {
    // Pinned to the literal on purpose. Widening NO_PREVIEW_DATA is the one way to make the check above
    // green without wiring anything — the new entry is a real kind and has no case, so the loop below
    // welcomes it. Pinning turns that into an edit a reviewer sees in the diff and has to argue for.
    expect(
      [...NO_PREVIEW_DATA],
      "a kind added here is a claim that the theme editor should preview it empty — wire a previewPageData case instead",
    ).toEqual(["INDEX", "LIST_COLLECTIONS", "CART", "PASSWORD", "NOT_FOUND"]);
    for (const kind of NO_PREVIEW_DATA) {
      expect(TEMPLATE_KINDS, `${kind} is on NO_PREVIEW_DATA but is not a template kind`).toContain(kind);
      expect(hasPreviewCase(kind), `${kind} has a previewPageData case, so it is no longer without sample content`).toBe(false);
    }
  });

  it("reads a preview source that still looks like the switch this test assumes", () => {
    // the regex above is the whole check, so a rewrite that renames the arms must fail here loudly
    // rather than pass vacuously by matching nothing
    expect(PREVIEW_SOURCE).toContain("switch (kind)");
    expect(SWITCH_BODY, `${PREVIEW_PATH} no longer has a "switch (kind) {" ending in a default: arm`).not.toBe("");
    expect(TEMPLATE_KINDS.filter(hasPreviewCase).length).toBeGreaterThan(0);
  });

  it("counts only real arms: a case written in a comment, a string or another switch does not wire a kind", () => {
    const source = [
      '// case "GHOST":',
      '/* a draft we removed: case "PHANTOM": */',
      'const note = "case \\"DECOY\\":";',
      "switch (kind) {",
      '  case "REAL":',
      '    return { page: {}, missing: "write case \\"INLINE\\": to add one" };',
      "  default:",
      '    case "LATE":',
      "      return null;",
      "}",
      'function elsewhere() { switch (other) { case "OTHER": return 1; } }',
    ].join("\n");
    const body = previewSwitchBody(source);
    const seen = (kind: string) => caseArm(kind).test(body);
    expect(seen("REAL"), "an arm inside the switch is what the guard is looking for").toBe(true);
    for (const decoy of ["GHOST", "PHANTOM", "DECOY", "INLINE", "LATE", "OTHER"]) {
      expect(seen(decoy), `${decoy} is not a wired case and must not satisfy the guard`).toBe(false);
    }
    // and the shape check the test above relies on: no switch, or no default, means no body at all
    expect(previewSwitchBody("const x = 1;")).toBe("");
    expect(previewSwitchBody('switch (kind) {\n  case "REAL":\n}')).toBe("");
  });
});
