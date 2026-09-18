import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { discountInputSchema, discountStatus, kindOf, normalizeCode, type DiscountInput } from "@/lib/schemas/discount";
import { deleteOwnerMetafields } from "@/server/modules/metafields/owners";

const CLASS_FOR = { AMOUNT_OFF_PRODUCTS: "PRODUCT", AMOUNT_OFF_ORDER: "ORDER", BUY_X_GET_Y: "PRODUCT", FREE_SHIPPING: "SHIPPING" } as const;
const TYPE_FOR = { AMOUNT_OFF_PRODUCTS: "BASIC", AMOUNT_OFF_ORDER: "BASIC", BUY_X_GET_Y: "BXGY", FREE_SHIPPING: "FREE_SHIPPING" } as const;

/** Create or update a discount with its code, entitled items and eligible customers. */
export async function saveDiscount(storeId: string, discountId: string | null, raw: DiscountInput | unknown, userId?: string | null) {
  const input = discountInputSchema.parse(raw);
  const code = input.method === "CODE" ? input.code.trim() : null;
  if (code) {
    const clash = await db.discountRedeemCode.findFirst({ where: { storeId, codeNormalized: normalizeCode(code), ...(discountId ? { discountId: { not: discountId } } : {}) } });
    if (clash) throw new UserError(`The code ${code} is already used by another discount`);
  }
  const isOrder = input.kind === "AMOUNT_OFF_ORDER";
  const isShipping = input.kind === "FREE_SHIPPING";
  const isBxgy = input.kind === "BUY_X_GET_Y";
  const valueType = isShipping ? null : isBxgy ? (input.amount ? "FIXED_AMOUNT" : "PERCENTAGE") : input.valueType;

  const data = {
    title: input.method === "CODE" ? code! : input.title,
    method: input.method,
    type: TYPE_FOR[input.kind],
    discountClass: CLASS_FOR[input.kind],
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    usageLimit: input.method === "CODE" ? input.usageLimit : null,
    appliesOncePerCustomer: input.appliesOncePerCustomer,
    usesPerOrderLimit: isBxgy ? input.usesPerOrderLimit : null,
    combinesWithProductDiscounts: input.combinesWithProductDiscounts,
    combinesWithOrderDiscounts: input.combinesWithOrderDiscounts,
    combinesWithShippingDiscounts: input.combinesWithShippingDiscounts,
    customerSelectionType: input.customerSelectionType,
    minimumRequirementType: isBxgy ? ("NONE" as const) : input.minimumRequirementType,
    minimumSubtotal: input.minimumRequirementType === "SUBTOTAL" ? input.minimumSubtotal : null,
    minimumQuantity: input.minimumRequirementType === "QUANTITY" ? input.minimumQuantity : null,
    customerGetsItemsType: isOrder || isShipping ? ("ALL" as const) : input.customerGets.type,
    valueType,
    percentageBps: valueType === "PERCENTAGE" ? input.percentageBps : null,
    amount: valueType === "FIXED_AMOUNT" ? input.amount : null,
    appliesOnEachItem: input.kind === "AMOUNT_OFF_PRODUCTS" && input.valueType === "FIXED_AMOUNT" ? input.appliesOnEachItem : false,
    customerGetsQuantity: isBxgy ? input.customerGetsQuantity : null,
    customerBuysItemsType: isBxgy ? (input.customerBuys?.type ?? null) : null,
    customerBuysValueType: isBxgy ? input.customerBuysValueType : null,
    customerBuysQuantity: isBxgy && input.customerBuysValueType === "QUANTITY" ? input.customerBuysQuantity : null,
    customerBuysAmount: isBxgy && input.customerBuysValueType === "PURCHASE_AMOUNT" ? input.customerBuysAmount : null,
    maximumShippingPrice: isShipping ? input.maximumShippingPrice : null,
    destinationSelectionType: isShipping ? input.destinationSelectionType : ("ALL" as const),
    destinationCountryCodes: isShipping && input.destinationSelectionType === "COUNTRIES" ? input.destinationCountryCodes : [],
    includeRestOfWorld: isShipping && input.destinationSelectionType === "COUNTRIES" ? input.includeRestOfWorld : false,
  } satisfies Prisma.DiscountUncheckedCreateInput | Omit<Prisma.DiscountUncheckedCreateInput, "storeId">;

  const saved = await db.$transaction(async (tx) => {
    const discount = discountId
      ? await tx.discount.update({ where: { id: discountId, storeId }, data })
      : await tx.discount.create({ data: { storeId, ...data } });

    // code (one code per discount in this admin; bulk codes can be added later)
    if (code) {
      const existing = await tx.discountRedeemCode.findFirst({ where: { discountId: discount.id } });
      if (existing) await tx.discountRedeemCode.update({ where: { id: existing.id }, data: { code, codeNormalized: normalizeCode(code) } });
      else await tx.discountRedeemCode.create({ data: { storeId, discountId: discount.id, code, codeNormalized: normalizeCode(code) } });
    } else {
      await tx.discountRedeemCode.deleteMany({ where: { discountId: discount.id } });
    }

    // entitled (gets) and prerequisite (buys) items, validated against this store
    await tx.discountItem.deleteMany({ where: { discountId: discount.id } });
    const itemRows: Prisma.DiscountItemCreateManyInput[] = [];
    const addItems = async (role: "CUSTOMER_GETS" | "CUSTOMER_BUYS", sel: DiscountInput["customerGets"] | null) => {
      if (!sel || sel.type === "ALL") return;
      if (sel.type === "PRODUCTS") {
        const ok = await tx.product.findMany({ where: { storeId, id: { in: sel.productIds } }, select: { id: true } });
        itemRows.push(...ok.map((p) => ({ storeId, discountId: discount.id, role, productId: p.id })));
      } else {
        const ok = await tx.collection.findMany({ where: { storeId, id: { in: sel.collectionIds } }, select: { id: true } });
        itemRows.push(...ok.map((c) => ({ storeId, discountId: discount.id, role, collectionId: c.id })));
      }
    };
    if (input.kind === "AMOUNT_OFF_PRODUCTS" || isBxgy) await addItems("CUSTOMER_GETS", input.customerGets);
    if (isBxgy) await addItems("CUSTOMER_BUYS", input.customerBuys);
    if (itemRows.length) await tx.discountItem.createMany({ data: itemRows });

    await tx.discountCustomer.deleteMany({ where: { discountId: discount.id } });
    if (input.customerSelectionType === "CUSTOMERS") {
      const ok = await tx.customer.findMany({ where: { storeId, id: { in: input.customerIds } }, select: { id: true } });
      if (ok.length) await tx.discountCustomer.createMany({ data: ok.map((c) => ({ storeId, discountId: discount.id, customerId: c.id })) });
    }

    await tx.event.create({
      data: { storeId, subjectType: "DISCOUNT", subjectId: discount.id, action: discountId ? "update" : "create", message: `Discount "${discount.title}" was ${discountId ? "updated" : "created"}`, userId: userId ?? null },
    });
    return discount;
  });
  invalidate(tags.store(storeId));
  return saved;
}

export async function listDiscounts(storeId: string, opts: { q?: string; status?: "ACTIVE" | "SCHEDULED" | "EXPIRED" } = {}) {
  const now = new Date();
  const q = opts.q?.trim();
  const rows = await db.discount.findMany({
    where: {
      storeId,
      ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { codes: { some: { code: { contains: q, mode: "insensitive" } } } }] } : {}),
      ...(opts.status === "ACTIVE" ? { startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } : {}),
      ...(opts.status === "SCHEDULED" ? { startsAt: { gt: now } } : {}),
      ...(opts.status === "EXPIRED" ? { endsAt: { lte: now } } : {}),
    },
    orderBy: { updatedAt: "desc" },
    include: { codes: { take: 1 } },
  });
  return rows.map((d) => ({ ...d, kind: kindOf(d), status: discountStatus(d, now), code: d.codes[0]?.code ?? null }));
}

export async function getDiscountForEdit(storeId: string, discountId: string) {
  const d = await db.discount.findFirst({
    where: { id: discountId, storeId },
    include: {
      codes: { take: 1 },
      items: { include: { product: { select: { id: true, title: true } }, collection: { select: { id: true, title: true } } } },
      customers: { include: { customer: { select: { id: true, email: true, firstName: true, lastName: true } } } },
    },
  });
  if (!d) return null;
  const items = (role: "CUSTOMER_GETS" | "CUSTOMER_BUYS", type: string | null) => ({
    type: (type ?? "ALL") as "ALL" | "PRODUCTS" | "COLLECTIONS",
    productIds: d.items.filter((i) => i.role === role && i.productId).map((i) => i.productId!),
    collectionIds: d.items.filter((i) => i.role === role && i.collectionId).map((i) => i.collectionId!),
  });
  const input: DiscountInput = {
    kind: kindOf(d),
    method: d.method,
    code: d.codes[0]?.code ?? "",
    title: d.title,
    valueType: d.valueType ?? "PERCENTAGE",
    percentageBps: d.percentageBps,
    amount: d.amount,
    appliesOnEachItem: d.appliesOnEachItem,
    customerGets: items("CUSTOMER_GETS", d.customerGetsItemsType),
    customerGetsQuantity: d.customerGetsQuantity,
    customerBuys: d.type === "BXGY" ? items("CUSTOMER_BUYS", d.customerBuysItemsType) : null,
    customerBuysValueType: d.customerBuysValueType ?? "QUANTITY",
    customerBuysQuantity: d.customerBuysQuantity,
    customerBuysAmount: d.customerBuysAmount,
    usesPerOrderLimit: d.usesPerOrderLimit,
    minimumRequirementType: d.minimumRequirementType,
    minimumSubtotal: d.minimumSubtotal,
    minimumQuantity: d.minimumQuantity,
    customerSelectionType: d.customerSelectionType,
    customerIds: d.customers.map((c) => c.customerId),
    combinesWithProductDiscounts: d.combinesWithProductDiscounts,
    combinesWithOrderDiscounts: d.combinesWithOrderDiscounts,
    combinesWithShippingDiscounts: d.combinesWithShippingDiscounts,
    usageLimit: d.usageLimit,
    appliesOncePerCustomer: d.appliesOncePerCustomer,
    destinationSelectionType: d.destinationSelectionType,
    destinationCountryCodes: d.destinationCountryCodes,
    includeRestOfWorld: d.includeRestOfWorld,
    maximumShippingPrice: d.maximumShippingPrice,
    startsAt: d.startsAt,
    endsAt: d.endsAt,
  };
  return {
    id: d.id,
    input,
    usageCount: d.usageCount,
    totalSales: d.totalSales,
    status: discountStatus(d, new Date()),
    labels: {
      products: Object.fromEntries(d.items.filter((i) => i.product).map((i) => [i.product!.id, i.product!.title])),
      collections: Object.fromEntries(d.items.filter((i) => i.collection).map((i) => [i.collection!.id, i.collection!.title])),
      customers: Object.fromEntries(d.customers.map((c) => [c.customer.id, [c.customer.firstName, c.customer.lastName].filter(Boolean).join(" ") || c.customer.email || "Customer"])),
    },
  };
}

/**
 * Activate: a scheduled discount starts now and an expired one loses its past end date; a planned
 * future end date is kept. Deactivate: it ends now (a scheduled one also "starts" now so its end is
 * never before its start).
 */
export async function setDiscountsActive(storeId: string, ids: string[], active: boolean) {
  const now = new Date();
  const where = { storeId, id: { in: ids } };
  await db.$transaction(async (tx) => {
    await tx.discount.updateMany({ where: { ...where, startsAt: { gt: now } }, data: { startsAt: now } });
    if (active) await tx.discount.updateMany({ where: { ...where, endsAt: { lte: now } }, data: { endsAt: null } });
    else await tx.discount.updateMany({ where: { ...where, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }, data: { endsAt: now } });
  });
  invalidate(tags.store(storeId));
}

export async function deleteDiscounts(storeId: string, ids: string[]) {
  if (ids.length === 0) return;
  await db.$transaction(async (tx) => {
    await tx.discount.deleteMany({ where: { storeId, id: { in: ids } } });
    // a discount has no metafield card in the admin yet, but its owner type accepts values and
    // metafields have a polymorphic owner, so nothing in the database would take them away. Both
    // statements are scoped to this store, so an id from another store touches neither.
    await deleteOwnerMetafields(tx, storeId, "DISCOUNT", ids);
  });
  invalidate(tags.store(storeId));
}
