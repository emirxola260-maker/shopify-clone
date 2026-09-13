/**
 * Sample catalog for the demo store (local development only).
 * Images are generated SVG artwork so the repo ships no third-party assets.
 */
import type { PrismaClient } from "../src/generated/prisma/client";

type Sample = {
  title: string;
  type: string;
  vendor: string;
  tags: string[];
  description: string;
  hue: number;
  shape: "tee" | "sweater" | "tote" | "mug" | "pillow" | "candle" | "beanie" | "planter";
  options: { name: string; values: string[] }[];
  price: number | ((values: string[]) => number);
  compareAt?: number;
  stock: number;
  policy?: "DENY" | "CONTINUE";
  weightGrams: number;
};

export const SAMPLE_PRODUCTS: Sample[] = [
  {
    title: "Everyday Tee",
    type: "Apparel",
    vendor: "Northfield",
    tags: ["cotton", "bestseller"],
    description: "<p>A heavyweight organic cotton tee with a relaxed fit. Pre-washed so it keeps its shape.</p><ul><li>100% organic cotton</li><li>Machine wash cold</li></ul>",
    hue: 32,
    shape: "tee",
    options: [
      { name: "Size", values: ["S", "M", "L", "XL"] },
      { name: "Color", values: ["Sand", "Charcoal"] },
    ],
    price: 2800,
    stock: 12,
    weightGrams: 220,
  },
  {
    title: "Merino Crew Sweater",
    type: "Apparel",
    vendor: "Northfield",
    tags: ["wool", "winter"],
    description: "<p>Fine-gauge merino that regulates temperature year-round. Soft enough to wear next to skin.</p>",
    hue: 210,
    shape: "sweater",
    options: [
      { name: "Size", values: ["S", "M", "L"] },
      { name: "Color", values: ["Oat", "Navy"] },
    ],
    price: 9800,
    compareAt: 12000,
    stock: 6,
    weightGrams: 380,
  },
  {
    title: "Canvas Tote",
    type: "Accessories",
    vendor: "Harbor Goods",
    tags: ["cotton"],
    description: "<p>Heavy waxed canvas with an inside pocket and reinforced handles. Carries a week of groceries.</p>",
    hue: 140,
    shape: "tote",
    options: [],
    price: 3200,
    stock: 30,
    weightGrams: 450,
  },
  {
    title: "Stoneware Mug",
    type: "Home",
    vendor: "Kiln & Co",
    tags: ["ceramics", "bestseller"],
    description: "<p>Hand-glazed stoneware that holds 350 ml. Dishwasher and microwave safe.</p>",
    hue: 12,
    shape: "mug",
    options: [{ name: "Color", values: ["White", "Sage", "Clay"] }],
    price: 2200,
    stock: 18,
    weightGrams: 400,
  },
  {
    title: "Linen Throw Pillow",
    type: "Home",
    vendor: "Harbor Goods",
    tags: ["linen"],
    description: "<p>Stonewashed European linen cover with a feather insert.</p>",
    hue: 48,
    shape: "pillow",
    options: [{ name: "Size", values: ["45 cm", "60 cm"] }],
    price: (v) => (v[0] === "60 cm" ? 5500 : 4500),
    stock: 9,
    weightGrams: 700,
  },
  {
    title: "Beeswax Candle",
    type: "Home",
    vendor: "Kiln & Co",
    tags: ["gift"],
    description: "<p>Pure beeswax, cotton wick, about 40 hours of clean burn.</p>",
    hue: 44,
    shape: "candle",
    options: [],
    price: 1800,
    stock: 0,
    weightGrams: 300,
  },
  {
    title: "Wool Beanie",
    type: "Accessories",
    vendor: "Northfield",
    tags: ["wool", "winter", "gift"],
    description: "<p>Rib-knit lambswool beanie. Made to order when out of stock.</p>",
    hue: 0,
    shape: "beanie",
    options: [],
    price: 3500,
    stock: 0,
    policy: "CONTINUE",
    weightGrams: 90,
  },
  {
    title: "Ceramic Planter",
    type: "Home",
    vendor: "Kiln & Co",
    tags: ["ceramics", "plants"],
    description: "<p>Matte ceramic planter with a drainage hole and saucer.</p>",
    hue: 100,
    shape: "planter",
    options: [{ name: "Size", values: ["Small", "Large"] }],
    price: (v) => (v[0] === "Large" ? 5200 : 3800),
    compareAt: 6000,
    stock: 7,
    weightGrams: 1200,
  },
];

const SHAPES: Record<Sample["shape"], string> = {
  tee: '<path d="M300 250 l120-60 h160 l120 60 60 120 -90 40 -30-60 v330 h-360 v-330 l-30 60 -90-40z"/>',
  sweater: '<path d="M300 250 l120-50 h160 l120 50 80 330 -80 20 -50-230 v330 h-340 v-330 l-50 230 -80-20z"/>',
  tote: '<path d="M320 380 h360 l-20 420 h-320z"/><path d="M400 380 v-60 a100 100 0 0 1 200 0 v60" fill="none" stroke-width="28"/>',
  mug: '<rect x="330" y="360" width="280" height="340" rx="36"/><path d="M610 440 h50 a70 70 0 0 1 0 140 h-50" fill="none" stroke-width="34"/>',
  pillow: '<path d="M280 330 q220-60 440 0 q-40 170 0 340 q-220 60-440 0 q40-170 0-340z"/>',
  candle: '<rect x="380" y="380" width="240" height="340" rx="20"/><path d="M500 300 q30 40 0 70 q-30-30 0-70z"/>',
  beanie: '<path d="M300 620 a200 220 0 0 1 400 0z"/><rect x="290" y="600" width="420" height="90" rx="20"/><circle cx="500" cy="380" r="40"/>',
  planter: '<path d="M340 460 h320 l-40 300 h-240z"/><path d="M500 460 q-80-140 0-220 q80 80 0 220" />',
};

/** A simple original product illustration as SVG (variant hue shifts the palette). */
export function productSvg(sample: Sample, variantIndex = 0) {
  const hue = (sample.hue + variantIndex * 35) % 360;
  const bg = `hsl(${hue} 35% 92%)`;
  const fg = `hsl(${hue} 30% ${sample.shape === "candle" ? 70 : 42}%)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000"><rect width="1000" height="1000" fill="${bg}"/><g fill="${fg}" stroke="${fg}" stroke-linejoin="round">${SHAPES[sample.shape]}</g></svg>`;
}

export async function seedSampleCatalog(db: PrismaClient, storeId: string) {
  if ((await db.product.count({ where: { storeId } })) > 0) return false;
  const { saveProduct } = await import("../src/server/modules/products");
  const { saveCollection } = await import("../src/server/modules/collections");
  const { putObject, storageKeyFor } = await import("../src/server/storage");
  const location = await db.location.findFirstOrThrow({ where: { storeId, isDefault: true } });

  const collections = {
    apparel: await saveCollection(storeId, null, { title: "Apparel", type: "SMART", rules: [{ column: "TYPE", relation: "EQUALS", condition: "Apparel" }], descriptionHtml: "<p>Wardrobe staples made to be worn often.</p>" }),
    home: await saveCollection(storeId, null, { title: "Home", type: "SMART", rules: [{ column: "TYPE", relation: "EQUALS", condition: "Home" }], descriptionHtml: "<p>Objects for everyday rituals.</p>" }),
    sale: await saveCollection(storeId, null, { title: "On sale", type: "SMART", rules: [{ column: "IS_PRICE_REDUCED", relation: "IS_SET", condition: "" }] }),
    picks: await saveCollection(storeId, null, { title: "Staff picks", type: "CUSTOM", sortOrder: "MANUAL" }),
  };

  for (const [i, sample] of SAMPLE_PRODUCTS.entries()) {
    const mediaIds: string[] = [];
    const imageCount = Math.max(1, Math.min(3, sample.options[sample.options.length - 1]?.values.length ?? 1));
    for (let k = 0; k < imageCount; k++) {
      const key = storageKeyFor(storeId, `${sample.shape}-${k + 1}.svg`);
      const svg = productSvg(sample, k);
      const { url } = await putObject(key, Buffer.from(svg), "image/svg+xml");
      const media = await db.mediaFile.create({
        data: { storeId, filename: `${sample.shape}-${k + 1}.svg`, storageKey: key, url, mimeType: "image/svg+xml", byteSize: svg.length, width: 1000, height: 1000, alt: sample.title, status: "READY" },
      });
      mediaIds.push(media.id);
    }
    const combos = sample.options.reduce<string[][]>((acc, o) => acc.flatMap((c) => o.values.map((v) => [...c, v])), [[]]);
    await saveProduct(storeId, null, {
      title: sample.title,
      handle: "",
      descriptionHtml: sample.description,
      status: "ACTIVE",
      vendor: sample.vendor,
      productType: sample.type,
      tags: sample.tags,
      seoTitle: null,
      seoDescription: null,
      templateSuffix: null,
      options: sample.options.map((o) => ({ name: o.name, values: o.values.map((name) => ({ name })) })),
      variants: combos.map((values, v) => ({
        optionValues: values,
        price: typeof sample.price === "function" ? sample.price(values) : sample.price,
        compareAtPrice: sample.compareAt ?? null,
        unitCost: Math.round((typeof sample.price === "function" ? sample.price(values) : sample.price) * 0.4),
        sku: `${sample.shape.toUpperCase().slice(0, 3)}-${String(i + 1).padStart(2, "0")}${values.length ? "-" + values.map((x) => x.replace(/\s+/g, "").slice(0, 3).toUpperCase()).join("-") : ""}`,
        barcode: null,
        taxable: true,
        inventoryPolicy: sample.policy ?? "DENY",
        tracked: true,
        requiresShipping: true,
        weightGrams: sample.weightGrams,
        weightUnit: "GRAMS",
        mediaFileId: sample.options.length ? mediaIds[v % mediaIds.length] ?? null : null,
        inventory: [{ locationId: location.id, available: sample.stock === 0 ? 0 : sample.stock + ((v * 3) % 7) }],
      })),
      mediaFileIds: mediaIds,
      collectionIds: ["Everyday Tee", "Stoneware Mug", "Canvas Tote", "Ceramic Planter"].includes(sample.title) ? [collections.picks.id] : [],
    });
  }

  // main menu gets the two category collections
  const menu = await db.menu.findFirst({ where: { storeId, handle: "main-menu" } });
  if (menu) {
    const count = await db.menuItem.count({ where: { menuId: menu.id, parentId: null } });
    await db.menuItem.createMany({
      data: [
        { storeId, menuId: menu.id, title: "Apparel", type: "COLLECTION", resourceId: collections.apparel.id, position: count },
        { storeId, menuId: menu.id, title: "Home", type: "COLLECTION", resourceId: collections.home.id, position: count + 1 },
      ],
    });
  }
  return true;
}
