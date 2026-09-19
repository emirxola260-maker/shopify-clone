import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may upload at all, and what survives a change of storage driver — both against the real
 * database.
 *
 * The first half is the route's gate. `/api/upload` used to parse the whole multipart body and only
 * then ask who was asking, so an unauthenticated POST made the server read an arbitrary body before
 * it was told to go away. The order is now the other way round and the cases below prove it by
 * giving the route a body that reports the moment anything tries to read it.
 *
 * The second half is the driver flip.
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

/** Who the route sees. Better Auth is stubbed: only "is there a session" and "may they" matter here. */
const caller = vi.hoisted(() => ({ userId: null as string | null, permitted: true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/auth", () => ({
  auth: {
    api: {
      getSession: async () => (caller.userId ? { user: { id: caller.userId } } : null),
      hasPermission: async () => ({ success: caller.permitted }),
    },
  },
}));

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { db } from "@/server/db";
import { ENVELOPE_SLACK, MAX_BYTES, POST } from "@/app/api/upload/route";
import { localPathFor } from "@/server/storage";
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

/**
 * The gate. Every case here hands the route a body it must never touch, and `pulled()` is the
 * assertion: a refusal that has already read the stream is a refusal that cost the server the whole
 * upload, which is the thing being fixed.
 */
describe("who gets to upload, decided before the body is read", () => {
  let handle = "";
  let memberId = "";

  beforeAll(async () => {
    handle = (await db.organization.findUniqueOrThrow({ where: { id: storeId() }, select: { slug: true } })).slug;
    memberId = randomUUID();
    await db.user.create({ data: { id: memberId, name: "Uploader", email: `${memberId}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() } });
    await db.member.create({ data: { id: randomUUID(), organizationId: storeId(), userId: memberId, role: "owner", createdAt: new Date() } });
  });

  afterAll(async () => {
    if (memberId) await db.user.delete({ where: { id: memberId } }); // the member row cascades with it
  });

  beforeEach(() => {
    caller.userId = memberId;
    caller.permitted = true;
  });

  /**
   * A POST whose body is a stream that records the moment anything tries to read it — the request an
   * attacker would send, and the only way to tell "refused" from "refused after parsing 25 MB".
   */
  function streamedPost({ store = handle, contentLength }: { store?: string; contentLength?: number } = {}) {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new TextEncoder().encode("--boundary--\r\n"));
          controller.close();
        },
      },
      // highWaterMark 0, or the stream fills its own queue on the next tick and every case reads true
      { highWaterMark: 0 },
    );
    const headers: Record<string, string> = { "content-type": "multipart/form-data; boundary=boundary" };
    if (contentLength !== undefined) headers["content-length"] = String(contentLength);
    const request = new Request(`http://localhost/api/upload?store=${encodeURIComponent(store)}`, { method: "POST", body, headers, duplex: "half" } as RequestInit);
    return { request, pulled: () => pulled };
  }

  const bodyOf = async (res: Response) => (await res.json()) as { error?: string; media?: { id: string } };

  it("answers 401 to a request with no session, without reading the body", async () => {
    caller.userId = null;
    const post = streamedPost({ contentLength: 4096 });

    const res = await POST(post.request);

    expect(res.status).toBe(401);
    expect(post.pulled()).toBe(false);
    expect(await db.mediaFile.count({ where: { storeId: storeId() } })).toBe(0);
  });

  it("answers 403 to a signed-in member without products:write, without reading the body", async () => {
    caller.permitted = false;
    const post = streamedPost({ contentLength: 4096 });

    const res = await POST(post.request);

    expect(res.status).toBe(403);
    expect(post.pulled()).toBe(false);
  });

  it("answers 403 for a store they are not a member of, without reading the body", async () => {
    // a store that exists and is somebody else's: the FORBIDDEN branch, which is the cross-tenant
    // refusal. The unknown-handle case below is the other branch, and they collapse to the same
    // status today — so each is asserted on the sentence it answers with, not only on the 403.
    const theirs = await createTestStore("Not our store");
    try {
      const slug = (await db.organization.findUniqueOrThrow({ where: { id: theirs.store.id }, select: { slug: true } })).slug;
      const post = streamedPost({ store: slug, contentLength: 4096 });

      const res = await POST(post.request);

      expect(res.status).toBe(403);
      expect((await bodyOf(res)).error).toBe("You are not a member of this store");
      expect(post.pulled()).toBe(false);
      expect(await db.mediaFile.count({ where: { storeId: theirs.store.id } })).toBe(0);
    } finally {
      await theirs.cleanup();
    }
  });

  it("answers 403 for a handle that names no store at all, without reading the body", async () => {
    const post = streamedPost({ store: "not-a-store-of-theirs", contentLength: 4096 });

    const res = await POST(post.request);

    expect(res.status).toBe(403);
    expect((await bodyOf(res)).error).toBe("Store not found");
    expect(post.pulled()).toBe(false);
  });

  it("answers 413 on a Content-Length over the limit, without reading the body", async () => {
    const post = streamedPost({ contentLength: MAX_BYTES + ENVELOPE_SLACK + 1 });

    const res = await POST(post.request);

    expect(res.status).toBe(413);
    expect((await bodyOf(res)).error).toBe("File is larger than 25 MB");
    expect(post.pulled()).toBe(false);
    // …and the limit in the message is the one the route enforces, not a second hard-coded number
    expect(MAX_BYTES).toBe(25 * 1024 * 1024);
  });

  it("takes a Content-Length inside the limit through to the body", async () => {
    // the largest body the header check lets past: a file at the limit plus its whole envelope
    const post = streamedPost({ contentLength: MAX_BYTES + ENVELOPE_SLACK });

    const res = await POST(post.request);

    expect(post.pulled()).toBe(true);
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error).toBe("Missing file");
  });

  /**
   * The header check measures the whole multipart body and the limit it is compared against is the
   * *file's*, so without the envelope's slack a file of exactly 25 MB is refused with a message
   * saying it is larger than 25 MB. Nothing synthetic can catch that: a real `FormData` is the only
   * thing that carries a real envelope. The file is sent with a type the route does not accept, so
   * the answer proves the size checks both passed without 25 MB being written to the bucket.
   */
  it("accepts a file of exactly the limit, envelope and all", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(MAX_BYTES)], "exactly-at-the-limit.bin", { type: "application/octet-stream" }));
    form.set("alt", "The longest alt text a merchant is likely to type into the box above the image");
    // serialized the way the browser serializes it, so `content-length` is the real figure the route
    // reads — a Request built straight from a FormData declares no length at all and would hide this
    const encoded = new Response(form);
    const body = new Uint8Array(await encoded.arrayBuffer());
    const request = new Request(`http://localhost/api/upload?store=${encodeURIComponent(handle)}`, {
      method: "POST",
      body,
      headers: { "content-type": encoded.headers.get("content-type")!, "content-length": String(body.byteLength) },
    });

    // the envelope really is there, and really does fit in the slack the route allows for it
    const envelope = body.byteLength - MAX_BYTES;
    expect(envelope).toBeGreaterThan(0);
    expect(envelope).toBeLessThanOrEqual(ENVELOPE_SLACK);

    const res = await POST(request);

    expect(res.status, "a file at the limit is not too large").not.toBe(413);
    expect(res.status).toBe(415);
    expect(await db.mediaFile.count({ where: { storeId: storeId() } })).toBe(0);
  });

  it("stores an authorized upload and records the MediaFile row", async () => {
    process.env.STORAGE_DRIVER = "local";
    const form = new FormData();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    form.set("file", new File([bytes], "Gate Test.png", { type: "image/png" }));
    form.set("alt", "A tiny square");
    const request = new Request(`http://localhost/api/upload?store=${encodeURIComponent(handle)}`, { method: "POST", body: form });

    try {
      const res = await POST(request);
      expect(res.status).toBe(200);
      const created = (await bodyOf(res)).media!;

      const row = await db.mediaFile.findUniqueOrThrow({ where: { id: created.id } });
      expect([row.storeId, row.filename, row.mimeType, row.byteSize, row.alt]).toEqual([storeId(), "Gate Test.png", "image/png", bytes.length, "A tiny square"]);
      expect(row.storageKey.startsWith(`stores/${storeId()}/`)).toBe(true);
      expect(row.url).toBe(`/api/files/${row.storageKey}`);
      expect(readFileSync(localPathFor(row.storageKey))).toEqual(Buffer.from(bytes));
    } finally {
      process.env.STORAGE_DRIVER = "s3";
      // the bytes really were written, so this file's store takes its directory with it
      await rm(localPathFor(`stores/${storeId()}`), { recursive: true, force: true });
    }
  });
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
