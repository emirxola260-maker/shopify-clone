import "server-only";
import * as z from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { storefrontUrl } from "@/lib/hosts";
import { indexStock, routeLines } from "@/lib/commerce/routing";
import { invalidate, tags } from "@/server/cache";
import { enqueue } from "@/server/jobs";
import { kickJobs } from "@/server/jobs/kick";
import { lockStockRows } from "@/server/modules/inventory";
import { releaseDraftOrderReservations, reserveForDraftOrder, retimeDraftOrderReservations, type Allocation } from "@/server/modules/inventory/reservations";
import type { EmailJobPayload } from "@/server/modules/notifications";
import { addressInputSchema, allocateDraftOrderNumber, snapshotAddress, type AddressInput } from "@/server/modules/orders/core";
import { afterOrderPlaced, placeOrder, type PlaceOrderDiscountApplication, type PlaceOrderInput, type PlacedOrder } from "@/server/modules/orders/place";
import { deleteOwnerMetafields } from "@/server/modules/metafields/owners";
import { findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { readCheckoutSettings } from "@/lib/schemas/checkout-settings";
import { priceDraft, type DraftAppliedDiscount, type DraftPricing, type DraftShipping, type DraftTaxContext } from "./pricing";
import type { DraftAddressForm, DraftCustomerSummary, DraftEditorLine, DraftEditorState, DraftPickerProduct, DraftStatus } from "./types";

/**
 * Draft orders (Shopify "Create order"): a staff-built cart with an order-level manual discount,
 * a custom shipping line and a customer, priced with the pure engines (./pricing) and turned into
 * a real order by placeOrder. The schema keeps no totals columns on DraftOrder, so totals are
 * priced from the stored parts whenever a draft is read.
 */

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

const TX = { timeout: 60_000, maxWait: 10_000 };

// ───────────────────────── input ─────────────────────────

const quantity = z.number().int("Quantity must be a whole number").min(1, "Quantity must be at least 1").max(100_000, "Quantity is too large");
const money = z.number().int().min(0, "Price can't be negative").max(10_000_000_000, "Amount is too large");
const optionalId = z.string().max(64).nullish().transform((v) => v || null);
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

export const draftLineInputSchema = z.discriminatedUnion("custom", [
  z.object({ id: optionalId, custom: z.literal(false), variantId: z.string().min(1).max(64), quantity }),
  z.object({
    id: optionalId,
    custom: z.literal(true),
    title: z.string().trim().min(1, "Enter an item name").max(255),
    price: money,
    quantity,
    taxable: z.boolean(),
    requiresShipping: z.boolean(),
    weightGrams: z.number().int().min(0).max(10_000_000).default(0),
  }),
]);

export const draftDiscountSchema = z
  .object({
    title: optionalText(255),
    valueType: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
    value: z.number().int().min(1, "Enter a discount value").max(10_000_000_000),
  })
  .refine((d) => d.valueType !== "PERCENTAGE" || d.value <= 10_000, { message: "A percentage discount can't be more than 100%", path: ["value"] });

export const draftShippingSchema = z.object({ title: z.string().trim().min(1, "Enter a shipping rate name").max(255), price: money });

/**
 * "YYYY-MM-DD" (empty or null: no hold) → the last instant of that day, UTC. A merchant reserving
 * stock "until the 30th" means through the 30th, and the sweep that gives lapsed holds back compares
 * against exactly this instant — midnight would expire the hold before the day the control names.
 *
 * The precedent for storing the last instant of a named day is `AccessToken` expiry
 * (src/server/modules/api-tokens/index.ts, `expiryFromDay`). **Gift cards take the other route** —
 * they store midnight (gift-cards/admin.ts) and add a day when reading (gift-cards/index.ts) — so do
 * not describe this as "the rule gift cards use": the two store opposite ends of the same day.
 *
 * **The transform has to be idempotent, and that is not decoration.** The Server Action parses this
 * schema and hands `saveDraftOrder` the parsed *output*, which parses it again — so a `Date` must
 * come back through unchanged. Without the `z.date()` arm the second parse threw a raw ZodError the
 * moment a merchant actually picked a date, and the feature was unreachable from its only writer
 * while every test that called the service with a raw string passed. Pinned in
 * tests/integration/draft-holds.test.ts.
 *
 * Whether the date is far enough ahead to be worth holding is not asked here: only a *changed* date
 * has to be in the future, which `saveDraftOrder` checks, so a draft whose hold has already lapsed
 * can still be saved.
 */
const reserveInventoryUntilSchema = z
  .union([z.literal(""), z.iso.date("Enter a valid date"), z.date()])
  .nullish()
  .transform((v) => (v instanceof Date ? v : v ? new Date(`${v}T23:59:59.999Z`) : null));

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .max(255)
  .refine((v) => v === "" || z.email().safeParse(v).success, "Enter a valid email")
  .nullish()
  .transform((v) => v || null);

export const draftOrderInputSchema = z.object({
  lines: z.array(draftLineInputSchema).min(1, "Add at least one product or custom item").max(250, "A draft order can have up to 250 items"),
  customerId: optionalId,
  email: emailField,
  shippingAddress: addressInputSchema.nullable().default(null),
  discount: draftDiscountSchema.nullable().default(null),
  shipping: draftShippingSchema.nullable().default(null),
  note: optionalText(5000),
  tags: z
    .array(z.string().trim().min(1).max(255))
    .max(250)
    .default([])
    .transform((list) => list.filter((t, i) => list.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i)),
  /** the merchant's "Reserve stock until" date; null on every draft that does not hold stock */
  reserveInventoryUntil: reserveInventoryUntilSchema,
});
export type DraftOrderInput = z.input<typeof draftOrderInputSchema>;

export const draftInvoiceInputSchema = z.object({
  to: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  subject: optionalText(255),
  message: optionalText(5000),
});

// ───────────────────────── loading ─────────────────────────

const draftInclude = {
  lineItems: {
    orderBy: { position: "asc" },
    include: {
      variant: {
        select: {
          id: true,
          productId: true,
          inventoryItemId: true,
          inventoryPolicy: true,
          media: { select: { mediaFile: { select: { url: true } } } },
          product: {
            select: {
              id: true,
              title: true,
              vendor: true,
              isGiftCard: true,
              media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } },
              collections: { select: { collectionId: true } },
            },
          },
          inventoryItem: { select: { tracked: true, inventoryLevels: { select: { available: true } } } },
        },
      },
    },
  },
  customer: { include: { defaultAddress: true } },
  shippingAddress: true,
  order: { select: { id: true, name: true, statusPageToken: true, totalPrice: true } },
} satisfies Prisma.DraftOrderInclude;

type DraftRow = Prisma.DraftOrderGetPayload<{ include: typeof draftInclude }>;

/** Tax settings and rates in the shape the pricing engine wants. */
export async function loadDraftTaxContext(client: Client, storeId: string): Promise<DraftTaxContext> {
  const store = await client.store.findUniqueOrThrow({ where: { id: storeId }, select: { taxesIncluded: true, taxShipping: true, countryCode: true, provinceCode: true } });
  const rates = await client.taxRate.findMany({ where: { storeId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  const overrides = await client.taxOverride.findMany({ where: { storeId }, orderBy: { id: "asc" } });
  return {
    taxesIncluded: store.taxesIncluded,
    taxShipping: store.taxShipping,
    rates: rates.map((r) => ({ id: r.id, countryCode: r.countryCode, provinceCode: r.provinceCode, title: r.title, ratePpm: r.ratePpm })),
    overrides: overrides.map((o) => ({ collectionId: o.collectionId, isShipping: o.isShipping, countryCode: o.countryCode, provinceCode: o.provinceCode, ratePpm: o.ratePpm })),
    storeAddress: store.countryCode ? { countryCode: store.countryCode, provinceCode: store.provinceCode } : null,
  };
}

/** What a blank "Create order" editor needs to price lines as they are added. */
export async function getNewDraftContext(storeId: string) {
  const [taxContext, store] = await Promise.all([loadDraftTaxContext(db, storeId), db.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true, countryCode: true } })]);
  return { taxContext, currencyCode: store.currencyCode, defaultCountry: store.countryCode ?? "US" };
}

/** A draft counts as completed once it has an order, whatever its status column says. */
function isCompleted(d: { status: DraftStatus; completedAt: Date | null; order?: { id: string } | null }) {
  return d.status === "COMPLETED" || d.completedAt !== null || Boolean(d.order);
}

function appliedDiscountOf(d: { appliedDiscountTitle: string | null; appliedDiscountValueType: "PERCENTAGE" | "FIXED_AMOUNT" | null; appliedDiscountValue: number | null }): DraftAppliedDiscount | null {
  if (!d.appliedDiscountValueType || d.appliedDiscountValue == null) return null;
  return { title: d.appliedDiscountTitle, valueType: d.appliedDiscountValueType, value: d.appliedDiscountValue };
}

function shippingOf(d: { shippingLineTitle: string | null; shippingLinePrice: number | null }): DraftShipping | null {
  return d.shippingLineTitle != null && d.shippingLinePrice != null ? { title: d.shippingLineTitle, price: d.shippingLinePrice } : null;
}

const taxExemptOf = (d: DraftRow) => d.customer?.taxExempt ?? d.taxExempt;

function pricingFor(d: DraftRow, ctx: DraftTaxContext): DraftPricing {
  return priceDraft({
    lines: d.lineItems.map((l) => ({
      key: l.id,
      unitPrice: l.originalUnitPrice,
      quantity: l.quantity,
      taxable: l.taxable,
      isGiftCard: l.variant?.product.isGiftCard ?? false,
      collectionIds: l.variant?.product.collections.map((c) => c.collectionId) ?? [],
    })),
    discount: appliedDiscountOf(d),
    shipping: shippingOf(d),
    taxExempt: taxExemptOf(d),
    shippingAddress: d.shippingAddress?.countryCode ? { countryCode: d.shippingAddress.countryCode, provinceCode: d.shippingAddress.provinceCode } : null,
    tax: ctx,
  });
}

type AddressRow = { firstName: string | null; lastName: string | null; company: string | null; address1: string | null; address2: string | null; city: string | null; province: string | null; provinceCode: string | null; country: string | null; countryCode: string | null; zip: string | null; phone: string | null };

function toAddressInput(a: AddressRow | null): AddressInput | null {
  if (!a || !a.lastName || !a.address1 || !a.city || !a.countryCode) return null;
  return { firstName: a.firstName, lastName: a.lastName, company: a.company, address1: a.address1, address2: a.address2, city: a.city, province: a.province, provinceCode: a.provinceCode, country: a.country, countryCode: a.countryCode, zip: a.zip, phone: a.phone };
}

function toAddressForm(a: AddressRow | null): DraftAddressForm | null {
  if (!a) return null;
  return {
    firstName: a.firstName ?? "",
    lastName: a.lastName ?? "",
    company: a.company ?? "",
    address1: a.address1 ?? "",
    address2: a.address2 ?? "",
    city: a.city ?? "",
    provinceCode: a.provinceCode ?? "",
    countryCode: a.countryCode ?? "",
    zip: a.zip ?? "",
    phone: a.phone ?? "",
  };
}

const sameAddress = (a: AddressRow, b: AddressInput) =>
  (["firstName", "lastName", "company", "address1", "address2", "city", "province", "provinceCode", "country", "countryCode", "zip", "phone"] as const).every((k) => (a[k] ?? null) === (b[k] ?? null));

const fullName = (c: { firstName: string | null; lastName: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(" ") || null;

function customerSummary(c: DraftRow["customer"] & object): DraftCustomerSummary {
  return { id: c.id, name: fullName(c), email: c.email, phone: c.phone, taxExempt: c.taxExempt, numberOfOrders: c.numberOfOrders, defaultAddress: toAddressForm(c.defaultAddress) };
}

const sumAvailable = (levels: { available: number }[]) => levels.reduce((s, l) => s + l.available, 0);

function toEditorLine(l: DraftRow["lineItems"][number]): DraftEditorLine {
  const v = l.variant;
  return {
    key: l.id,
    id: l.id,
    // a line whose variant was deleted keeps its snapshot and is edited like a custom item
    custom: l.custom || !v,
    variantId: v?.id ?? null,
    productId: v?.productId ?? null,
    title: l.title,
    variantTitle: l.variantTitle,
    sku: l.sku,
    imageUrl: v?.media?.mediaFile.url ?? v?.product.media[0]?.mediaFile.url ?? null,
    unitPrice: l.originalUnitPrice,
    quantity: l.quantity,
    taxable: l.taxable,
    requiresShipping: l.requiresShipping,
    weightGrams: l.weightGrams,
    isGiftCard: v?.product.isGiftCard ?? false,
    collectionIds: v?.product.collections.map((c) => c.collectionId) ?? [],
    available: v?.inventoryItem.tracked ? sumAvailable(v.inventoryItem.inventoryLevels) : null,
    inventoryPolicy: v?.inventoryPolicy ?? "CONTINUE",
  };
}

function toEditorState(d: DraftRow): DraftEditorState {
  return {
    lines: d.lineItems.map(toEditorLine),
    customer: d.customer ? customerSummary(d.customer) : null,
    email: d.customer ? "" : (d.email ?? ""),
    shippingAddress: toAddressForm(d.shippingAddress),
    discount: appliedDiscountOf(d),
    shipping: shippingOf(d),
    note: d.note ?? "",
    tags: d.tags,
    // the stored instant is the last of its day, so the calendar date the control edits is its prefix
    reserveInventoryUntil: d.reserveInventoryUntil ? d.reserveInventoryUntil.toISOString().slice(0, 10) : null,
  };
}

async function lockDraft(tx: Tx, storeId: string, draftId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "DraftOrder" WHERE "id" = ${draftId} AND "storeId" = ${storeId} FOR UPDATE`;
  if (!rows[0]) throw new UserError("Draft order not found");
}

function logDraftEvent(tx: Tx, storeId: string, draftId: string, action: string, message: string, userId: string | null) {
  return tx.event.create({ data: { storeId, subjectType: "DRAFT_ORDER", subjectId: draftId, action, message, userId, attributeToUser: Boolean(userId) } });
}

// ───────────────────────── reads ─────────────────────────

export type DraftListQuery = { tab?: "all" | "open" | "invoice_sent" | "completed"; q?: string; page?: number; pageSize?: number };

const TAB_STATUS = { open: "OPEN", invoice_sent: "INVOICE_SENT", completed: "COMPLETED" } as const;

/** Admin drafts list: newest first, with totals priced on the fly. */
export async function listDraftOrders(storeId: string, query: DraftListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? 50, 250);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const number = q && /^#?d?\d+$/i.test(q) ? Number(q.replace(/^#?d?/i, "")) : null;
  const where: Prisma.DraftOrderWhereInput = {
    storeId,
    ...(query.tab && query.tab !== "all" ? { status: TAB_STATUS[query.tab] } : {}),
    ...(q
      ? {
          OR: [
            ...(number != null ? [{ number }] : []),
            { name: { contains: q, mode: "insensitive" as const } },
            { email: { contains: q, mode: "insensitive" as const } },
            { customer: { OR: [{ firstName: { contains: q, mode: "insensitive" as const } }, { lastName: { contains: q, mode: "insensitive" as const } }, { email: { contains: q, mode: "insensitive" as const } }] } },
          ],
        }
      : {}),
  };
  const [total, grouped, rows, ctx] = await Promise.all([
    db.draftOrder.count({ where }),
    db.draftOrder.groupBy({ by: ["status"], where: { storeId }, _count: { _all: true } }),
    db.draftOrder.findMany({ where, orderBy: { number: "desc" }, skip: (page - 1) * pageSize, take: pageSize, include: draftInclude }),
    loadDraftTaxContext(db, storeId),
  ]);
  const counts = { all: 0, OPEN: 0, INVOICE_SENT: 0, COMPLETED: 0 };
  for (const g of grouped) {
    counts[g.status] = g._count._all;
    counts.all += g._count._all;
  }
  return {
    total,
    page,
    pageSize,
    counts,
    rows: rows.map((d) => {
      const completed = isCompleted(d);
      return {
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
        status: (completed ? "COMPLETED" : d.status) as DraftStatus,
        currencyCode: d.currencyCode,
        // a redacted customer has no name and no email left, but the draft still holds the address
        // it was typed with: printing "No customer" for a row that has one is the thing to avoid
        customerName: d.customer ? (fullName(d.customer) ?? d.customer.email ?? d.email) : d.email,
        itemCount: d.lineItems.reduce((s, l) => s + l.quantity, 0),
        totalPrice: d.order ? d.order.totalPrice : pricingFor(d, ctx).totalPrice,
        orderId: d.order?.id ?? null,
        orderName: d.order?.name ?? null,
      };
    }),
  };
}

/** Everything the admin draft page needs, or null when the draft is not in this store. */
export async function getDraftOrderForEdit(storeId: string, draftId: string) {
  const draft = await db.draftOrder.findFirst({ where: { id: draftId, storeId }, include: draftInclude });
  if (!draft) return null;
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, include: { organization: { select: { slug: true } } } });
  const ctx = await loadDraftTaxContext(db, storeId);
  return {
    id: draft.id,
    name: draft.name,
    status: (isCompleted(draft) ? "COMPLETED" : draft.status) as DraftStatus,
    currencyCode: draft.currencyCode,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    invoiceSentAt: draft.invoiceSentAt,
    invoiceUrl: storefrontUrl(store.organization.slug, `/invoices/${draft.invoiceToken}`),
    defaultCountry: store.countryCode ?? "US",
    order: draft.order ? { id: draft.order.id, name: draft.order.name } : null,
    state: toEditorState(draft),
    pricing: pricingFor(draft, ctx),
    taxContext: ctx,
  };
}
export type DraftOrderForEdit = NonNullable<Awaited<ReturnType<typeof getDraftOrderForEdit>>>;

/** Products (not archived) matching a title or SKU, with their variants and stock, for the picker. */
export async function searchDraftProducts(storeId: string, q: string, take = 25): Promise<DraftPickerProduct[]> {
  const term = q.trim().slice(0, 100);
  const products = await db.product.findMany({
    where: {
      storeId,
      status: { not: "ARCHIVED" },
      ...(term ? { OR: [{ title: { contains: term, mode: "insensitive" } }, { variants: { some: { sku: { contains: term, mode: "insensitive" } } } }] } : {}),
    },
    orderBy: { title: "asc" },
    take,
    select: {
      id: true,
      title: true,
      status: true,
      isGiftCard: true,
      media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } },
      collections: { select: { collectionId: true } },
      variants: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          title: true,
          sku: true,
          price: true,
          taxable: true,
          inventoryPolicy: true,
          media: { select: { mediaFile: { select: { url: true } } } },
          inventoryItem: { select: { tracked: true, requiresShipping: true, weightGrams: true, inventoryLevels: { select: { available: true } } } },
        },
      },
    },
  });
  return products.map((p) => {
    const imageUrl = p.media[0]?.mediaFile.url ?? null;
    const collectionIds = p.collections.map((c) => c.collectionId);
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      imageUrl,
      variants: p.variants.map((v) => ({
        id: v.id,
        title: v.title === "Default Title" ? null : v.title,
        sku: v.sku,
        price: v.price,
        taxable: v.taxable,
        requiresShipping: v.inventoryItem.requiresShipping,
        weightGrams: v.inventoryItem.weightGrams,
        isGiftCard: p.isGiftCard,
        collectionIds,
        imageUrl: v.media?.mediaFile.url ?? imageUrl,
        available: v.inventoryItem.tracked ? sumAvailable(v.inventoryItem.inventoryLevels) : null,
        inventoryPolicy: v.inventoryPolicy,
      })),
    };
  });
}

/** Store customers matching a name or email, for the customer picker. */
export async function searchDraftCustomers(storeId: string, q: string, take = 8): Promise<DraftCustomerSummary[]> {
  const term = q.trim().slice(0, 100);
  const words = term.split(/\s+/).filter(Boolean).slice(0, 3);
  const rows = await db.customer.findMany({
    where: {
      storeId,
      ...(words.length
        ? {
            AND: words.map((w) => ({
              OR: [{ email: { contains: w, mode: "insensitive" as const } }, { firstName: { contains: w, mode: "insensitive" as const } }, { lastName: { contains: w, mode: "insensitive" as const } }, { phone: { contains: w } }],
            })),
          }
        : {}),
    },
    orderBy: [{ updatedAt: "desc" }],
    take,
    include: { defaultAddress: true },
  });
  return rows.map(customerSummary);
}

// ───────────────────────── writes ─────────────────────────

type LineInput = z.output<typeof draftLineInputSchema>;
type PreviousLine = { id: string; custom: boolean; variantId: string | null; title: string; variantTitle: string | null; sku: string | null; originalUnitPrice: number; taxable: boolean; requiresShipping: boolean; weightGrams: number };

/**
 * Line rows to store. Catalog lines snapshot the variant (title, price, SKU, tax and shipping flags,
 * weight) when first added and keep that snapshot on later saves; custom lines take what was typed.
 */
async function buildLineRows(tx: Tx, storeId: string, lines: LineInput[], previous: PreviousLine[]) {
  const prevById = new Map(previous.map((p) => [p.id, p]));
  const kept = (l: LineInput) => {
    const prev = l.id ? prevById.get(l.id) : undefined;
    return prev && !l.custom && !prev.custom && prev.variantId === l.variantId ? prev : undefined;
  };
  const variantIds = [...new Set(lines.flatMap((l) => (!l.custom && !kept(l) ? [l.variantId] : [])))];
  const variants = variantIds.length
    ? await tx.productVariant.findMany({
        where: { storeId, id: { in: variantIds }, product: { status: { not: "ARCHIVED" } } },
        select: { id: true, title: true, sku: true, price: true, taxable: true, product: { select: { title: true } }, inventoryItem: { select: { requiresShipping: true, weightGrams: true } } },
      })
    : [];
  const byId = new Map(variants.map((v) => [v.id, v]));
  const usedIds = new Set<string>();
  return lines.map((l) => {
    const prev = l.id ? prevById.get(l.id) : undefined;
    const id = prev && !usedIds.has(prev.id) && (l.custom || kept(l)) ? prev.id : undefined;
    if (id) usedIds.add(id);
    if (l.custom) {
      return { id, custom: true, variantId: null, title: l.title, variantTitle: null, sku: null, quantity: l.quantity, originalUnitPrice: l.price, taxable: l.taxable, requiresShipping: l.requiresShipping, weightGrams: l.weightGrams };
    }
    const snap = kept(l);
    if (snap) {
      return { id, custom: false, variantId: l.variantId, title: snap.title, variantTitle: snap.variantTitle, sku: snap.sku, quantity: l.quantity, originalUnitPrice: snap.originalUnitPrice, taxable: snap.taxable, requiresShipping: snap.requiresShipping, weightGrams: snap.weightGrams };
    }
    const v = byId.get(l.variantId);
    if (!v) throw new UserError("A product in this order is no longer available. Remove it and try again.");
    return {
      id: undefined,
      custom: false,
      variantId: v.id,
      title: v.product.title,
      variantTitle: v.title === "Default Title" ? null : v.title,
      sku: v.sku,
      quantity: l.quantity,
      originalUnitPrice: v.price,
      taxable: v.taxable,
      requiresShipping: v.inventoryItem.requiresShipping,
      weightGrams: v.inventoryItem.weightGrams,
    };
  });
}

/** What a draft copies off its customer: the contact and the tax flag the pricing needs. */
const customerContact = { id: true, email: true, phone: true, taxExempt: true } as const;

// ───────────────────────── stock holds ─────────────────────────

type LineRow = Awaited<ReturnType<typeof buildLineRows>>[number];

/**
 * Where a draft's stock would be taken from, if it were an order right now: the same routing
 * (`routeLines` over `indexStock`) `placeOrder` runs, over the lines about to be stored, summed per
 * (inventory item, location) the way the checkout snapshot does it.
 *
 * Custom lines and untracked variants have no stock to hold and are carried only so routing sees the
 * whole order — a line that needs no stock never produces an allocation.
 */
async function draftAllocations(tx: Tx, storeId: string, rows: LineRow[]) {
  const variantIds = [...new Set(rows.flatMap((r) => (r.custom || !r.variantId ? [] : [r.variantId])))];
  const variants = variantIds.length
    ? await tx.productVariant.findMany({
        where: { storeId, id: { in: variantIds } },
        select: { id: true, inventoryItemId: true, inventoryPolicy: true, inventoryItem: { select: { tracked: true } }, title: true, product: { select: { title: true } } },
      })
    : [];
  const byId = new Map(variants.map((v) => [v.id, v]));
  const lines = rows.map((r) => {
    const v = r.variantId ? byId.get(r.variantId) : undefined;
    const tracked = v?.inventoryItem.tracked ?? false;
    return {
      inventoryItemId: tracked ? v!.inventoryItemId : null,
      quantity: r.quantity,
      tracked,
      inventoryPolicy: v?.inventoryPolicy ?? ("CONTINUE" as const),
      requiresShipping: r.requiresShipping,
    };
  });
  const itemIds = await lockStockRows(tx, storeId, lines.map((l) => l.inventoryItemId));
  if (!itemIds.length) return { allocations: [] as Allocation[], strict: new Set<string>(), titles: new Map<string, string>() };

  const [locations, levels] = await Promise.all([
    tx.location.findMany({ where: { storeId }, select: { id: true, isActive: true, fulfillsOnlineOrders: true, fulfillmentPriority: true, isDefault: true } }),
    tx.inventoryLevel.findMany({ where: { storeId, inventoryItemId: { in: itemIds } }, select: { inventoryItemId: true, locationId: true, available: true } }),
  ]);
  if (!locations.length) throw new UserError("Add a location before reserving stock");

  const groups = routeLines({ lines, locations, stock: indexStock(levels) });
  const allocations = new Map<string, Allocation>();
  for (const g of groups) {
    for (const l of g.lines) {
      if (!l.tracked || !l.inventoryItemId) continue;
      const key = `${l.inventoryItemId}:${g.locationId}`;
      const a = allocations.get(key) ?? { inventoryItemId: l.inventoryItemId, locationId: g.locationId, quantity: 0 };
      a.quantity += l.quantity;
      allocations.set(key, a);
    }
  }
  return {
    allocations: [...allocations.values()],
    // only a DENY item may refuse the hold; CONTINUE has already said `available` may go negative
    strict: new Set(variants.filter((v) => v.inventoryItem.tracked && v.inventoryPolicy === "DENY").map((v) => v.inventoryItemId)),
    titles: new Map(variants.map((v) => [v.inventoryItemId, v.title && v.title !== "Default Title" ? `${v.product.title} (${v.title})` : v.product.title])),
  };
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Bring the draft's stock hold in line with the date on the form. Answers two things: whether stock
 * moved, and **the date the hold is actually keeping** — which is what gets stored, so the card can
 * never promise a reservation that was not taken. Four states, one rule each:
 *
 *  - no date, an open hold → give the units back;
 *  - a date, no open hold → take one, as long as the date is still ahead (a lapsed hold's date is
 *    history the merchant has not cleared, not an instruction to hold again in the past);
 *  - a date, an open hold, the date moved → move the hold's expiry with it, moving no stock;
 *  - anything else → nothing at all.
 *
 * The one case where `heldUntil` is not the date that came in: a draft with **nothing to reserve** —
 * only custom lines, or only untracked variants. `draftAllocations` produces no allocations, so
 * there is no hold and there never will be for that date; storing it anyway made the editor read
 * "Reserve stock until <date>" over an order holding nothing, for ever.
 *
 * Deliberately not here: re-reserving because the *lines* changed. A hold covers the units it took
 * when it was taken, and `placeOrder` reconciles any difference at completion — it commits what the
 * hold holds, takes the rest from `available` and gives back whatever the order did not use. Moving
 * stock on every edit of an unrelated field would be the alternative.
 */
async function syncInventoryHold(
  tx: Tx,
  storeId: string,
  draftId: string,
  rows: LineRow[],
  until: Date | null,
  before: Date | null,
  userId: string | null,
): Promise<{ movedStock: boolean; heldUntil: Date | null }> {
  const open = await tx.inventoryReservation.count({ where: { storeId, draftOrderId: draftId, consumedAt: null, releasedAt: null } });
  if (!until) {
    if (!open) return { movedStock: false, heldUntil: null };
    await releaseDraftOrderReservations(tx, storeId, draftId);
    await logDraftEvent(tx, storeId, draftId, "stock_released", "The stock reserved for this order was released", userId);
    return { movedStock: true, heldUntil: null };
  }
  if (!open) {
    // already lapsed: the date stays on the draft as the history of a hold that ended
    if (until.getTime() <= Date.now()) return { movedStock: false, heldUntil: until };
    const { allocations, strict, titles } = await draftAllocations(tx, storeId, rows);
    if (!allocations.length) return { movedStock: false, heldUntil: null };
    await reserveForDraftOrder(tx, storeId, draftId, allocations, { expiresAt: until, strict, titles });
    await logDraftEvent(tx, storeId, draftId, "stock_reserved", `Stock was reserved for this order until ${dayOf(until)}`, userId);
    return { movedStock: true, heldUntil: until };
  }
  if (before && before.getTime() === until.getTime()) return { movedStock: false, heldUntil: until };
  await retimeDraftOrderReservations(tx, storeId, draftId, until);
  await logDraftEvent(tx, storeId, draftId, "stock_reserved", `The stock reserved for this order now runs until ${dayOf(until)}`, userId);
  return { movedStock: false, heldUntil: until };
}

/** Create (draftId null) or update a draft order. Completed drafts are read-only. */
export async function saveDraftOrder(storeId: string, draftId: string | null, raw: unknown, userId: string | null): Promise<{ id: string; name: string }> {
  const input = draftOrderInputSchema.parse(raw);
  const saved = await db.$transaction(async (tx) => {
    let existing: { id: string; name: string; lineItems: PreviousLine[]; shippingAddress: AddressRow | null; shippingAddressId: string | null; reserveInventoryUntil: Date | null } | null = null;
    if (draftId) {
      await lockDraft(tx, storeId, draftId);
      const row = await tx.draftOrder.findFirst({ where: { id: draftId, storeId }, include: { lineItems: true, shippingAddress: true, order: { select: { id: true } } } });
      if (!row) throw new UserError("Draft order not found");
      if (isCompleted(row)) throw new UserError("This draft order has been completed and can no longer be edited");
      existing = row;
    }

    /*
     * The customer: the one picked, else an existing customer with the typed email (created at
     * completion otherwise).
     *
     * The typed address is matched with `=` on `lower("email")` through findCustomerIdByEmail, not
     * with Prisma's `mode: "insensitive"`. That compiles to ILIKE with what the merchant typed as
     * the pattern, and `_` and `%` are ordinary characters in a local part — so typing
     * `a_b@example.com` attached the store's `axb@example.com`, and with them the phone number and
     * tax exemption copied into `data` below, to somebody else's order.
     */
    const typedMatchId = input.customerId ? null : await findCustomerIdByEmail(tx, storeId, input.email);
    const customer = input.customerId
      ? await tx.customer.findFirst({ where: { id: input.customerId, storeId }, select: customerContact })
      : typedMatchId
        ? await tx.customer.findUnique({ where: { id: typedMatchId }, select: customerContact })
        : null;
    if (input.customerId && !customer) throw new UserError("Customer not found");

    const rows = await buildLineRows(tx, storeId, input.lines, existing?.lineItems ?? []);

    let shippingAddressId: string | null = null;
    if (input.shippingAddress) {
      shippingAddressId =
        existing?.shippingAddress && existing.shippingAddressId && sameAddress(existing.shippingAddress, input.shippingAddress)
          ? existing.shippingAddressId
          : (await snapshotAddress(tx, storeId, input.shippingAddress)).id;
    }

    const data = {
      customerId: customer?.id ?? null,
      email: customer?.email ?? input.email,
      phone: customer?.phone ?? null,
      note: input.note,
      tags: input.tags,
      shippingAddressId,
      taxExempt: customer?.taxExempt ?? false,
      appliedDiscountTitle: input.discount?.title ?? null,
      appliedDiscountValueType: input.discount?.valueType ?? null,
      appliedDiscountValue: input.discount?.value ?? null,
      shippingLineTitle: input.shipping?.title ?? null,
      shippingLinePrice: input.shipping?.price ?? null,
      reserveInventoryUntil: input.reserveInventoryUntil,
    };

    // only a date the merchant just chose has to be ahead: a draft whose hold already lapsed still
    // saves, with the date it lapsed on, until they clear or move it
    const heldUntil = existing?.reserveInventoryUntil ?? null;
    const movedDate = (input.reserveInventoryUntil?.getTime() ?? null) !== (heldUntil?.getTime() ?? null);
    if (movedDate && input.reserveInventoryUntil && input.reserveInventoryUntil.getTime() <= Date.now()) {
      throw new UserError("Choose a date in the future to reserve stock until");
    }

    let id: string;
    let name: string;
    if (existing) {
      await tx.draftOrder.update({ where: { id: existing.id }, data });
      await tx.draftOrderLineItem.deleteMany({ where: { storeId, draftOrderId: existing.id } });
      id = existing.id;
      name = existing.name;
    } else {
      const store = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true } });
      const numbered = await allocateDraftOrderNumber(tx, storeId);
      const created = await tx.draftOrder.create({ data: { storeId, number: numbered.number, name: numbered.name, currencyCode: store.currencyCode, createdByUserId: userId, ...data } });
      id = created.id;
      name = created.name;
      await logDraftEvent(tx, storeId, id, "created", "Draft order was created", userId);
    }
    await tx.draftOrderLineItem.createMany({ data: rows.map((r, position) => ({ ...r, storeId, draftOrderId: id, position })) });
    const hold = await syncInventoryHold(tx, storeId, id, rows, input.reserveInventoryUntil, heldUntil, userId);
    // the column says what is held, not what was typed: a draft with nothing reservable in it keeps
    // no date, so the editor never shows a reservation that was never taken
    if ((hold.heldUntil?.getTime() ?? null) !== (input.reserveInventoryUntil?.getTime() ?? null)) {
      await tx.draftOrder.update({ where: { id }, data: { reserveInventoryUntil: hold.heldUntil } });
    }
    return { id, name, movedStock: hold.movedStock };
  }, TX);
  // a hold takes units out of `available`, which is what the storefront sells from
  if (saved.movedStock) invalidate(tags.products(storeId));
  return { id: saved.id, name: saved.name };
}

/** Delete drafts that are not completed; returns how many were deleted. */
export async function deleteDraftOrders(storeId: string, ids: string[]) {
  if (ids.length === 0) return 0;
  const { count, released } = await db.$transaction(async (tx) => {
    // resolved first, because the filter below deletes fewer drafts than were asked for and only
    // the ones that actually go may lose their metafields
    const deletable = await tx.draftOrder.findMany({
      where: { storeId, id: { in: ids }, status: { not: "COMPLETED" }, completedAt: null, order: { is: null } },
      select: { id: true },
    });
    const deletableIds = deletable.map((d) => d.id);
    if (deletableIds.length === 0) return { count: 0, released: 0 };
    // before the rows go, not after: InventoryReservation cascades from the draft, so deleting first
    // would take the hold's rows away with the units still missing from `available`
    let released = 0;
    for (const id of deletableIds) released += await releaseDraftOrderReservations(tx, storeId, id);
    const res = await tx.draftOrder.deleteMany({ where: { storeId, id: { in: deletableIds } } });
    // a draft order has no metafield card in the admin yet, but its owner type accepts values and
    // metafields have a polymorphic owner, so nothing in the database would take them away
    await deleteOwnerMetafields(tx, storeId, "DRAFTORDER", deletableIds);
    return { count: res.count, released };
  }, TX);
  if (released) invalidate(tags.products(storeId));
  return count;
}

/** Queue the invoice email (links to {storefront}/invoices/{invoiceToken}) and mark the draft as sent. */
export async function sendDraftInvoice(storeId: string, draftId: string, raw: unknown, userId: string | null) {
  const input = draftInvoiceInputSchema.parse(raw);
  await db.$transaction(async (tx) => {
    await lockDraft(tx, storeId, draftId);
    const draft = await tx.draftOrder.findFirst({ where: { id: draftId, storeId }, select: { id: true, status: true, completedAt: true, email: true, order: { select: { id: true } }, _count: { select: { lineItems: true } } } });
    if (!draft) throw new UserError("Draft order not found");
    if (isCompleted(draft)) throw new UserError("This draft order has already been completed");
    if (!draft._count.lineItems) throw new UserError("Add at least one product or custom item before sending an invoice");
    const payload = { kind: "DRAFT_ORDER_INVOICE", draftOrderId: draft.id, to: input.to, ...(input.subject ? { subject: input.subject } : {}), message: input.message } satisfies EmailJobPayload;
    await enqueue(tx, "SEND_EMAIL", payload, { storeId });
    await tx.draftOrder.update({ where: { id: draft.id }, data: { status: "INVOICE_SENT", invoiceSentAt: new Date(), email: draft.email ?? input.to } });
    await logDraftEvent(tx, storeId, draft.id, "invoice_sent", `Invoice was sent to ${input.to}`, userId);
  }, TX);
  kickJobs();
}

export type CompleteDraftOptions = {
  /** true: the order waits for a manual payment; false: record it as paid */
  paymentPending: boolean;
  providerId?: string | null;
  /** manual gateway shown on the order (default "Payment pending") */
  gatewayName?: string | null;
};

function buildPlaceOrderInput(draft: DraftRow, ctx: DraftTaxContext, holdUnpaid: boolean, opts: CompleteDraftOptions, userId: string | null): PlaceOrderInput {
  const pricing = pricingFor(draft, ctx);
  const discount = appliedDiscountOf(draft);
  const shipping = shippingOf(draft);
  const applications: PlaceOrderDiscountApplication[] =
    discount && pricing.discountAmount > 0
      ? [
          {
            index: 0,
            type: "MANUAL",
            discountId: null,
            title: discount.title ?? "Custom discount",
            code: null,
            description: null,
            discountClass: "ORDER",
            allocationMethod: "ACROSS",
            targetSelection: "ALL",
            targetType: "LINE_ITEM",
            valueType: discount.valueType,
            percentageBps: discount.valueType === "PERCENTAGE" ? discount.value : null,
            amount: discount.valueType === "FIXED_AMOUNT" ? discount.value : null,
          },
        ]
      : [];
  return {
    storeId: draft.storeId,
    currencyCode: draft.currencyCode,
    taxesIncluded: ctx.taxesIncluded,
    taxExempt: taxExemptOf(draft),
    email: draft.email ?? draft.customer?.email ?? null,
    phone: draft.phone ?? draft.customer?.phone ?? null,
    customerId: draft.customerId,
    acceptsMarketing: false,
    shippingAddress: toAddressInput(draft.shippingAddress),
    billingAddress: null,
    lines: draft.lineItems.map((l) => {
      const v = l.variant;
      return {
        key: l.id,
        variantId: v?.id ?? null,
        productId: v?.productId ?? null,
        title: l.title,
        variantTitle: l.variantTitle,
        sku: l.sku,
        vendor: v?.product.vendor || null,
        imageUrl: v?.media?.mediaFile.url ?? v?.product.media[0]?.mediaFile.url ?? null,
        quantity: l.quantity,
        unitPrice: l.originalUnitPrice,
        discountedTotal: l.originalUnitPrice * l.quantity,
        taxable: l.taxable,
        requiresShipping: l.requiresShipping,
        weightGrams: l.weightGrams,
        inventoryItemId: v?.inventoryItemId ?? null,
        tracked: v?.inventoryItem.tracked ?? false,
        inventoryPolicy: v?.inventoryPolicy ?? "CONTINUE",
        // a gift card bought through a draft is issued like one bought at checkout, once paid
        isGiftCard: v?.product.isGiftCard ?? false,
      };
    }),
    applications,
    allocations: applications.length ? pricing.lines.filter((l) => l.discount > 0).map((l) => ({ applicationIndex: 0, lineKey: l.key, amount: l.discount })) : [],
    shipping: shipping
      ? { title: shipping.title, code: "custom", handle: null, deliveryMethodType: "SHIPPING", pickupLocationId: null, originalPrice: shipping.price, discountedPrice: shipping.price, custom: true }
      : null,
    taxLines: pricing.taxLines.map((t) => ({ lineKey: t.lineId, title: t.title, ratePpm: t.ratePpm, price: t.price, taxRateId: t.taxRateId })),
    payment: opts.paymentPending ? { kind: "manual", providerId: opts.providerId ?? null, gatewayName: opts.gatewayName || "Payment pending" } : { kind: "paid", gatewayName: "Manual" },
    expectedTotal: pricing.totalPrice,
    note: draft.note,
    tags: draft.tags,
    sourceName: "draft_order",
    draftOrderId: draft.id,
    createdByUserId: userId ?? draft.createdByUserId,
    paymentTaken: false,
    holdUnpaid: opts.paymentPending && holdUnpaid,
  };
}

/**
 * Turn a draft into an order through placeOrder (stock for tracked DENY items is checked there
 * and a shortfall throws a UserError). The draft is locked so it can only complete once.
 */
export async function completeDraftOrder(storeId: string, draftId: string, opts: CompleteDraftOptions, userId: string | null): Promise<PlacedOrder> {
  const placed = await db.$transaction(async (tx) => {
    await lockDraft(tx, storeId, draftId);
    const draft = await tx.draftOrder.findFirst({ where: { id: draftId, storeId }, include: draftInclude });
    if (!draft) throw new UserError("Draft order not found");
    if (isCompleted(draft)) throw new UserError("This draft order has already been completed");
    if (!draft.lineItems.length) throw new UserError("Add at least one product or custom item before creating the order");
    const ctx = await loadDraftTaxContext(tx, storeId);
    const store = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { checkoutSettings: true } });
    const holdUnpaid = readCheckoutSettings(store.checkoutSettings).holdUnpaidFulfillment;
    return placeOrder(tx, buildPlaceOrderInput(draft, ctx, holdUnpaid, opts, userId));
  }, TX);
  afterOrderPlaced(storeId);
  return placed;
}

// ───────────────────────── storefront invoice ─────────────────────────

/** The buyer-facing invoice for a token, or null when there is no such draft in this store. */
export async function getDraftInvoice(storeId: string, token: string) {
  if (!token || token.length > 64) return null;
  const draft = await db.draftOrder.findFirst({ where: { storeId, invoiceToken: token }, include: draftInclude });
  if (!draft) return null;
  if (isCompleted(draft)) return { completed: true as const, name: draft.name, orderStatusToken: draft.order?.statusPageToken ?? null };
  const [ctx, provider] = await Promise.all([loadDraftTaxContext(db, storeId), firstManualProvider(storeId)]);
  const pricing = pricingFor(draft, ctx);
  return {
    completed: false as const,
    name: draft.name,
    currencyCode: draft.currencyCode,
    email: draft.email ?? draft.customer?.email ?? null,
    lines: draft.lineItems.map((l) => {
      const e = toEditorLine(l);
      return { id: l.id, title: l.title, variantTitle: l.variantTitle, quantity: l.quantity, unitPrice: l.originalUnitPrice, total: l.originalUnitPrice * l.quantity, imageUrl: e.imageUrl };
    }),
    discount: appliedDiscountOf(draft),
    shipping: shippingOf(draft),
    shippingAddress: toAddressForm(draft.shippingAddress),
    pricing,
    payment: provider ? { name: provider.name, instructions: provider.instructions || provider.additionalDetails } : null,
  };
}

function firstManualProvider(storeId: string) {
  return db.paymentProvider.findFirst({ where: { storeId, kind: "MANUAL", enabled: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
}

/** Buyer completes an invoice: the order is placed with payment pending on the store's first manual method. */
export async function completeDraftInvoice(storeId: string, token: string): Promise<PlacedOrder> {
  const draft = token && token.length <= 64 ? await db.draftOrder.findFirst({ where: { storeId, invoiceToken: token }, select: { id: true } }) : null;
  if (!draft) throw new UserError("This invoice doesn't exist");
  const provider = await firstManualProvider(storeId);
  return completeDraftOrder(storeId, draft.id, { paymentPending: true, providerId: provider?.id ?? null, gatewayName: provider?.name ?? null }, null);
}
