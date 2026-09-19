import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OWNERS, OWNER_TYPES, ownerBySlug, type OwnerType } from "@/lib/metafields/owners";

/**
 * Settings › Custom data lets a merchant define fields for an owner type, and `available: true` is
 * the flag that says the app has somewhere to fill them in. It was a claim nothing checked: four
 * owner types were listed as available while `<MetafieldsCard>` was rendered on four pages —
 * products, collections, customers and orders — so a definition on the shop, a location, a draft
 * order or a variant could be created and then never carry a value anywhere.
 *
 * This is the guard that keeps that dead end from coming back. `available: true` now means exactly
 * one thing, and this file is where it is spelled out: **there is an admin page below that renders
 * the card for this owner type**. Wire the page, or set `available: false` and let Settings › Custom
 * data show the "Coming later" badge it already draws for Pages and Blog posts — those are the two
 * honest answers, and widening this test is neither.
 *
 * Source level on purpose, like `tests/unit/theme-kinds.test.ts`: this repo renders no components
 * under Vitest, and the question worth asking is the one a reviewer would ask — does that page
 * really pass this owner type to the card?
 */

const ROOT = path.resolve(__dirname, "../..");

/**
 * The page that fills in an owner type's custom data, per available owner. A page appears here
 * because it renders `<MetafieldsCard ownerType="…">`, and the tests below read the file to make
 * sure it still does.
 */
const RENDER_SITES: Partial<Record<OwnerType, string>> = {
  PRODUCT: "src/app/(platform)/store/[handle]/products/[id]/page.tsx",
  COLLECTION: "src/app/(platform)/store/[handle]/products/collections/[id]/page.tsx",
  CUSTOMER: "src/app/(platform)/store/[handle]/customers/[id]/page.tsx",
  ORDER: "src/app/(platform)/store/[handle]/orders/[id]/page.tsx",
  SHOP: "src/app/(platform)/store/[handle]/settings/page.tsx",
  LOCATION: "src/app/(platform)/store/[handle]/settings/locations/[id]/page.tsx",
  DRAFTORDER: "src/app/(platform)/store/[handle]/orders/drafts/[id]/page.tsx",
};

/**
 * Every `<MetafieldsCard …/>` tag in a source file: block and line comments are removed first, and
 * the tag has to begin a line, so a commented-out card, a removed draft or a card quoted inside a
 * message string does not count as a render site — which is exactly how a page that renders nothing
 * would otherwise satisfy this guard. Each entry is the text of one opening tag, because the owner
 * type has to be read from that tag's own props and not from somewhere else in the file.
 *
 * Residual limit, on purpose: a tag that begins a line inside a template literal would still count.
 * Parsing TSX to rule that out is not worth it; every real render site in this repo is JSX written
 * on its own line.
 */
function cardTags(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const tags: string[] = [];
  const open = /^[ \t]*<MetafieldsCard\b/gm;
  for (let m = open.exec(stripped); m; m = open.exec(stripped)) {
    const end = stripped.indexOf("/>", m.index);
    if (end > m.index) tags.push(stripped.slice(m.index, end));
  }
  return tags;
}

const sourceOf = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const rendersCardFor = (file: string, type: OwnerType) => cardTags(sourceOf(file)).some((tag) => new RegExp(`ownerType="${type}"`).test(tag));

const available = OWNERS.filter((o) => o.available);

describe("every owner type Custom data offers has a page that can fill it in", () => {
  it("names a render site for every available owner type", () => {
    const dead = available.filter((o) => !RENDER_SITES[o.type]).map((o) => o.type);
    expect(dead, "these owner types are offered under Settings › Custom data with nowhere to enter a value — add the card, or set available: false").toEqual([]);
  });

  it("renders the card for that owner type on each of those pages", () => {
    for (const owner of available) {
      const file = RENDER_SITES[owner.type];
      if (!file) continue; // reported by the test above
      expect(existsSync(path.join(ROOT, file)), `${file} does not exist`).toBe(true);
      expect(rendersCardFor(file, owner.type), `${file} no longer renders <MetafieldsCard ownerType="${owner.type}">`).toBe(true);
    }
  });

  it("keeps the list honest: no render site for an owner type that is not offered", () => {
    for (const type of Object.keys(RENDER_SITES) as OwnerType[]) {
      expect(OWNER_TYPES, `${type} is not an owner type`).toContain(type);
      const owner = OWNERS.find((o) => o.type === type);
      expect(owner, `${type} has a page here but is not listed under Settings › Custom data`).toBeTruthy();
      expect(owner?.available, `${type} has a page that fills in its custom data, so it should be available: true`).toBe(true);
    }
  });

  it("links each card at a Custom data page that exists for that owner", () => {
    // the card's "Edit definitions" link is how a merchant gets from the value back to the definition;
    // a slug with no owner (or an owner the definitions page refuses) is a 404 from inside the feature
    for (const owner of available) {
      const file = RENDER_SITES[owner.type];
      if (!file) continue;
      const tag = cardTags(sourceOf(file)).find((t) => new RegExp(`ownerType="${owner.type}"`).test(t)) ?? "";
      const slug = /settings\/custom-data\/([a-z-]+)/.exec(tag)?.[1];
      expect(slug, `${file} passes no settings/custom-data link to the ${owner.type} card`).toBeTruthy();
      expect(ownerBySlug(slug ?? "")?.type, `${file} links the ${owner.type} card at /custom-data/${slug}`).toBe(owner.type);
    }
  });

  it("counts only real tags: a card in a comment or in prose does not wire an owner type", () => {
    const source = [
      '// <MetafieldsCard ownerType="GHOST" />',
      '/* removed draft: <MetafieldsCard ownerType="PHANTOM" /> */',
      'const note = "render <MetafieldsCard ownerType=\\"DECOY\\" /> here one day";',
      '<MetafieldsCard handle={handle} ownerType="REAL" settingsHref={`/store/${handle}/settings/custom-data/orders`} />',
    ].join("\n");
    const tags = cardTags(source);
    expect(tags.length, "one real tag, and the three decoys must not count").toBe(1);
    expect(tags[0]).toContain('ownerType="REAL"');
    expect(cardTags("nothing renders a card here")).toEqual([]);
  });
});
