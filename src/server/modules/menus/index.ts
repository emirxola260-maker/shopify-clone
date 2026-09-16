import "server-only";
import * as z from "zod";
import { db } from "@/server/db";
import { invalidate, tags } from "@/server/cache";
import { UserError } from "@/lib/action";
import { toHandle } from "@/lib/handle";

export const MENU_ITEM_TYPES = [
  "FRONTPAGE",
  "CATALOG",
  "COLLECTIONS",
  "COLLECTION",
  "PRODUCT",
  "PAGE",
  "BLOG",
  "ARTICLE",
  "SEARCH",
  "SHOP_POLICY",
  "CUSTOMER_ACCOUNT_PAGE",
  "HTTP",
] as const;
export type MenuItemTypeName = (typeof MENU_ITEM_TYPES)[number];

export type MenuItemInput = {
  id?: string;
  title: string;
  type: MenuItemTypeName;
  url?: string | null;
  resourceId?: string | null;
  items: MenuItemInput[];
};

const itemSchema: z.ZodType<MenuItemInput> = z.lazy(() =>
  z.object({
    id: z.string().optional(),
    title: z.string().trim().min(1).max(255),
    type: z.enum(MENU_ITEM_TYPES),
    url: z.string().trim().max(2048).nullish(),
    resourceId: z.string().nullish(),
    items: z.array(itemSchema).max(100),
  }),
);

export const menuInputSchema = z.object({
  title: z.string().trim().min(1, "Title can't be blank").max(255),
  handle: z.string().trim().max(255).default(""),
  items: z.array(itemSchema).max(100),
});

function depth(items: MenuItemInput[]): number {
  return items.length === 0 ? 0 : 1 + Math.max(...items.map((i) => depth(i.items)));
}

export async function saveMenu(storeId: string, menuId: string | null, raw: unknown) {
  const input = menuInputSchema.parse(raw);
  if (depth(input.items) > 3) throw new UserError("Menus can be nested at most 3 levels deep");
  const handle = toHandle(input.handle || input.title) || "menu";

  const menu = await db.$transaction(async (tx) => {
    const clash = await tx.menu.findFirst({ where: { storeId, handle, ...(menuId ? { id: { not: menuId } } : {}) } });
    if (clash) throw new UserError("A menu with this handle already exists");
    const menu = menuId
      ? await tx.menu.update({ where: { id: menuId, storeId }, data: { title: input.title, handle } })
      : await tx.menu.create({ data: { storeId, title: input.title, handle } });
    await tx.menuItem.deleteMany({ where: { menuId: menu.id } });
    const insert = async (items: MenuItemInput[], parentId: string | null) => {
      for (const [position, item] of items.entries()) {
        const row = await tx.menuItem.create({
          data: { storeId, menuId: menu.id, parentId, title: item.title, type: item.type, url: item.type === "HTTP" ? (item.url ?? "") : (item.url ?? null), resourceId: item.resourceId ?? null, position },
        });
        await insert(item.items, row.id);
      }
    };
    await insert(input.items, null);
    return menu;
  });
  invalidate(tags.menus(storeId));
  return menu;
}

export async function deleteMenu(storeId: string, menuId: string) {
  const menu = await db.menu.findFirst({ where: { id: menuId, storeId } });
  if (!menu) return;
  if (menu.isDefault) throw new UserError("Default menus can't be deleted");
  await db.menu.delete({ where: { id: menuId } });
  invalidate(tags.menus(storeId));
}

export async function listMenus(storeId: string) {
  const menus = await db.menu.findMany({ where: { storeId }, orderBy: [{ isDefault: "desc" }, { title: "asc" }], include: { items: { where: { parentId: null }, orderBy: { position: "asc" }, select: { title: true } } } });
  return menus.map((m) => ({ id: m.id, title: m.title, handle: m.handle, isDefault: m.isDefault, topLevel: m.items.map((i) => i.title) }));
}

type ItemRow = { id: string; parentId: string | null; title: string; type: string; url: string | null; resourceId: string | null; position: number };

function buildTree(rows: ItemRow[], parentId: string | null = null): MenuItemInput[] {
  return rows
    .filter((r) => r.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((r) => ({ id: r.id, title: r.title, type: r.type as MenuItemTypeName, url: r.url, resourceId: r.resourceId, items: buildTree(rows, r.id) }));
}

export async function getMenuForEdit(storeId: string, menuId: string) {
  const menu = await db.menu.findFirst({ where: { id: menuId, storeId }, include: { items: true } });
  if (!menu) return null;
  return { id: menu.id, isDefault: menu.isDefault, input: { title: menu.title, handle: menu.handle, items: buildTree(menu.items) } };
}

export type ResolvedMenuItem = { title: string; url: string; items: ResolvedMenuItem[] };

const POLICY_HANDLES: Record<string, string> = {
  PRIVACY_POLICY: "privacy-policy",
  REFUND_POLICY: "refund-policy",
  SHIPPING_POLICY: "shipping-policy",
  TERMS_OF_SERVICE: "terms-of-service",
  CONTACT_INFORMATION: "contact-information",
  LEGAL_NOTICE: "legal-notice",
  TERMS_OF_SALE: "terms-of-sale",
  SUBSCRIPTION_POLICY: "subscription-policy",
};
export const policyHandle = (type: string) => POLICY_HANDLES[type] ?? type.toLowerCase().replace(/_/g, "-");
export const policyTypeFromHandle = (handle: string) => Object.entries(POLICY_HANDLES).find(([, h]) => h === handle)?.[0] ?? null;

/** Storefront menu with URLs resolved from current handles (relative to the storefront base). */
export async function resolveMenu(storeId: string, handle: string): Promise<ResolvedMenuItem[]> {
  const menu = await db.menu.findFirst({ where: { storeId, handle }, include: { items: true } });
  if (!menu) return [];
  const ids = (type: string) => menu.items.filter((i) => i.type === type && i.resourceId).map((i) => i.resourceId!);
  const [products, collections, pages, blogs, articles] = await Promise.all([
    db.product.findMany({ where: { storeId, id: { in: ids("PRODUCT") } }, select: { id: true, handle: true } }),
    db.collection.findMany({ where: { storeId, id: { in: ids("COLLECTION") } }, select: { id: true, handle: true } }),
    db.page.findMany({ where: { storeId, id: { in: ids("PAGE") } }, select: { id: true, handle: true } }),
    db.blog.findMany({ where: { storeId, id: { in: ids("BLOG") } }, select: { id: true, handle: true } }),
    db.article.findMany({ where: { storeId, id: { in: ids("ARTICLE") } }, select: { id: true, handle: true, blog: { select: { handle: true } } } }),
  ]);
  const productHandle = new Map(products.map((p) => [p.id, p.handle]));
  const collectionHandle = new Map(collections.map((c) => [c.id, c.handle]));
  const pageHandle = new Map(pages.map((p) => [p.id, p.handle]));
  const blogHandle = new Map(blogs.map((b) => [b.id, b.handle]));
  const articlePath = new Map(articles.map((a) => [a.id, `/blogs/${a.blog.handle}/${a.handle}`]));
  const urlFor = (r: ItemRow): string => {
    switch (r.type) {
      case "FRONTPAGE":
        return "/";
      case "CATALOG":
        return "/collections/all";
      case "COLLECTIONS":
        return "/collections";
      case "COLLECTION":
        return r.resourceId && collectionHandle.get(r.resourceId) ? `/collections/${collectionHandle.get(r.resourceId)}` : "/collections/all";
      case "PRODUCT":
        return r.resourceId && productHandle.get(r.resourceId) ? `/products/${productHandle.get(r.resourceId)}` : "/collections/all";
      case "SEARCH":
        return "/search";
      case "SHOP_POLICY":
        return `/policies/${policyHandle(r.url ?? "PRIVACY_POLICY")}`;
      case "CUSTOMER_ACCOUNT_PAGE":
        return "/account";
      case "PAGE":
        return r.resourceId && pageHandle.get(r.resourceId) ? `/pages/${pageHandle.get(r.resourceId)}` : (r.url ?? "/");
      case "BLOG":
        return r.resourceId && blogHandle.get(r.resourceId) ? `/blogs/${blogHandle.get(r.resourceId)}` : (r.url ?? "/");
      case "ARTICLE":
        return r.resourceId && articlePath.get(r.resourceId) ? articlePath.get(r.resourceId)! : (r.url ?? "/");
      default:
        return r.url || "/";
    }
  };
  const build = (parentId: string | null): ResolvedMenuItem[] =>
    menu.items
      .filter((i) => i.parentId === parentId)
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ title: i.title, url: urlFor(i), items: build(i.id) }));
  return build(null);
}
