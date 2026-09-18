import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * What survives a change of storage driver, against the real database.
 *
 * `publicUrl()` is called exactly once per file — at upload time — and its answer is copied into
 * `MediaFile.url` and from there into the two other places that snapshot a URL instead of a file id
 * (`LineItem.imageUrl`, frozen at checkout, and the theme's `image` settings, which the settings
 * form writes as a bare string). Nothing has ever rewritten any of them. So the day `STORAGE_DRIVER`
 * flips from `local` to `s3` — the exact order this project will deploy in — every one of those
 * strings keeps pointing at `/api/files/...`, a route the s3 driver does not serve, and every image
 * in the store 404s forever.
 *
 * `scripts/rewrite-media-urls.ts` is the repair, and this file is what makes it safe to point at a
 * production database. It pins five properties, in the order an operator would want them proved:
 *
 * 1. **It is a dry run until told otherwise.** The default writes nothing at all — proved by
 *    `updatedAt`, which Prisma bumps on every write, so "wrote nothing" is an assertion and not a hope.
 * 2. **It repairs from `storageKey`, not from the old URL.** The key is the only authoritative thing
 *    in the row, and it is never touched.
 * 3. **It is idempotent.** A second `--apply` run reports zero changes and writes nothing, which is
 *    what makes "run it again if you are not sure" honest advice.
 * 4. **It refuses to clobber.** A row whose `url` does not name its own `storageKey` — an import,
 *    a hand-edit, an external CDN — is counted and left alone; a row with no `storageKey` likewise.
 * 5. **It reaches past `MediaFile`.** The order line's frozen thumbnail and the theme's logo are
 *    rewritten too, and the rest of the theme document comes back byte-identical.
 *
 * The rewrite is platform-wide by default (like the retention sweeps), so every case here scopes it
 * to this file's own store and asserts about rows it created by id.
 */

import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { parseCliOptions, rewriteMediaUrls } from "../../scripts/rewrite-media-urls";
import { createTestStore } from "../support/fixtures";

const S3_BASE = "https://files.test.example/storage/v1/object/public/media";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;
const env = { driver: process.env.STORAGE_DRIVER, base: process.env.S3_PUBLIC_URL };

/** the rewrite, always scoped to this file's store so the dev database's own rows are never touched */
const rewrite = (options: { apply?: boolean; batchSize?: number } = {}) => rewriteMediaUrls(db, { ...options, storeId: storeId() });

const key = (name: string) => `stores/${storeId()}/${Date.now().toString(36)}-${randomUUID().slice(0, 6)}-${name}`;

async function media(storageKey: string, url: string) {
  return db.mediaFile.create({
    data: { storeId: storeId(), filename: storageKey.split("/").pop()!, storageKey, url, mimeType: "image/png", byteSize: 123, status: "READY" },
    select: { id: true, url: true, storageKey: true, updatedAt: true },
  });
}

beforeAll(async () => {
  ctx = await createTestStore("Uploads");
  // the state right after the flip: the driver is s3, every row still says /api/files/...
  process.env.STORAGE_DRIVER = "s3";
  process.env.S3_PUBLIC_URL = S3_BASE;
});

afterAll(async () => {
  process.env.STORAGE_DRIVER = env.driver;
  process.env.S3_PUBLIC_URL = env.base;
  if (ctx) await ctx.cleanup();
});

beforeEach(async () => {
  await db.mediaFile.deleteMany({ where: { storeId: storeId() } });
});

describe("rewriting storage URLs after the driver changes", () => {
  it("reports what it would change and writes nothing unless --apply", async () => {
    const k = key("dry.png");
    const row = await media(k, `/api/files/${k}`);

    const report = await rewrite();

    expect(report.apply).toBe(false);
    expect(report.driver).toBe("s3");
    expect(report.publicBase).toBe(S3_BASE);
    expect(report.changed).toBe(1);
    expect(report.examples).toContainEqual({ target: "MediaFile.url", id: row.id, before: `/api/files/${k}`, after: `${S3_BASE}/${k}` });

    const after = await db.mediaFile.findUniqueOrThrow({ where: { id: row.id }, select: { url: true, updatedAt: true } });
    expect(after.url).toBe(`/api/files/${k}`);
    expect(after.updatedAt).toEqual(row.updatedAt);
  });

  it("recomputes every disagreeing url from its storage key, and leaves the key alone", async () => {
    const keys = [key("one.png"), key("two.png"), key("three.png")];
    const rows = await Promise.all(keys.map((k) => media(k, `/api/files/${k}`)));

    const report = await rewrite({ apply: true });
    expect(report.apply).toBe(true);
    expect(report.changed).toBe(3);

    for (const row of rows) {
      const after = await db.mediaFile.findUniqueOrThrow({ where: { id: row.id }, select: { url: true, storageKey: true } });
      expect(after.storageKey).toBe(row.storageKey);
      expect(after.url).toBe(`${S3_BASE}/${after.storageKey}`);
    }
  });

  it("changes nothing on a second run, and says so", async () => {
    const k = key("twice.png");
    const row = await media(k, `/api/files/${k}`);

    const first = await rewrite({ apply: true });
    expect(first.changed).toBe(1);
    const written = await db.mediaFile.findUniqueOrThrow({ where: { id: row.id }, select: { url: true, updatedAt: true } });
    expect(written.url).toBe(`${S3_BASE}/${k}`);

    const second = await rewrite({ apply: true });
    expect(second.changed).toBe(0);
    expect(second.examples).toEqual([]);

    const untouched = await db.mediaFile.findUniqueOrThrow({ where: { id: row.id }, select: { url: true, updatedAt: true } });
    expect(untouched.url).toBe(written.url);
    expect(untouched.updatedAt).toEqual(written.updatedAt);
  });

  it("leaves alone a row whose url does not name its own storage key, and one with no key at all", async () => {
    const k = key("external.png");
    const external = await media(k, "https://cdn.example.com/hand-written/elsewhere.png");
    const keyless = await media("", `/api/files/${key("keyless.png")}`);
    const ordinary = key("normal.png");
    const normal = await media(ordinary, `/api/files/${ordinary}`);

    const report = await rewrite({ apply: true });
    expect(report.unrelated).toBe(1);

    const a = await db.mediaFile.findUniqueOrThrow({ where: { id: external.id }, select: { url: true, updatedAt: true } });
    expect(a.url).toBe("https://cdn.example.com/hand-written/elsewhere.png");
    expect(a.updatedAt).toEqual(external.updatedAt);

    const b = await db.mediaFile.findUniqueOrThrow({ where: { id: keyless.id }, select: { url: true, updatedAt: true } });
    expect(b.url).toBe(keyless.url);
    expect(b.updatedAt).toEqual(keyless.updatedAt);

    // …while the ordinary row beside them was still repaired
    const c = await db.mediaFile.findUniqueOrThrow({ where: { id: normal.id }, select: { url: true, storageKey: true } });
    expect(c.url).toBe(`${S3_BASE}/${c.storageKey}`);
  });

  it("walks batches larger than the table and smaller than it to the same answer", async () => {
    const keys = [key("b1.png"), key("b2.png"), key("b3.png"), key("b4.png"), key("b5.png")];
    await Promise.all(keys.map((k) => media(k, `/api/files/${k}`)));

    const report = await rewrite({ apply: true, batchSize: 2 });
    expect(report.changed).toBe(5);
    expect(report.scanned).toBe(5);

    const rows = await db.mediaFile.findMany({ where: { storeId: storeId() }, select: { url: true, storageKey: true } });
    expect(rows.every((r) => r.url === `${S3_BASE}/${r.storageKey}`)).toBe(true);
  });

  it("refuses to run when the s3 driver has no public base to write", async () => {
    process.env.S3_PUBLIC_URL = "";
    await expect(rewrite()).rejects.toThrow(/S3_PUBLIC_URL/);
    process.env.S3_PUBLIC_URL = S3_BASE;
  });

  it("sends a url back to the local route when the driver goes the other way", async () => {
    const k = key("back.png");
    const row = await media(k, `${S3_BASE}/${k}`);
    process.env.STORAGE_DRIVER = "local";
    try {
      const report = await rewrite({ apply: true });
      expect(report.driver).toBe("local");
      expect(report.publicBase).toBe("/api/files");
      expect(report.changed).toBe(1);
      const after = await db.mediaFile.findUniqueOrThrow({ where: { id: row.id }, select: { url: true } });
      expect(after.url).toBe(`/api/files/${k}`);
    } finally {
      process.env.STORAGE_DRIVER = "s3";
    }
  });
});

describe("the places a storage URL is frozen outside MediaFile", () => {
  it("repairs the thumbnail an order line copied at checkout", async () => {
    const k = key("ordered.png");
    await media(k, `/api/files/${k}`);
    const order = await db.order.create({
      data: {
        storeId: storeId(),
        number: 1001,
        name: "#1001",
        currencyCode: "USD",
        financialStatus: "PAID",
        taxesIncluded: false,
        requiresShipping: true,
        totalLineItemsPrice: 1000,
        subtotalPrice: 1000,
        totalDiscounts: 0,
        cartDiscountAmount: 0,
        totalShippingPrice: 0,
        totalTax: 0,
        totalPrice: 1000,
        currentSubtotalPrice: 1000,
        currentTotalDiscounts: 0,
        currentShippingPrice: 0,
        currentTotalTax: 0,
        currentTotalPrice: 1000,
        totalOutstanding: 0,
        lineItems: {
          create: [
            { storeId: storeId(), title: "A thing", name: "A thing", quantity: 1, currentQuantity: 1, originalUnitPrice: 1000, originalTotal: 1000, discountedTotal: 1000, imageUrl: `/api/files/${k}` },
            { storeId: storeId(), title: "No picture", name: "No picture", quantity: 1, currentQuantity: 1, originalUnitPrice: 0, originalTotal: 0, discountedTotal: 0, imageUrl: null },
          ],
        },
      },
      select: { id: true, lineItems: { select: { id: true, imageUrl: true }, orderBy: { originalUnitPrice: "desc" } } },
    });

    try {
      const report = await rewrite({ apply: true });
      expect(report.byTarget.find((t) => t.target === "LineItem.imageUrl")?.changed).toBe(1);

      const lines = await db.lineItem.findMany({ where: { orderId: order.id }, select: { imageUrl: true }, orderBy: { originalUnitPrice: "desc" } });
      expect(lines[0].imageUrl).toBe(`${S3_BASE}/${k}`);
      expect(lines[1].imageUrl).toBeNull();
    } finally {
      await db.order.delete({ where: { id: order.id } });
    }
  });

  it("repairs a theme's logo and a section's image, and returns the rest of the document unchanged", async () => {
    const logo = key("logo.svg");
    const banner = key("banner.jpg");
    const draft = key("draft.png");
    const settings = { logo: `/api/files/${logo}`, logo_width: 140, favicon: null, colors: { accent: "#112233" } };
    const sections = {
      order: ["hero"],
      sections: { hero: { type: "image-banner", settings: { image: `/api/files/${banner}`, heading: "Made to last", button_link: "/collections/all" } } },
    };
    const theme = await db.theme.create({
      data: {
        storeId: storeId(),
        name: "Test theme",
        themeKey: "test",
        themeVersion: "1.0.0",
        settingsData: settings,
        draftSettings: { logo: `/api/files/${draft}` },
        templates: { create: [{ storeId: storeId(), templateType: "INDEX", suffix: "", sectionsJson: sections }] },
        sectionGroups: { create: [{ storeId: storeId(), name: "footer", json: { order: ["footer"], sections: { footer: { type: "footer", settings: { menu: "footer" } } } } }] },
      },
      select: { id: true, templates: { select: { id: true } }, sectionGroups: { select: { id: true } } },
    });

    try {
      const report = await rewrite({ apply: true });
      expect(report.byTarget.find((t) => t.target === "Theme.settingsData")?.changed).toBe(1);
      expect(report.byTarget.find((t) => t.target === "Theme.draftSettings")?.changed).toBe(1);
      expect(report.byTarget.find((t) => t.target === "ThemeTemplate.sectionsJson")?.changed).toBe(1);
      expect(report.byTarget.find((t) => t.target === "ThemeSectionGroup.json")?.changed).toBe(0);

      const after = await db.theme.findUniqueOrThrow({ where: { id: theme.id }, select: { settingsData: true, draftSettings: true } });
      expect(after.settingsData).toEqual({ ...settings, logo: `${S3_BASE}/${logo}` });
      expect(after.draftSettings).toEqual({ logo: `${S3_BASE}/${draft}` });

      const template = await db.themeTemplate.findUniqueOrThrow({ where: { id: theme.templates[0].id }, select: { sectionsJson: true, draftJson: true } });
      expect(template.sectionsJson).toEqual({
        ...sections,
        sections: { hero: { ...sections.sections.hero, settings: { ...sections.sections.hero.settings, image: `${S3_BASE}/${banner}` } } },
      });
      expect(template.draftJson).toBeNull();

      const second = await rewrite({ apply: true });
      expect(second.changed).toBe(0);
    } finally {
      await db.theme.delete({ where: { id: theme.id } });
    }
  });

  /**
   * The bases are learned from `MediaFile` rows that still exist, so a value whose own media file
   * was deleted before an earlier bucket move matches nothing and is skipped. Skipping it is right —
   * there is no key to recompute from — but skipping it in silence is not: "0 to change" and "I did
   * not recognise these" are different answers to the operator, and only one of them wants a human.
   */
  it("counts a derived value that looks like a storage object under a base it cannot know", async () => {
    const orphan = `https://old-bucket.example/media/stores/${storeId()}/deleted-file.png`;
    const theme = await db.theme.create({
      data: {
        storeId: storeId(),
        name: "Orphan theme",
        themeKey: "orphan",
        themeVersion: "1.0.0",
        // the logo is ours and unrepairable; the other two are not ours at all and must not be counted
        settingsData: { logo: orphan, hero: "https://images.example.com/photos/landscape.jpg", button_link: "/collections/all" },
      },
      select: { id: true },
    });
    const order = await db.order.create({
      data: {
        storeId: storeId(),
        number: 1002,
        name: "#1002",
        currencyCode: "USD",
        financialStatus: "PAID",
        taxesIncluded: false,
        requiresShipping: true,
        totalLineItemsPrice: 1000,
        subtotalPrice: 1000,
        totalDiscounts: 0,
        cartDiscountAmount: 0,
        totalShippingPrice: 0,
        totalTax: 0,
        totalPrice: 1000,
        currentSubtotalPrice: 1000,
        currentTotalDiscounts: 0,
        currentShippingPrice: 0,
        currentTotalTax: 0,
        currentTotalPrice: 1000,
        totalOutstanding: 0,
        lineItems: { create: [{ storeId: storeId(), title: "Orphaned thumbnail", name: "Orphaned thumbnail", quantity: 1, currentQuantity: 1, originalUnitPrice: 1000, originalTotal: 1000, discountedTotal: 1000, imageUrl: orphan }] },
      },
      select: { id: true },
    });

    try {
      const report = await rewrite();
      expect(report.changed).toBe(0);
      expect(report.unmatched).toBe(2); // the order line and the theme's logo, and neither of the other two strings
    } finally {
      await db.order.delete({ where: { id: order.id } });
      await db.theme.delete({ where: { id: theme.id } });
    }
  });
});

/**
 * The command line, which is the only part of this an operator actually types — at 2am, against a
 * production database, from a shell whose environment they are not sure of. Every one of these used
 * to be a silent default that turned a narrow intention into a platform-wide write.
 */
describe("the options the operator types", () => {
  it("reads the options it is given", () => {
    expect(parseCliOptions([])).toEqual({ apply: false, storeId: null, batchSize: 200, maxExamples: 6 });
    expect(parseCliOptions(["--apply", "--store=store_123", "--batch=50", "--examples=0"])).toEqual({ apply: true, storeId: "store_123", batchSize: 50, maxExamples: 0 });
  });

  it("refuses a --store with nothing after it, rather than widening to every store", () => {
    expect(() => parseCliOptions(["--store="])).toThrow(/--store needs a value/);
    expect(() => parseCliOptions(["--store"])).toThrow(/--store needs a value/);
    expect(() => parseCliOptions(["--store=  "])).toThrow(/--store needs a value/);
  });

  it("refuses a value on --apply, which used to make --apply=false write", () => {
    expect(() => parseCliOptions(["--apply=false"])).toThrow(/--apply takes no value/);
    expect(() => parseCliOptions(["--apply="])).toThrow(/--apply takes no value/);
  });

  it("refuses a batch size or an example count it cannot read, rather than falling back", () => {
    expect(() => parseCliOptions(["--batch=abc"])).toThrow(/--batch must be a whole number/);
    expect(() => parseCliOptions(["--batch=0"])).toThrow(/--batch must be a whole number/);
    expect(() => parseCliOptions(["--examples=-1"])).toThrow(/--examples must be a whole number/);
    expect(() => parseCliOptions(["--rewrite-everything"])).toThrow(/Unknown option/);
    expect(() => parseCliOptions(["scripts/rewrite-media-urls.ts"])).toThrow(/Not an option/);
    expect(() => parseCliOptions(["--apply", "--apply"])).toThrow(/more than once/);
  });

  it("refuses --apply while the driver resolves to local, unless the move really is to local", () => {
    process.env.STORAGE_DRIVER = "local";
    try {
      expect(() => parseCliOptions(["--apply"])).toThrow(/local/);
      // a dry run is always allowed: it writes nothing and is how the operator finds out
      expect(parseCliOptions([]).apply).toBe(false);
      expect(parseCliOptions(["--apply", "--to-local"]).apply).toBe(true);
    } finally {
      process.env.STORAGE_DRIVER = "s3";
    }
    // and with the s3 driver on, --apply needs no ceremony
    expect(parseCliOptions(["--apply"]).apply).toBe(true);
  });
});
